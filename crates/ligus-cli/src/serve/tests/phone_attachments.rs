//! A photo from the phone: the phone sends the bytes to its box
//! (`POST /v1/phone-attachments`), the box checks them as a desktop would,
//! seals and uploads them, and drafts the share for the phone to check and
//! sign (`shareAttachment`), then the phone posts the marker. The share is
//! the person's, signed by the phone, folded like a desktop's; the desktop
//! fetches and verifies the very bytes the phone sent.

use super::*;
use ligus_core::attachment::AttachmentPolicy;
use ligus_core::phone_action::PhoneAction;

/// A tiny PNG (the signature and an IHDR are what detection reads).
fn png(seed: u8) -> Vec<u8> {
    let mut b = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01\x08\x02\0\0\0".to_vec();
    b.extend(std::iter::repeat_n(seed, 64));
    b
}

fn sha_hex(b: &[u8]) -> String {
    ligus_runtime::attachment_blob::sha256_hex(b)
}

/// `POST /v1/phone-attachments` with `bytes` as the body (a length is sent).
async fn stage(h: &Harness, device: Uuid, chat: Uuid, name: &str, bytes: Vec<u8>) -> (u16, Value) {
    let r = h
        .client
        .post(format!("{}/v1/phone-attachments", h.base))
        .query(&[("deviceId", device.to_string()), ("chatId", chat.to_string()), ("name", name.to_string())])
        .bearer_auth(h.bearer())
        .header("content-type", "application/octet-stream")
        .body(bytes)
        .timeout(REQ)
        .send()
        .await
        .unwrap();
    let code = r.status().as_u16();
    (code, r.json().await.unwrap_or(Value::Null))
}

/// The desktop (the workspace's Owner) moves the workspace to `rules` and
/// sets `policy`, and the box sees both.
async fn desktop_allows(h: &Harness, rules: Option<u32>, policy: Option<AttachmentPolicy>) {
    let ws = h.handle.shared.ws;
    {
        let mut desk = open_service(&h.desktop).unwrap();
        if let Some(rules) = rules {
            let acct = desk.author().account_id.unwrap();
            let key = ligus_core::testkit::test_recovery_key(acct);
            // The founder's recovery key may be registered already.
            let _ = desk.register_passkey(ws, key.credential(acct, "Recovery key"), &|req| Ok(key.assert(&req.challenge)));
            let soft = ligus_core::presence::soft::SoftAuthenticator::es256();
            desk.register_passkey(ws, soft.credential(acct, "Touch ID"), &|req| Ok(key.assert(&req.challenge))).unwrap();
            desk.set_workspace_rules(ws, rules).unwrap();
        }
        if let Some(p) = policy.clone() {
            desk.set_attachment_policy(ws, p).unwrap();
        }
    }
    desktop_sync(h).await;
    let deadline = std::time::Instant::now() + Duration::from_secs(60);
    while std::time::Instant::now() < deadline {
        h.handle.shared.sync_kick.notify_one();
        let (_, t) = h.handle.shared.lock().store().load_config(ws, None, None).unwrap();
        let head = t.current();
        if rules.is_none_or(|r| head.rules >= r) && policy.as_ref().is_none_or(|p| head.attachments.policy == *p) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the box never saw the desktop's rules and policy");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_phone_shares_a_photo_through_its_box() {
    let (endpoint, _) = spawn_model(vec![vec![delta(json!({"content": "hi"}))]]).await;
    let h = harness(&endpoint, "m", &[("README.md", "x\n")]).await;
    let ws = h.handle.shared.ws;
    let (phone, account) = certified_phone(&h).await;
    let person = open_service(&h.desktop).unwrap().author().id.clone();
    let chat = h.send(reqwest::Method::POST, "/v1/chats", Some(json!({ "title": "Photos" }))).await;
    let chat_id = Uuid::parse_str(chat["chat"]["id"].as_str().unwrap()).unwrap();

    // Rules before 7: a phone's share would fold for nobody, so the box
    // refuses the upload before reading it.
    let (code, v) = stage(&h, phone.device_id, chat_id, "IMG_0001.PNG", png(1)).await;
    assert_eq!(code, 403, "{v}");
    assert!(v["error"].as_str().unwrap().contains("rules"), "{v}");

    // Rules 7, sharing still off (the default): refused.
    desktop_allows(&h, Some(ligus_core::authz::RULES_V7), None).await;
    let (code, v) = stage(&h, phone.device_id, chat_id, "IMG_0001.PNG", png(1)).await;
    assert_eq!(code, 403, "{v}");
    assert!(v["error"].as_str().unwrap().contains("off"), "{v}");

    // Sharing on, with a small cap.
    let policy = AttachmentPolicy { max_bytes: 4096, ..AttachmentPolicy::recommended() };
    desktop_allows(&h, None, Some(policy)).await;

    // Over the cap: refused from its length, before the body is read.
    let (code, v) = stage(&h, phone.device_id, chat_id, "big.png", vec![7u8; 5000]).await;
    assert_eq!(code, 413, "{v}");
    // And with no length given, once the body goes past the cap.
    {
        use tower::ServiceExt;
        let req = axum::http::Request::builder()
            .method("POST")
            .uri(format!("/v1/phone-attachments?deviceId={}&chatId={chat_id}&name=big.png", phone.device_id))
            .header("authorization", format!("Bearer {}", h.bearer()))
            .body(axum::body::Body::from_stream(futures_util::stream::iter((0..10).map(|_| Ok::<_, std::io::Error>(vec![7u8; 1000])))))
            .unwrap();
        let r = crate::serve::api::router(h.handle.shared.clone()).oneshot(req).await.unwrap();
        assert_eq!(r.status().as_u16(), 413);
    }
    // A program named like a photo: its content is what counts.
    let mut elf = b"\x7fELF\x02\x01\x01\0".to_vec();
    elf.extend([0u8; 120]);
    let (code, v) = stage(&h, phone.device_id, chat_id, "IMG_0002.jpg", elf).await;
    assert_eq!(code, 403, "{v}");
    assert!(v["error"].as_str().unwrap().contains("blocks"), "{v}");
    // Another phone's device id over this credential: not a phone here.
    let (code, v) = stage(&h, Uuid::new_v4(), chat_id, "IMG_0001.PNG", png(1)).await;
    assert_eq!(code, 403, "{v}");
    // An empty file.
    let (code, _) = stage(&h, phone.device_id, chat_id, "empty.png", Vec::new()).await;
    assert_eq!(code, 400);

    // The photo: checked, sealed, on the relay; nothing signed yet.
    let bytes = png(2);
    let (sha, size) = (sha_hex(&bytes), bytes.len() as u64);
    let (code, up) = stage(&h, phone.device_id, chat_id, "../IMG_0003.PNG", bytes.clone()).await;
    assert_eq!(code, 200, "{up}");
    assert_eq!((up["sha256"].as_str().unwrap(), up["size"].as_u64().unwrap()), (sha.as_str(), size));
    assert_eq!((up["name"].as_str().unwrap(), up["contentType"].as_str().unwrap()), ("IMG_0003.PNG", "image/png"), "cleaned, sniffed");
    let upload_id = up["uploadId"].as_str().unwrap().to_string();
    assert!(h.handle.shared.lock().load_in(ws, chat_id).unwrap().unwrap().attachments.is_empty(), "staged, not shared");

    // A share naming other bytes than the upload's: refused before signing.
    let other = PhoneAction::ShareAttachment { chat_id, upload_id: upload_id.clone(), sha256: sha_hex(b"other"), size };
    let (code, v) = status_of(&h, reqwest::Method::POST, "/v1/phone-actions/prepare", Some(json!({ "deviceId": phone.device_id, "action": other }))).await;
    assert_eq!(code, 403, "{v}");
    // In another chat than it was sent for.
    let elsewhere = h.send(reqwest::Method::POST, "/v1/chats", None).await;
    let elsewhere = Uuid::parse_str(elsewhere["chat"]["id"].as_str().unwrap()).unwrap();
    let moved = PhoneAction::ShareAttachment { chat_id: elsewhere, upload_id: upload_id.clone(), sha256: sha.clone(), size };
    let (code, v) = status_of(&h, reqwest::Method::POST, "/v1/phone-actions/prepare", Some(json!({ "deviceId": phone.device_id, "action": moved }))).await;
    assert_eq!(code, 409, "{v}");

    // The phone's own check refuses a preimage for its upload that it reads
    // against other bytes.
    let asked = PhoneAction::ShareAttachment { chat_id, upload_id: upload_id.clone(), sha256: sha.clone(), size };
    let (code, prep) = status_of(&h, reqwest::Method::POST, "/v1/phone-actions/prepare", Some(json!({ "deviceId": phone.device_id, "action": asked }))).await;
    assert_eq!(code, 200, "{prep}");
    assert_eq!(prep["presenceRequired"], json!(false));
    assert_eq!(prep["preview"]["fileName"], json!("IMG_0003.PNG"));
    let preimage = b64d(prep["preimage"].as_str().unwrap());
    let not_mine = PhoneAction::ShareAttachment { chat_id, upload_id: upload_id.clone(), sha256: sha_hex(b"other"), size };
    assert!(ligus_core::phone_action::check_phone_action_preimage(&preimage, None, ws, phone.device_id, account, &not_mine).is_err());
    let checked = ligus_core::phone_action::check_phone_action_preimage(&preimage, None, ws, phone.device_id, account, &asked).unwrap();
    assert_eq!(checked.attachment.as_ref().unwrap().name, "IMG_0003.PNG");

    // Share, then post the marker: the person's, signed by the phone.
    let (code, done) = phone_act(&h, &phone, account, &asked).await;
    assert_eq!(code, 200, "{done}");
    let att_id = Uuid::parse_str(done["attachmentId"].as_str().unwrap()).unwrap();
    assert_eq!(done["marker"], json!(format!("[Attachment: {att_id}]")));
    assert_eq!(up["attachmentId"], json!(att_id));
    let (code, posted) = phone_act(&h, &phone, account, &PhoneAction::Post { chat_id, text: format!("Look {}", done["marker"].as_str().unwrap()) }).await;
    assert_eq!(code, 200, "{posted}");
    {
        let s = h.handle.shared.lock().load_in(ws, chat_id).unwrap().unwrap();
        let shared = &s.attachments[&att_id];
        assert_eq!((shared.author.as_str(), shared.signer_device), (person.as_str(), Some(phone.device_id)));
        assert_eq!((shared.attachment.sha256.as_str(), shared.attachment.size), (sha.as_str(), size));
        assert!(ligus_runtime::attachment_blob::placed_attachments(&s).contains_key(&att_id), "shown in the person's message");
    }
    // The upload is spent: it can't be shared twice.
    let (code, _) = status_of(&h, reqwest::Method::POST, "/v1/phone-actions/prepare", Some(json!({ "deviceId": phone.device_id, "action": asked }))).await;
    assert_eq!(code, 404);

    // The desktop folds it as allowed and opens exactly the phone's bytes.
    let mut seen = None;
    for _ in 0..100 {
        h.handle.shared.sync_kick.notify_one();
        desktop_sync(&h).await;
        seen = open_service(&h.desktop).unwrap().chat_attachments(ws, chat_id).unwrap().get(&att_id).cloned();
        if seen.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let seen = seen.expect("the desktop never saw the phone's share");
    let ring = ligus_runtime::keyring::KeyringEngine::from_store(open_service(&h.desktop).unwrap().store(), ws, &crate::key_source(&h.desktop).unwrap());
    let client = crate::relay_client(&h.desktop).unwrap();
    let got = ligus_runtime::attachment_blob::download_verified(&client, &h.desktop.room, &ring, &seen.attachment).await.unwrap();
    assert_eq!(got, bytes);

    // An upload never shared leaves the relay when it expires.
    let (code, up2) = stage(&h, phone.device_id, chat_id, "IMG_0004.PNG", png(3)).await;
    assert_eq!(code, 200, "{up2}");
    let staged = h.handle.shared.phone_uploads.get(&crate::serve::api::Caller::Bearer.key(), up2["uploadId"].as_str().unwrap()).unwrap();
    h.handle.shared.phone_uploads.expire_all();
    crate::serve::phone_attachments_api::sweep(&h.handle.shared).await;
    let err = ligus_runtime::attachment_blob::download_verified(&client, &h.desktop.room, &ring, &staged.attachment).await.unwrap_err();
    assert_eq!(err, ligus_runtime::attachment_blob::BlobError::NotFound);
    let late = PhoneAction::ShareAttachment { chat_id, upload_id: up2["uploadId"].as_str().unwrap().into(), sha256: sha_hex(&png(3)), size: png(3).len() as u64 };
    let (code, _) = status_of(&h, reqwest::Method::POST, "/v1/phone-actions/prepare", Some(json!({ "deviceId": phone.device_id, "action": late }))).await;
    assert_eq!(code, 404);
    // A dropped one leaves at once.
    let (code, up3) = stage(&h, phone.device_id, chat_id, "IMG_0005.PNG", png(4)).await;
    assert_eq!(code, 200, "{up3}");
    let staged = h.handle.shared.phone_uploads.get(&crate::serve::api::Caller::Bearer.key(), up3["uploadId"].as_str().unwrap()).unwrap();
    let v = h.send(reqwest::Method::DELETE, &format!("/v1/phone-attachments/{}", up3["uploadId"].as_str().unwrap()), None).await;
    assert_eq!(v["deleted"], json!(true));
    let err = ligus_runtime::attachment_blob::download_verified(&client, &h.desktop.room, &ring, &staged.attachment).await.unwrap_err();
    assert_eq!(err, ligus_runtime::attachment_blob::BlobError::NotFound);
    assert_eq!(open_service(&h.desktop).unwrap().chat_attachments(ws, chat_id).unwrap().len(), 1, "only the shared file is anywhere");
    h.handle.shutdown();
}
