# Sharing a file from the phone: API contract

For the iOS app. The phone shares a photo (or any file) in a chat through its
`ligus serve` box, over the paired path it already uses for `/v1` (the relay
tunnel or the encrypted direct path). User-facing docs:
[Sharing from the phone](../../docs-site/docs/ligus/features/attachments.md#sharing-from-the-phone);
the route table: [serve API, Files from the phone](../../docs-site/docs/operate/reference/serve-api.md#phone-attachments).

## Why it takes three requests

The phone has no workspace key, so it can't seal the file. It sends the plain
bytes to its box; the box checks them exactly as a desktop does, seals them
with the workspace key and uploads the ciphertext to the relay. The share
itself is a phone action signed with the phone's own P-256 key, as its
person, after the phone has checked that the draft names exactly the bytes it
sent. The message that shows the file is an ordinary `post` carrying the
file's marker, as on a desktop.

```
1. POST /v1/phone-attachments?deviceId&chatId&name   (body: the bytes)  -> uploadId
2. POST /v1/phone-actions/prepare {shareAttachment}  -> preimage
   check_phone_action -> sign -> POST /v1/phone-actions/commit -> attachmentId, marker
3. POST /v1/phone-actions/prepare {post, text contains marker} -> ... -> commit
```

Before step 1 the phone computes, over the exact bytes it will send:

- `sha256`: lowercase hex SHA-256 (64 characters);
- `size`: the byte count.

It keeps both: step 2 checks the box against them.

## When the button shows

Show **Attach** only when `GET /v1/me` has `capabilities.phoneAttachments:
1`: the box knows the kind, the workspace is on rules 7, and the policy lets
this person share. `capabilities.attachmentMaxBytes` is the largest file the
workspace allows: refuse a bigger one on the phone, before sending it. An
older box has neither field. The answer can go stale (an Admin turns sharing
off), so still handle the 403s below. Nothing is signed or shown to anyone if
step 1 or 2 fails.

## 1. Upload

`POST /v1/phone-attachments?deviceId=<phone device id>&chatId=<chat id>&name=<file name>`

- Query values URL-encoded. `name` is the file's name as the phone has it
  (for a photo, something like `IMG_0042.HEIC`); the box cleans it.
- Body: the file's bytes, `Content-Type: application/octet-stream`. Send a
  `Content-Length`: an oversized file is refused before any of it is read.
- Through the tunnel `deviceId` must be this pairing's device.

`200`:

```json
{
  "uploadId": "Vb7rQ2mXc9LpT0sWzK4nHg",
  "attachmentId": "0b7e9d0a-4d4c-5a39-9f61-1f2d6a1b3c4d",
  "sha256": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
  "size": 48213,
  "name": "IMG_0042.HEIC",
  "contentType": "image/heic",
  "expiresInSecs": 600
}
```

`name` is the cleaned name and `contentType` the type the box detected from
the content (never from the name). These are the box's word: show them only
after step 2's check, from the preimage. If `sha256` or `size` here differ
from what the phone computed, stop (drop the upload, step 4) and say the
upload failed.

The upload lasts 10 minutes and belongs to this pairing only.

## 2. Share

`POST /v1/phone-actions/prepare`:

```json
{
  "deviceId": "<phone device id>",
  "action": {
    "kind": "shareAttachment",
    "chatId": "<chat id>",
    "uploadId": "Vb7rQ2mXc9LpT0sWzK4nHg",
    "sha256": "<what the phone computed>",
    "size": 48213
  }
}
```

`200`: `{prepareId, kind: "shareAttachment", eventKind: "attachmentShared",
presenceRequired: false, preimage, preview: {chatTitle, summary: "Share a
file", fileName, contentType, size}}`. A share never needs the passkey.

Check, then sign:

```
check_phone_action(preimage, nil, workspaceId, phoneDeviceId, accountId, actionJson)
```

with `actionJson` the exact `action` object sent to prepare. On success it
returns `CheckedAction.attachment` (`SharedFile`): `attachmentId`, `marker`,
`blobId`, `sha256`, `size`, `contentType`, `name`. The core check refuses
unless all of these hold (this is what the phone verifies; the golden
vectors pin it, below):

| Field in the preimage | Must be |
|---|---|
| workspace, signer | this workspace; stamped for this phone (P-256), a person (not an agent, not a runtime effect), this phone's account; no presence |
| log | the chat's own log: the session id is `chatId` |
| event | `attachmentShared`, with no field this build doesn't read |
| `attachment.sha256`, `attachment.size` | exactly the phone's own `sha256` and `size` |
| `attachment.id` | `share_id(phoneDeviceId, blobId)`: UUIDv5 in the namespace `phoneDeviceId` of the UTF-8 bytes `ligus-attachment/blob/<blobId>` |
| `attachment.messageId`, `attachment.proposalId` | absent |
| `attachment.blobId` | 16 to 128 of `A-Z a-z 0-9 - _` |
| `attachment.name` | non-empty and already clean (one path component, no control, invisible or direction-changing characters, no leading dot, at most 200 bytes) |
| `attachment.contentType` | `type/subtype`, token characters, at most 127 |

Then show the confirmation from what the check returned (`name`,
`contentType`, `size`, the chat), never from `preview`. Sign the preimage
with the phone's key (ECDSA P-256 / SHA-256, 64 bytes `r‖s`, low-S, as for
every phone action) and:

`POST /v1/phone-actions/commit {prepareId, signature}` → `{committed: true,
eventId, kind: "shareAttachment", attachmentId, marker}`.

Commit spends the upload: the same `uploadId` can't be shared again.

## 3. Post

`post` phone action in the same chat, `text` containing `marker` exactly
(`[Attachment: <attachmentId>]`), with or without a caption around it:

```json
{ "kind": "post", "chatId": "<chat id>", "text": "From the hive [Attachment: 0b7e9d0a-4d4c-5a39-9f61-1f2d6a1b3c4d]" }
```

Other devices show the file only in its sharer's own message, so a share
whose post never lands shows nowhere. If the post fails, retry it (prepare
again); the share stays valid.

## 4. Drop (optional)

`DELETE /v1/phone-attachments/<uploadId>` → `{deleted: true}`: the person
cancelled after uploading. The box deletes the blob from the relay. An
upload never shared is deleted anyway after 10 minutes.

## Errors and what to say

| Request | Status | `error` (examples) | Say |
|---|---|---|---|
| upload | 403 | `this workspace's rules don't let a phone share files yet: …` | "Sharing files from the phone needs the workspace's rules upgraded. Ask the workspace's Owner." |
| upload | 403 | `file attachments are off in this workspace` | "File sharing is off in this workspace. An Admin can turn it on in Settings → File attachments." |
| upload | 403 | `sharing files needs the Contributor role or higher here` | "Your role here can't share files." |
| upload | 403 | `this workspace blocks @executable files`, `this workspace doesn't allow this file type`, `this file is blocked in this workspace`, `… decompression bomb …` | "This file can't be shared here." plus the message |
| upload | 403 | `this pairing isn't that phone's`, a device that isn't an enrolled phone | "This phone isn't set up for this workspace." |
| upload | 413 | `the file is larger than this workspace allows (N MB)` | the message as is |
| upload | 400 | `the file is empty`, `the upload was cut off` | "The file couldn't be read. Try again." |
| upload | 404 | chat not found | "This chat is gone." |
| upload | 429 | box busy, or too many unshared uploads | "Your box is busy. Try again in a moment." |
| upload | 502, 503 | relay refused, no relay, no workspace key | "Your box couldn't upload the file. Try again later." |
| prepare | 404 | `unknown or expired uploadId: send the file again` | "The upload expired. Attach the file again." (upload again) |
| prepare | 409 | `that upload was sent for another chat or phone` | treat as a bug: upload again for this chat |
| prepare | 403 | `the upload isn't the file the phone named`, or the fold refuses | "This file can't be shared here." plus the message |
| check | refused | the core's refusal string | Don't sign. "Your box sent something other than your file. Nothing was shared." |
| commit | 404 | upload or draft expired | "The upload expired. Attach the file again." |
| commit | 409 | `stale_draft` | prepare and commit again (once), as for any phone action |
| commit | 403 | signature or fold refused | "This file couldn't be shared." plus the message |

## Golden vectors

`crates/ligus-core/tests/golden/phone_actions_v1.jsonl`, labels
`shareAttachment` (accepted, with its signature) and
`refuse/shareAttachment-*`: other bytes, other size, an id bound to another
device, another chat's log, naming a message, a hidden (direction-changing)
name, carrying out an agent's offer, stamped as another person, a malformed
type. Each `refuse/*` line fails with exactly its `expect` string. The phone
uses the same core through `ligus-mobile` (`check_phone_action`), so the
vectors run unchanged on the device build.

## What the rest of the workspace sees

The share is the person's, signed by the phone; every device judges it by
the same attachment policy as a share from the person's desktop (workspace
rules 7). The person's desktop and every Admin's desktop keep the blob alive
on the relay, as for any file the person shares.
