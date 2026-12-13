# Chats at 200×50: list, transcript at reading width, and this chat's work

Rendered by `tests/screens.rs` (200×50, the in-memory demo backend).

```text
[NA] [DS]• Northwind API · owner │ Chats  Workflows  Proposals  Agents  Hosts  Memory  People  Notifications 1  Settings
╭ Chats ───────────────────────╮╭ Fix flaky checkout test ─────────────────────────────────────────────────────────────────────────────────────────────────────╮╭ This chat ───────────────────────────╮
│  ◆ Fix flaky checkout … 12m  ││             Ada  40m                                                                                                         ││Proposals                             │
│  ◆ Migrate auth to pas… 50m  ││               The checkout test fails about one run in ten. Can we stop it reading the wall clock?                           ││◆ Inject the clock into checkout … 1/2│
│  Weekly release notes    1d  ││                                                                                                                              ││◆ Sign-off: inject a fake clock 0/1   │
│                              ││             @coder  via claude-code · on build-box  38m                                                                      ││                                      │
│                              ││               Yes. The payment tests already use a fake clock, so it's a small change. I'll propose it.                      ││Runs                                  │
│                              ││                                                                                                                              ││· Implement, review, sh… awaiting-gate│
│                              ││               ✓ Ada answered Fake clock · 37m                                                                                ││                                      │
│                              ││               ◆ proposal “Inject the clock into checkout tests” · open 1/2 · p to review                                     ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││             Ada  12m                                                                                                         ││                                      │
│                              ││               @Mike can you review the timeout? 30 seconds is what the provider uses.                                        ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││             ▸ coder asks you: “Use Postgres or SQLite for the test fixtures?”                                                ││                                      │
│                              ││                 1 Postgres   2 SQLite   r reply   n not now   (tab to the chat first)                                        ││                                      │
│                              ││                 coder decides what to do next. No new permission.                                                            ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││               coder asks you to run something                                                                                ││                                      │
│                              ││                 Allow once lets coder run this once on build-box:                                                            ││                                      │
│                              ││                 │ cargo test -p checkout --features fake-clock                                                               ││                                      │
│                              ││                 in /srv/northwind                                                                                            ││                                      │
│                              ││                 coder describes it as: Run the checkout tests                                                                ││                                      │
│                              ││                 Next, after the question above                                                                               ││                                      │
│                              ││               ◆ proposal “Sign-off: inject a fake clock” · open 0/1 · p to review                                            ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              ││                                                                                                                              ││                                      │
│                              │╰──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯│                                      │
│                              │                                                                                                                                │                                      │
│                              │┏ Message the room ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓│                                      │
│                              │┃Type a message · @ mentions an agent or a person · esc for keys                                                               ┃│                                      │
╰──────────────────────────────╯┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛╰──────────────────────────────────────╯
enter send  alt-enter newline  @ mention  esc leave  ctrl-p commands  f1 help                                                                                            peer to peer · 1 running · demo
```
