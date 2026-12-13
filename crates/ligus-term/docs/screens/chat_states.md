# Chats: failed, paused and working chips

Rendered by `tests/screens.rs` (110×32, the in-memory demo backend).

```text
[NA] [DS]• Northwind API · owner │ Chats Workflows Props Agents Hosts Memory People Notifs 1 Settings
┏ Chats ━━━━━━━━━━━━━━━━━━━━━━━┓╭ Fix flaky checkout test · 1/3 ─────────────────────────────────────────────╮
┃  ✕ Fix flaky checkout … 12m  ┃│Ada  40m                                                                    │
┃  ‖ Migrate auth to pas… 50m  ┃│  The checkout test fails about one run in ten. Can we stop it reading the  │
┃  ⠋ Weekly release notes  1d  ┃│  wall clock?                                                               │
┃                              ┃│                                                                            │
┃                              ┃│@coder  via claude-code · on build-box  38m                                 │
┃                              ┃│  Yes. The payment tests already use a fake clock, so it's a small change.  │
┃                              ┃│  I'll propose it.                                                          │
┃                              ┃│                                                                            │
┃                              ┃│  ✓ Ada answered Fake clock · 37m                                           │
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
┃                              ┃│                                                                            │
┃                              ┃╰────────────────────────────────────────────────────────────────────────────╯
┃                              ┃
┃                              ┃╭ Message the room ──────────────────────────────────────────────────────────╮
┃                              ┃│i to write · @ mentions an agent or a person                                │
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛╰────────────────────────────────────────────────────────────────────────────╯
i write  N new chat  tab pane  . actions  : commands  ? help                   peer to peer · 1 running · demo
```
