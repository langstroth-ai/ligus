# proposals at 80×24

Rendered by `tests/screens.rs` (80×24, the in-memory demo backend).

```text
[NA]+1• │ Chats Workflows Props Agents Hosts Memory People Notifs 1 Setup
┏ Proposals ━━━━━━━━━━━━━━━━━━━┓╭ Inject the clock into checkout tests ────────╮
┃Inject the …  open 1/2 · 37m  ┃│open  by @coder · 2 files changed · 1/2       │
┃Export o…  approved 2/2 · 1d  ┃│approvals                                     │
┃Bump the …  applied 2/2 · 2d  ┃╰──────────────────────────────────────────────╯
┃Sign-off: in…  open 0/1 · 4m  ┃╭ Diff · 2 files · hunk 1/3 ───────────────────╮
┃Workflow: D…  open 0/1 · 20m  ┃│▌src/checkout.rs +9 −3                        │
┃                              ┃│@@ -12,7 +12,9 @@ pub struct Checkout {       │
┃                              ┃│     pub cart: CartId,                        │
┃                              ┃│     pub items: Vec<LineItem>,                │
┃                              ┃│-    pub started: Instant,                    │
┃                              ┃│+    /// Injected, so tests set the time inst…│
┃                              ┃│+    pub clock: Arc<dyn Clock>,               │
┃                              ┃│+    pub started_at: Millis,                  │
┃                              ┃│     pub paid: bool,                          │
┃                              ┃│ }                                            │
┃                              ┃│@@ -40,9 +42,13 @@ impl Checkout {            │
┃                              ┃│     pub fn is_expired(&self) -> bool {       │
┃                              ┃│-        self.started.elapsed().as_secs() > 30│
┃                              ┃│-    }                                        │
┃                              ┃│+        // 30 seconds matches the payment pr…│
┃                              ┃│+        self.clock.now() - self.started_at >…│
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛╰──────────────────────────────────────────────╯
enter diff  A approve  . actions  : commands  ? help    peer to peer · 1 running
```
