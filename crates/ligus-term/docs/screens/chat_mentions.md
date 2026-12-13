# Composer with the @mention popup

Rendered by `tests/screens.rs` (110×32, the in-memory demo backend).

```text
[NA] [DS]• Northwind API · owner │ Chats Workflows Props Agents Hosts Memory People Notifs 1 Settings
╭ Chats ───────────────────────╮╭ Fix flaky checkout test · 1/3 ─────────────────────────────────────────────╮
│  ◆ Fix flaky checkout … 12m  ││  The checkout test fails about one run in ten. Can we stop it reading the  │
│  ◆ Migrate auth to pas… 50m  ││  wall clock?                                                               │
│  Weekly release notes    1d  ││                                                                            │
│                              ││@coder  via claude-code · on build-box  38m                                 │
│                              ││  Yes. The payment tests already use a fake clock, so it's a small change.  │
│                              ││  I'll propose it.                                                          │
│                              ││                                                                            │
│                              ││  ✓ Ada answered Fake clock · 37m                                           │
│                              ││  ◆ proposal “Inject the clock into checkout t…” · open 1/2 · p to review   │
│                              ││                                                                            │
│                              ││Ada  12m                                                                    │
│                              ││  @Mike can you review the timeout? 30 seconds is what the provider uses.   │
│                              ││                                                                            │
│                              ││▸ coder asks you: “Use Postgres or SQLite for the test fixtures?”           │
│                              ││    1 Postgres   2 SQLite   r reply   n not now   (tab to the chat first)   │
│                              ││    coder decides what to do next. No new permission.                       │
│                              ││                                                                            │
│                              ││  coder asks you to run something                                           │
│                              ││    Allow once lets coder run this once on build-box:                       │
│                              ││    │ cargo test -p checkout --features fake-clock                          │
│                              ││    in /srv/northwind                                                       │
│                              ││    coder describes it as: Run the checkout tests                           │
│                              ││    Next, after the question above                                          │
│                              ││ ┏ Mention ━━━━━━━━━━━━━━━━━━━━━━━━━┓ clock” · open 0/1 · p to review       │
│                              │╰─┃@coder           Agent            ┃───────────────────────────────────────╯
│                              │  ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
│                              │┏ Message the room ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
│                              │┃Thanks! @co                                                                 ┃
╰──────────────────────────────╯┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛
enter send  alt-enter newline  @ mention  esc leave  ctrl-p commands  f1 help  peer to peer · 1 running · demo
```
