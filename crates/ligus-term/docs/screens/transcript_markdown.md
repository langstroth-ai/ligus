# The transcript: Markdown, tool calls with times, expanded with o

Rendered by `tests/screens.rs` (110×44, the in-memory demo backend).

```text
[NA] [DS]• Northwind API · owner │ Chats Workflows Props Agents Hosts Memory People Notifs 1 Settings
┏ Chats ━━━━━━━━━━━━━━━━━━━━━━━┓╭ Fix flaky checkout test · 1/3 ─────────────────────────────────────────────╮
┃  ◆ Fix flaky checkout … 12m  ┃│                                                                            │
┃  ◆ Migrate auth to pas… 50m  ┃│  ✓ Ada answered Fake clock · 37m                                           │
┃  Weekly release notes    1d  ┃│  ◆ proposal “Inject the clock into checkout t…” · open 1/2 · p to review   │
┃                              ┃│                                                                            │
┃                              ┃│Ada  12m                                                                    │
┃                              ┃│  @Mike can you review the timeout? 30 seconds is what the provider uses.   │
┃                              ┃│                                                                            │
┃                              ┃│▸ coder asks you: “Use Postgres or SQLite for the test fixtures?”           │
┃                              ┃│    1 Postgres   2 SQLite   r reply   n not now   (tab to the chat first)   │
┃                              ┃│    coder decides what to do next. No new permission.                       │
┃                              ┃│                                                                            │
┃                              ┃│  coder asks you to run something                                           │
┃                              ┃│    Allow once lets coder run this once on build-box:                       │
┃                              ┃│    │ cargo test -p checkout --features fake-clock                          │
┃                              ┃│    in /srv/northwind                                                       │
┃                              ┃│    coder describes it as: Run the checkout tests                           │
┃                              ┃│    Next, after the question above                                          │
┃                              ┃│  ◆ proposal “Sign-off: inject a fake clock” · open 0/1 · p to review       │
┃                              ┃│                                                                            │
┃                              ┃│@coder  via claude-code · on build-box  1m                                  │
┃                              ┃│  ▾ run_command cargo test -p checkout done 9s                              │
┃                              ┃│      test checkout::expires ... ok                                         │
┃                              ┃│      test result: ok. 18 passed; 0 failed                                  │
┃                              ┃│  ▸ edit_file src/checkout.rs error 0.1s                                    │
┃                              ┃│  The fix                                                                   │
┃                              ┃│  The test reads the wall clock, so Checkout::is_expired flips under        │
┃                              ┃│  load. Two changes:                                                        │
┃                              ┃│  • inject a Clock                                                          │
┃                              ┃│  • set the time in the test                                                │
┃                              ┃│  ┌ rust ────────────────────────────────────────────────────────────────   │
┃                              ┃│  │ pub const CHECKOUT_TIMEOUT: Duration = Duration::from_secs(30);         │
┃                              ┃│  └──────────────────────────────────────────────────────────────────────   │
┃                              ┃│  That's all.                                                               │
┃                              ┃│                                                                            │
┃                              ┃│@coder  via claude-code · on build-box  now  ⠋ 00:12                        │
┃                              ┃│  Running the suite again▍                                                  │
┃                              ┃╰────────────────────────────────────────────────────────────────────────────╯
┃                              ┃
┃                              ┃╭ Message the room ──────────────────────────────────────────────────────────╮
┃                              ┃│i to write · @ mentions an agent or a person                                │
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛╰────────────────────────────────────────────────────────────────────────────╯
i write  N new chat  tab pane  . actions  : commands  ? help                   peer to peer · 1 running · demo
```
