# An agent streaming its reply

Rendered by `tests/screens.rs` (110×32, the in-memory demo backend).

```text
[NA] [DS]• Northwind API · owner │ Chats Workflows Props Agents Hosts Memory People Notifs 1 Settings
┏ Chats ━━━━━━━━━━━━━━━━━━━━━━━┓╭ Fix flaky checkout test · 1/3 ─────────────────────────────────────────────╮
┃  ◆ Fix flaky checkout … 12m  ┃│  Yes. The payment tests already use a fake clock, so it's a small change.  │
┃  ◆ Migrate auth to pas… 50m  ┃│  I'll propose it.                                                          │
┃  Weekly release notes    1d  ┃│                                                                            │
┃                              ┃│  ✓ Ada answered Fake clock · 37m                                           │
┃                              ┃│  ◆ proposal “Inject the clock into checkout t…” · open 1/2 · p to review   │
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
┃                              ┃│@coder  via claude-code · on build-box  now  ⠋ 00:00                        │
┃                              ┃│  ▸ read_file src/checkout.rs done                                          │
┃                              ┃│  Thirty seconds matches the provider's ▍                                   │
┃                              ┃╰────────────────────────────────────────────────────────────────────────────╯
┃                              ┃ @reviewer is thinking…
┃                              ┃╭ Message the room ──────────────────────────────────────────────────────────╮
┃                              ┃│i to write · @ mentions an agent or a person                                │
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛╰────────────────────────────────────────────────────────────────────────────╯
i write  N new chat  tab pane  . actions  : commands  ? help                   peer to peer · 1 running · demo
```
