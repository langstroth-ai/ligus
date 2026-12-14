# Releasing lt from the ligus repository

`lt` (the `ligus-term` crate) is a member of the ligus workspace and takes
the workspace version, so an `lt` build is always the Ligus release it was
built with. Its tests run in the workspace CI (`.github/workflows/ci.yml`,
Linux and macOS; the Windows jobs exclude it, as `lt` doesn't ship for
Windows).

The ligus release pipeline doesn't build or publish `lt` yet. Until it
does, the last published `lt` binaries and `Formula/lt.rb` are the ones
from the `langstroth-ai/ligus-term` repository, and the download
instructions (the README's Install and the docs site's
`docs-site/docs/ligus/reference/lt.md`) still point there.

The standalone repository's release workflows and scripts were not carried
over as live files. They are in this crate's history: the subtree merge of
`langstroth-ai/ligus-term` at `ed32c347` has `.github/workflows/ci.yml`,
`.github/workflows/cut-release.yml`, `.github/workflows/release.yml`,
`.github/actions/build-lt/action.yml` and `scripts/{ensure-release.sh,
check-release-assets.py, check-release-config.sh, macos-sign.sh,
tap-push.sh, test-release-workflow.rb, test-tap-push.sh}`
(`git show ed32c347:<path>`).

## What the ligus pipeline needs

1. **Build `lt` for its four targets** (`aarch64-apple-darwin`,
   `x86_64-apple-darwin`, `x86_64-unknown-linux-musl`,
   `aarch64-unknown-linux-musl`) next to the CLI. Either add an `lt` job to
   `release-cli.yml` (and its build action) or a `release-lt.yml` that
   `release.yml` calls the way it calls `release-cli.yml`. Build with
   `cargo build --locked --release -p ligus-term --target <target>`; the
   binary is `lt`. Upload `lt-<target>` and `lt-<target>.sha256` into the
   same draft release as the desktop and CLI assets.
2. **macOS signing.** `lt` was signed with the Developer ID as
   `ai.ligus.term` (the identifier its secret store names) and notarized.
   Reuse the ligus release's Apple secrets and signing step with that
   identifier; don't change the identifier, or existing installs lose
   access to their keychain items.
3. **Asset check.** `scripts/check-release-assets.py` (the ligus one) must
   expect the eight `lt` files, so a release can't publish without them.
4. **Version check.** `scripts/check-release-config.sh` needs no `lt`
   entry while `lt` takes `version.workspace = true`; if that ever changes,
   it must check `crates/ligus-term/Cargo.toml` too.
5. **CI target matrix.** Add the four `lt` targets to `ci.yml`'s
   `cli-targets` (or a sibling job), so a target that stops building fails
   in CI instead of in a release. `scripts/test-release-workflow.rb` checks
   the CI and release matrices match; extend it to the `lt` matrix.
6. **Homebrew.** The `formula` job writes `Formula/lt.rb` on
   `langstroth-ai/homebrew-ligus` after publish, through
   `scripts/tap-push.sh` (already in the ligus repo, shared with the cask
   and the CLI formula). Port the `lt.rb` template from the old
   `release.yml` (`class Lt < Formula`, one `url`/`sha256` per target,
   completions and the man page from `lt completions` and `lt man`), with
   `url`s pointing at `langstroth-ai/ligus` release assets. The formula's
   version jumps from the last standalone `lt` (0.7.x) to the Ligus
   version; that is expected.
7. **Promotion.** `promote-release.yml` should check `Formula/lt.rb` on the
   tap is at the release's version, as it does for the CLI formula and the
   cask.
8. **After the first release from here:** update the "Direct download"
   sections of the README and of `docs-site/docs/ligus/reference/lt.md`
   and the CHANGELOG link to
   `langstroth-ai/ligus` releases, then archive `langstroth-ai/ligus-term`
   with a pointer to `crates/ligus-term`.
