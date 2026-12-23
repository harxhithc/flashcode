/// Streaming UTF-8 Decoder that prevents split multibyte character corruption
/// across chunk boundaries by retaining incomplete trailing bytes.
#[derive(Debug, Default)]
pub struct StreamingUtf8Decoder {
    pending: Vec<u8>,
}

impl StreamingUtf8Decoder {
    pub fn new() -> Self {
        Self {
            pending: Vec::with_capacity(8192),
        }
    }

    pub fn push_bytes(&mut self, bytes: &[u8]) {
        self.pending.extend_from_slice(bytes);
    }

    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }

    pub fn pending_len(&self) -> usize {
        self.pending.len()
    }

    pub fn decode_available(&mut self) -> Option<String> {
        if self.pending.is_empty() {
            return None;
        }

        let mut valid_end = 0;
        let mut result = String::new();
        let mut slice = &self.pending[..];

        loop {
            match std::str::from_utf8(slice) {
                Ok(s) => {
                    result.push_str(s);
                    valid_end += slice.len();
                    break;
                }
                Err(e) => {
                    let up_to = e.valid_up_to();
                    if up_to > 0 {
                        if let Ok(valid_str) = std::str::from_utf8(&slice[..up_to]) {
                            result.push_str(valid_str);
                        }
                        valid_end += up_to;
                    }
                    if let Some(err_len) = e.error_len() {
                        result.push('\u{FFFD}');
                        valid_end += err_len;
                        slice = &slice[up_to + err_len..];
                    } else {
                        break;
                    }
                }
            }
        }

        if valid_end > 0 {
            self.pending.drain(0..valid_end);
        }

        if result.is_empty() {
            None
        } else {
            Some(result)
        }
    }

    pub fn flush_remaining(&mut self) -> Option<String> {
        if self.pending.is_empty() {
            None
        } else {
            let s = String::from_utf8_lossy(&self.pending).to_string();
            self.pending.clear();
            Some(s)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_split_multibyte_utf8_across_chunks() {
        let mut dec = StreamingUtf8Decoder::new();
        // "é" (2 bytes: C3 A9), "中" (3 bytes: E4 B8 AD), "🚀" (4 bytes: F0 9F 9A 80)
        dec.push_bytes(&[b'A', 0xC3]);
        assert_eq!(dec.decode_available().as_deref(), Some("A"));
        assert!(dec.has_pending());

        dec.push_bytes(&[0xA9, 0xE4, 0xB8]);
        assert_eq!(dec.decode_available().as_deref(), Some("é"));

        dec.push_bytes(&[0xAD, 0xF0, 0x9F]);
        assert_eq!(dec.decode_available().as_deref(), Some("中"));

        dec.push_bytes(&[0x9A, 0x80]);
        assert_eq!(dec.decode_available().as_deref(), Some("🚀"));
        assert!(!dec.has_pending());
    }

    #[test]
    fn recovers_from_invalid_utf8_bytes_and_flushes_trailing_incomplete() {
        let mut dec = StreamingUtf8Decoder::new();
        dec.push_bytes(&[b'o', b'k', 0xFF, b'!', 0xF0, 0x9F]);
        assert_eq!(dec.decode_available().as_deref(), Some("ok\u{FFFD}!"));
        assert_eq!(dec.pending_len(), 2);
        assert_eq!(dec.flush_remaining().as_deref(), Some("\u{FFFD}"));
        assert!(!dec.has_pending());
    }
}
