# Add an agent: a model (suggestions)

Rendered by `tests/setup.rs` (110×32, the in-memory demo backend).

```text
[NA] [DS]• Northwind API · owner │ Chats Workflows Props Agents Hosts Memory People Notifs 1 Settings
┏ Chats ━━━━━━━━━━━━━━━━━━━━━━━┓╭ Fix flaky checkout test · 1/3 ─────────────────────────────────────────────╮
┃  ◆ Fix flaky checkout … 12m  ┃│  The checkout test fails about one run in ten. Can we stop it reading the  │
┃  ◆ Migrate auth to pas… 50m  ┃│  wall clock?                                                               │
┃  Weekly release notes    1d  ┃│                                                                            │
┃                              ┃│@coder  via claude-code · on build-box  38m                                 │
┃                              ┃│  Yes. The payment tests already use a fake clock, so it's a small change.  │
┃                              ┃│  I'll propose it.                                                          │
┃                              ┃│                                                                            │
┃                              ┃│  ✓ Ada answered Fake clock · 37m                                           │
┃                              ┃│  ◆ proposal “Inject the clock into checkout t…” · open 1/2 · p to review   │
┃                ┏ Add an agent · 3 of 5 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓                │
┃                ┃Model                                                                     ┃                │
┃                ┃› sonnet                                                                  ┃rovider uses.   │
┃                ┃  ↑↓ sonnet  opus  haiku                                                  ┃                │
┃                ┃  The model this agent uses. For a coding CLI, empty is the CLI's own     ┃res?”           │
┃                ┃  default.                                                                ┃e chat first)   │
┃                ┃                                                                          ┃                │
┃                ┃enter next · tab next field · shift-tab back · esc cancel                 ┃                │
┃                ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛                │
┃                              ┃│    Allow once lets coder run this once on build-box:                       │
┃                              ┃│    │ cargo test -p checkout --features fake-clock                          │
┃                              ┃│    in /srv/northwind                                                       │
┃                              ┃│    coder describes it as: Run the checkout tests                           │
┃                              ┃│    Next, after the question above                                          │
┃                              ┃│  ◆ proposal “Sign-off: inject a fake clock” · open 0/1 · p to review       │
┃                              ┃╰────────────────────────────────────────────────────────────────────────────╯
┃                              ┃
┃                              ┃╭ Message the room ──────────────────────────────────────────────────────────╮
┃                              ┃│i to write · @ mentions an agent or a person                                │
┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛╰────────────────────────────────────────────────────────────────────────────╯
i write  N new chat  tab pane  . actions  ctrl-p commands  f1 help             peer to peer · 1 running · demo
```
