# AGENTS.md: working on lt

How an agent (or a person) builds, tests and runs `lt`. Read
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) before changing structure.

## Build

`lt` is the `ligus-term` crate of the ligus workspace (`crates/ligus-term`).
From the repository root:

```sh
cargo build --locked -p ligus-term
```

It depends on `ligus-core` and `ligus-runtime` by path, through the
workspace, so it always builds against the crates next to it and shares the
workspace's `Cargo.lock`, version and `deny.toml`.

Rust 1.94 or newer, edition 2024. The binary is `target/debug/lt`.

## Test

Run all of these before committing, from the repository root. The
workspace CI (`.github/workflows/ci.yml`) runs the tests on Linux and macOS
as part of the whole workspace, and its `lt lint` step runs the first two
(clippy with `--no-deps`, so only lt's code is linted) on Linux. The web
job checks lt's colour copies with `scripts/sync-theme-tokens.sh --check`:

```sh
cargo fmt -p ligus-term --check
cargo clippy -p ligus-term --all-targets --locked --no-deps -- -D warnings
cargo test --locked -p ligus-term
cargo deny check                      # licenses, advisories, sources (if installed)
scripts/check-no-test-presence.sh     # test-only crate features stay out of lt
```

What the tests cover:

| File | What |
|---|---|
| `tests/screens.rs` | Every screen rendered into a ratatui `TestBackend` and compared as text (insta snapshots in `tests/snapshots/`) |
| `tests/reducer.rs` | The reducer: messages in, state and effects out, no backend |
| `tests/keymap.rs` | Default bindings, contexts, typing rules, config overrides and errors |
| `tests/help.rs` | `lt --help` and `lt help`: every flag, plain command, record and environment variable documented, the key table built from the keymap, `--json` output |
| `tests/cli.rs` | The `lt` binary: `--version`, plain mode on a pipe, refusals, the data dir |
| `tests/setup.rs` | Guided setup in the full-screen app over the demo backend (the real engine): the Set up list, a flow per field type, a failed check with its fix, a person's hand-off, cancel, dry run, empty states, and a secret that never reaches the screen, `Debug`, the effects or the log |
| `tests/real_backend.rs` | The real backend: two devices through the in-process test relay (create, invite, join, chat, streamed replies through both dispatch gates, proposals, vote, apply on host, people, hosts, lockdown), a chat's scratch repo (made, set, kept), a device reopened from disk, and agent runtimes found on the device (stub `claude` and `codex` on a temporary `PATH`, a fake Ollama) and added as agents |
| `tests/real_handoff.rs` | The passkey hand-off over the real backend: a linked computer's setup step confirmed on the person's desktop (an approver stub on the test relay's mailbox), a stranger's answer and a replayed confirmation refused, Not me, Esc's cancel abort, expiry and asking again, a hand-off left waiting resumed (and not on another device), cancelled, and an older relay's fallback to the usual sheet |
| `tests/real_link.rs` | Add to my devices over the real backend: a fresh install and an install already in the workspace link as a person's device (request, the desktop's grant with a passkey, the approver check, redeem), post as the person, single use, and the refusals of a linked install |
| `tests/orchestration.rs` | Orchestration over the real backend: founding a deployment's workspace, admitting a worker-like box, a workflow run end to end (a stage on the box, a gate approved from `lt`, a local stage), host beats, the invite-signature check, that a turn is never answered on the sender's device on its own, Run here this time, a computer running only its own person's agents, the checkout binding, one-shot plain mode, and that DM invites and people's presence beats are ignored |
| `tests/support/` | Helpers for the two above: file secrets, the relay, a fake model, the software passkey, devices |
| `src/**` unit tests | Fake backend behavior, the presence loopback hand-off, the recovery-words file, data-dir rules, text editing, plain-mode scripts and one-shot records and exit codes |

When a UI change alters a screen, the snapshot test fails and shows the
diff. If the new screen is right, accept it and refresh the captures in
`docs/screens/`:

```sh
INSTA_UPDATE=always LT_WRITE_SCREENS=1 cargo test --test screens --test setup
git diff tests/snapshots docs/screens   # read it before committing
```

## Run

```sh
cargo run -- --demo          # sample workspaces
LT_DATA_DIR=$(mktemp -d) LIGUS_SECRET_BACKEND=file cargo run   # a throwaway real device
cargo run -- --demo --plain  # line mode; type help
```

An agent can't drive the full-screen UI, so check behavior through plain
mode, which uses the same backend:

```sh
printf 'chats\nopen 1\nsay @coder fix it\nwait 5\nproposals\nquit\n' | cargo run -q -- --demo --plain
```

Or one command at a time, the way another agent scripts it (exit 0 ok,
then the shared table: 1 failed, 2 usage, 3 precondition, 4 a person must
act, 5 not found, 6 refused, 7 offline; `lt help exit-codes`):

```sh
cargo run -q -- --demo --plain runs
cargo run -q -- --demo --plain run 2 "this week"   # starts and follows a run
```

Or add a snapshot test that drives the reducer with keys (see
`tests/common/mod.rs`, `Harness`).

`lt` deliberately has no direct messages, people's presence or typing,
device linking or key rotation; don't add them.

## Artwork

`assets/` holds the README header, screen images, the demo GIF and the
GitHub social preview. The mark and colours are the Ligus brand kit's
(`assets/branding/` in the ligus repo); don't draw a new logo. Regenerate:

```sh
cargo run --example screenshots          # assets/screens/*.svg from the demo backend
python3 assets/tools/lockup.py Inter-Bold.ttf Inter-Medium.ttf   # lockups + social-preview.svg (fontTools, Inter)
npx svgo@3.3.2 --config assets/tools/svgo.config.mjs assets/*.svg assets/screens/*.svg
rsvg-convert assets/social-preview.svg -o assets/social-preview.png
pngquant --quality 80-95 --strip -f --ext .png assets/social-preview.png && oxipng -o 4 assets/social-preview.png
cargo build --locked && vhs assets/tools/demo.tape && gifsicle -O3 --lossy=30 -b assets/lt-demo.gif
```

`examples/screenshots.rs` is dev-only: an example, never part of the `lt`
binary. The tape runs `lt --demo` only, with a throwaway `LT_DATA_DIR` and
`LIGUS_SECRET_BACKEND=file`. The terminal mark (`src/ui/splash.rs`) shows on
the first-run and empty-chat screens, hides when it doesn't fit, is a
colourless silhouette in mono, and never appears in plain mode.

## Rules

- **Never the owner's data.** UI tests run against `backend::fake`. Tests
  of the real backend (`tests/real_backend.rs`) use temporary data dirs,
  `LIGUS_SECRET_BACKEND=file` (never the login keychain), the crates'
  in-process test relay and a software passkey. Never point `lt` at a real
  data dir from a test, never run a real `ligus` binary without
  `LIGUS_DATA_DIR` set to a temp dir and `LIGUS_SECRET_BACKEND=file`, and
  never cause a macOS permission prompt.
- **No authorization in the UI.** Whether an action is allowed comes from the
  backend as `Allowed::No(reason)`. The UI shows the reason and disables the
  action; it never re-derives rank rules.
- **The reducer stays pure.** `app::update` changes state and returns
  `Effect`s. It never awaits, never calls the backend, never draws. Rendering
  (`ui::*`) only reads state.
- **Keys go through the keymap.** Add an action to `keymap::BINDINGS` (its
  context, config name, help text and default keys), handle it in
  `app::update`, and the help overlay, `--print-config` and config overrides
  pick it up.
- **Every screen has a snapshot.** A new screen or overlay gets a test in
  `tests/screens.rs` and a line in `docs/screens/README.md`.
- **Plain mode follows the TUI.** A new view or action gets a plain command
  and a record format.

## Docs links

`src/help_links.rs` holds the docs page and section behind every `?`
explanation ("Learn more", opened with ctrl-o). It is generated from the
map in the ligus repo (`web/src/lib/helpLinks.json`, which the desktop uses
too); never edit it by hand. After the map changes, from the repository root:

```sh
python3 docs-site/tools/help_links.py rust crates/ligus-term/src/help_links.rs
python3 docs-site/tools/help_links.py rust crates/ligus-term/src/help_links.rs --check   # in sync?
```

A new `?` here uses a help id from that map; add the id there first (ligus
CI checks every mapped anchor exists in the built docs).

## Dependencies

Direct dependencies are pinned to releases that were at least 7 days old
when chosen. After adding or updating a dependency, check:

```sh
python3 crates/ligus-term/scripts/check-dep-age.py 7    # lists anything in lt's graph newer than 7 days
cargo update -p NAME@NEW --precise OLD
```

## Commits

Small, logical commits, through pull requests to the ligus repository.
Releasing `lt` from this repository is described in
[RELEASING.md](RELEASING.md).
