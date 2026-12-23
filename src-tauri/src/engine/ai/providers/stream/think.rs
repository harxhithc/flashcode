/// Stateful streaming parser separating inline `<think>...</think>` blocks from visible
/// answer content, handling tag splits across arbitrary chunk boundaries.
#[derive(Debug, Default)]
pub struct ThinkTagStreamParser {
    in_think: bool,
    pending: String,
}

fn trailing_partial_tag_len(haystack: &str, tag: &str) -> usize {
    let h = haystack.as_bytes();
    let t = tag.as_bytes();
    let max_k = h.len().min(t.len().saturating_sub(1));
    for k in (1..=max_k).rev() {
        if h[h.len() - k..] == t[..k] {
            return k;
        }
    }
    0
}

impl ThinkTagStreamParser {
    pub fn push_chunk(&mut self, chunk: &str) -> (String, String) {
        let mut visible = String::new();
        let mut reasoning = String::new();
        if chunk.is_empty() {
            return (visible, reasoning);
        }
        self.pending.push_str(chunk);
        loop {
            if self.pending.is_empty() {
                break;
            }
            let (tag, next_in_think, out) = if self.in_think {
                ("</think>", false, &mut reasoning)
            } else {
                ("<think>", true, &mut visible)
            };
            if let Some(idx) = self.pending.find(tag) {
                if idx > 0 {
                    out.push_str(&self.pending[..idx]);
                }
                self.pending.drain(..idx + tag.len());
                self.in_think = next_in_think;
            } else {
                let keep = trailing_partial_tag_len(&self.pending, tag);
                let flush_len = self.pending.len() - keep;
                if flush_len > 0 {
                    out.push_str(&self.pending[..flush_len]);
                    self.pending.drain(..flush_len);
                }
                break;
            }
        }
        (visible, reasoning)
    }

    pub fn finish(&mut self) -> (String, String) {
        if self.pending.is_empty() {
            return (String::new(), String::new());
        }
        let rest = std::mem::take(&mut self.pending);
        if self.in_think {
            (String::new(), rest)
        } else {
            (rest, String::new())
        }
    }
}
