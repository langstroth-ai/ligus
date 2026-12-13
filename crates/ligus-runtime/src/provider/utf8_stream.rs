//! Incremental UTF-8 decoder for chunked HTTP byte streams (SSE / NDJSON).
//!
//! Raw TCP/HTTP chunks can split a multi-byte UTF-8 character (`é`, `—`, CJK,
//! emoji) across two frames. Calling `String::from_utf8_lossy` on each chunk
//! independently permanently corrupts those split code points into `U+FFFD`.
//! `Utf8StreamDecoder` buffers incomplete trailing sequences (1–3 bytes) until
//! the next chunk arrives and emits `U+FFFD` only for genuinely invalid bytes
//! or truncated bytes left at EOF (`finish`).

/// Stateful chunk-by-chunk UTF-8 decoder.
#[derive(Debug, Default)]
pub struct Utf8StreamDecoder {
    pending: Vec<u8>,
}

impl Utf8StreamDecoder {
    pub fn new() -> Self {
        Self::default()
    }

    /// Decode `chunk`, retaining any incomplete trailing UTF-8 sequence (1–3
    /// bytes) for the next call.
    pub fn push(&mut self, chunk: &[u8]) -> String {
        if chunk.is_empty() {
            return String::new();
        }
        // Fast path: no buffered tail and the incoming chunk is already valid UTF-8.
        if self.pending.is_empty() {
            if let Ok(s) = std::str::from_utf8(chunk) {
                return s.to_string();
            }
        }
        self.pending.extend_from_slice(chunk);
        let mut out = String::with_capacity(self.pending.len());
        let mut offset = 0usize;
        while offset < self.pending.len() {
            match std::str::from_utf8(&self.pending[offset..]) {
                Ok(valid) => {
                    out.push_str(valid);
                    offset = self.pending.len();
                    break;
                }
                Err(e) => {
                    let valid_up_to = e.valid_up_to();
                    if valid_up_to > 0 {
                        if let Ok(valid) = std::str::from_utf8(&self.pending[offset..offset + valid_up_to]) {
                            out.push_str(valid);
                        }
                        offset += valid_up_to;
                    }
                    match e.error_len() {
                        // Genuinely invalid byte(s): emit replacement char and advance.
                        Some(bad_len) => {
                            out.push('\u{FFFD}');
                            offset += bad_len;
                        }
                        // Incomplete multi-byte sequence at the end of the buffer:
                        // keep it in `pending` until the next chunk arrives.
                        None => break,
                    }
                }
            }
        }
        if offset > 0 {
            self.pending.drain(..offset);
        }
        out
    }

    /// Flush any incomplete UTF-8 bytes remaining at EOF as `U+FFFD`.
    pub fn finish(&mut self) -> String {
        if self.pending.is_empty() {
            return String::new();
        }
        self.pending.clear();
        "\u{FFFD}".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::Utf8StreamDecoder;

    #[test]
    fn decodes_multibyte_utf8_across_every_possible_byte_split() {
        let sample = "café — 日本語 🐝 done";
        let bytes = sample.as_bytes();
        // Split 1 byte at a time (worst-case boundary split for 2, 3, and 4-byte UTF-8).
        let mut dec = Utf8StreamDecoder::new();
        let mut out = String::new();
        for b in bytes {
            out.push_str(&dec.push(std::slice::from_ref(b)));
        }
        out.push_str(&dec.finish());
        assert_eq!(out, sample);

        // Also test every single 2-part split point.
        for split in 0..=bytes.len() {
            let mut dec = Utf8StreamDecoder::new();
            let mut out = dec.push(&bytes[..split]);
            out.push_str(&dec.push(&bytes[split..]));
            out.push_str(&dec.finish());
            assert_eq!(out, sample, "failed at split={split}");
        }
    }

    #[test]
    fn invalid_bytes_emit_replacement_and_eof_incomplete_flushes() {
        let mut dec = Utf8StreamDecoder::new();
        let mut out = dec.push(&[b'a', 0xFF, b'b', 0xF0, 0x9F]);
        out.push_str(&dec.push(&[0x90, 0x9D, b'!']));
        out.push_str(&dec.finish());
        assert_eq!(out, "a\u{FFFD}b🐝!");

        let mut trunc = Utf8StreamDecoder::new();
        let mut out = trunc.push(&[b'x', 0xE2, 0x80]);
        assert_eq!(out, "x");
        out.push_str(&trunc.finish());
        assert_eq!(out, "x\u{FFFD}");
    }
}
