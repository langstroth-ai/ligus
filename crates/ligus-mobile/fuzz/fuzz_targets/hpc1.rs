//! `hpc1` credentials: the phone's reading and the relay's verification of
//! any token, no panic; a token the verifier accepts reads the same.
//!
//! The input is tried three ways: as a whole token; as claims JSON that the
//! target signs with the host key; and as the fields of well-formed claims
//! (times, pid, pk), signed. The last two reach the verifier's accepting
//! path, which needs a signature the fuzzer can't forge.
#![no_main]
use ed25519_dalek::Signer;
use libfuzzer_sys::fuzz_target;
use ligus_core::tunnel::{b64u, cred};

const HOST: &str = "2LGZFj2lCKlo49_pwPzGjw";
const NOW: u64 = 1_793_000_000;

fuzz_target!(|data: &[u8]| {
    let key = signing_key();
    if let Ok(token) = std::str::from_utf8(data) {
        check(token, &key);
    }
    // The input as claims, signed by the host.
    let signed = format!("hpc1.{}", b64u(data));
    let sig = key.sign(signed.as_bytes());
    check(&format!("{signed}.{}", b64u(sig.to_bytes())), &key);
    // The input as the fields of well-formed claims, signed.
    let mut b = [0u8; 56];
    let n = data.len().min(b.len());
    b[..n].copy_from_slice(&data[..n]);
    let i32_at = |i: usize| i32::from_le_bytes(b[i..i + 4].try_into().unwrap()) as i64;
    let iat = NOW.saturating_add_signed(i32_at(0));
    let claims = cred::Claims {
        hid: HOST.into(),
        pid: b64u(&b[8..24]),
        pk: b[24..56].try_into().unwrap(),
        iat,
        exp: iat.saturating_add_signed(i32_at(4)),
    };
    let signed = claims.signed_part();
    let sig = key.sign(signed.as_bytes());
    check(&format!("{signed}.{}", b64u(sig.to_bytes())), &key);
});

fn check(token: &str, key: &ed25519_dalek::SigningKey) {
    let verified = cred::verify(token, HOST, Some((HOST, &key.verifying_key())), NOW);
    if let Ok(c) = &verified {
        // The phone refuses a credential whose lifetime isn't positive; the
        // verifier only checks the times against now, so it can accept
        // `iat` up to the clock skew after `exp`. Otherwise they agree.
        if c.exp > c.iat {
            assert_eq!(
                cred::read_own(token, HOST, &c.pk, Some(&c.pid)).as_ref(),
                Ok(c)
            );
        } else {
            assert!(cred::read_own(token, HOST, &c.pk, Some(&c.pid)).is_err());
        }
    }
    let _ = ligus_mobile::read_credential(token.to_string(), HOST.into(), vec![7u8; 32], None);
}

fn signing_key() -> ed25519_dalek::SigningKey {
    ed25519_dalek::SigningKey::from_bytes(&[9u8; 32])
}
