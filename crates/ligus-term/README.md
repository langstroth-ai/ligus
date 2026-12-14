<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/lt-lockup-dark.svg">
    <img alt="lt, the Ligus terminal: the Ligus mark (seven hexagonal cells) beside the wordmark lt" src="assets/lt-lockup-light.svg" width="418" height="100">
  </picture>
</p>

# lt: Ligus in the terminal

`lt` is the terminal app for Ligus: talk to agents, review their proposals
and run workflows from your shell. (Ligus is short for *ligustica*, the
Italian honeybee.)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/readme/lt-chats-dark.png">
  <img alt="lt showing a chat: the chat list on the left; on the right @coder replies and files a proposal, Ada asks Mike to review the timeout, and @coder asks a question and asks to run a command (demo data)" src="assets/readme/lt-chats-light.png" width="952">
</picture>

```sh
brew install langstroth-ai/ligus/lt
lt --demo        # the whole UI on sample data, nothing to set up
```

- **One of your devices.** Type the short code your desktop shows and `lt`
  acts as you, in all your workspaces at once. It has its own keys, signs
  what it does and syncs end-to-end encrypted through the workspace's relay.
- **Agents propose, you decide.** Review, vote on and apply proposals from
  one queue; approve workflow gates; see what every agent and host is doing.
- **Scriptable.** A plain line mode with exit codes, for other agents and CI.

[Docs](https://docs.langstroth.ai/ligus/) ·
[Ligus desktop](https://github.com/langstroth-ai/ligus) ·
[Relay](https://github.com/langstroth-ai/langstroth-relay) ·
[Discussions](https://github.com/langstroth-ai/ligus/discussions) ·
[Releases](https://github.com/langstroth-ai/ligus-term/releases)

## About

`lt` is a terminal client for orchestrating Ligus agents. Point it at a
local setup (`ligus-local`) or a Kubernetes deployment (`ligus-k8s` and the
`ligus` Helm chart) and, from the terminal:

- found or join the workspace, and admit its `ligus serve` box and workers;
- start and watch workflow runs, and approve or reject their gates;
- see what every agent and host is doing;
- review, vote on and apply proposals from one queue;
- talk to agents in chats, with their tool calls shown live.

![lt --demo: starting a run of the "Implement, review, ship" workflow, its agent stages finishing one by one, then approving its sign-off gate](assets/lt-demo.gif)

> **Status: early.** `lt` lives in the [ligus](https://github.com/langstroth-ai/ligus)
> repository (`crates/ligus-term`) and builds against the Ligus crates next
> to it, with the same version. `lt --demo` runs the same UI on an in-memory sample. What isn't wired yet
> is listed in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#what-is-wired).

**Deliberately not in `lt`:** direct messages, people's online status and
typing indicators, approving another device of your own (`lt` can show a
link code, but your desktop approves the device), and rotating the
workspace key. Use the Ligus desktop or phone app for those. `lt` ignores
DM invites and presence beats it receives from other devices.

The screenshots here come from `lt --demo`;
`scripts/capture-screenshots.sh` regenerates them (and the ones on
langstroth.ai and docs.langstroth.ai) for a release.

## Install

Prebuilt binaries start with 0.1.1, for macOS (Apple Silicon and Intel) and
Linux (arm64 and x86_64; static musl builds that run on any distribution).
Until the Ligus release builds `lt` too ([RELEASING.md](RELEASING.md)), they
come from the `langstroth-ai/ligus-term` releases (the newest is 0.7.0).

### Homebrew (macOS and Linux)

```sh
brew install langstroth-ai/ligus/lt
lt --version
```

The formula lives in the [langstroth-ai/homebrew-ligus](https://github.com/langstroth-ai/homebrew-ligus)
tap, next to the `ligus` CLI and the `ligus-app` desktop cask. It conflicts
with Homebrew's `localtunnel`, which also installs an `lt` binary.

### Direct download

Each [release](https://github.com/langstroth-ai/ligus-term/releases) has
one binary per target, `lt-<target>`, with a `lt-<target>.sha256` next to
it. Check the checksum before you run it:

```sh
version=v0.7.0
target=aarch64-apple-darwin   # or x86_64-apple-darwin, aarch64-unknown-linux-musl, x86_64-unknown-linux-musl
base=https://github.com/langstroth-ai/ligus-term/releases/download/$version
curl -fLO "$base/lt-$target" -O "$base/lt-$target.sha256"
shasum -a 256 -c "lt-$target.sha256"   # or: sha256sum -c
mkdir -p ~/.local/bin && install -m 0755 "lt-$target" ~/.local/bin/lt
lt --version
```

### Tab completion and the man page

Homebrew installs both. Otherwise `lt` prints them itself (without opening
a device):

```sh
lt completions bash > ~/.local/share/bash-completion/completions/lt
lt completions zsh  > "${fpath[1]}/_lt"
lt completions fish > ~/.config/fish/completions/lt.fish
lt man > ~/.local/share/man/man1/lt.1
```

They complete flags, commands, help topics, themes and workspace names
(after `--workspace` and `use`, read from the workspace list only, never
the secret store). `lt help completions` has the same.

### From source

Rust 1.94 or newer, from a checkout of the ligus repository, where `lt`
now lives:

```sh
git clone https://github.com/langstroth-ai/ligus
cd ligus
cargo install --locked --path crates/ligus-term
```

The binary is `lt`.

## Using lt

The guide is on the docs site: [lt: Ligus in the terminal](https://docs.langstroth.ai/ligus/reference/lt/). It covers
the [quick start](https://docs.langstroth.ai/ligus/reference/lt/#quick-start),
[using lt as one of your devices](https://docs.langstroth.ai/ligus/reference/lt/#use-lt-as-one-of-your-devices),
[connecting to a local or Kubernetes deployment](https://docs.langstroth.ai/ligus/reference/lt/#connect-to-a-local-or-kubernetes-deployment),
[workflows, agents, hosts and proposals](https://docs.langstroth.ai/ligus/reference/lt/#orchestration),
[guided setup](https://docs.langstroth.ai/ligus/reference/lt/#guided-setup),
[plain mode and scripting](https://docs.langstroth.ai/ligus/reference/lt/#plain-mode-and-scripting),
[screens and keybindings](https://docs.langstroth.ai/ligus/reference/lt/#screens-and-keybindings),
[passkeys in a terminal](https://docs.langstroth.ai/ligus/reference/lt/#passkeys-in-a-terminal) and
[configuration and themes](https://docs.langstroth.ai/ligus/reference/lt/#configure).

`lt` also documents itself:

```sh
lt --help              # every flag, environment variable and exit code
lt help                # the topics: quickstart, keys, plain, agents, kubernetes, ...
```

Text captures of every screen are in [docs/screens](docs/screens/README.md).

## Documentation

- Using Ligus: [docs.langstroth.ai/ligus](https://docs.langstroth.ai/ligus/),
  including [workflows](https://docs.langstroth.ai/ligus/features/workflows/),
  [proposal sets](https://docs.langstroth.ai/ligus/features/proposal-sets/),
  [multi-agent chats](https://docs.langstroth.ai/ligus/features/multi-agent/)
  and [tools and consent](https://docs.langstroth.ai/ligus/concepts/tools-and-consent/).
- Operating Langstroth: [docs.langstroth.ai/operate](https://docs.langstroth.ai/operate/),
  including [Kubernetes](https://docs.langstroth.ai/operate/deploy/kubernetes/),
  [the serve box](https://docs.langstroth.ai/operate/ops/serve-box/),
  [admitting a box](https://docs.langstroth.ai/operate/ops/admitting-a-box/)
  and [self-hosting a relay](https://docs.langstroth.ai/operate/networking/self-host/).
- How `lt` is built: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
- The project: [langstroth.ai](https://langstroth.ai).

## Releasing

`lt` lives in the ligus repository and takes its version. Moving its
release (binaries, Homebrew formula) onto the ligus release pipeline is
described in [RELEASING.md](RELEASING.md).

## Contributing

Issues and pull requests are welcome; questions go to GitHub issues and
discussions. [AGENTS.md](AGENTS.md) covers building, testing and running
(for people and agents alike); run its checks before you open a pull
request.

## Security

Please don't open a public issue for a vulnerability. Report it privately
through this repository's **Security → Report a vulnerability** tab. The
scope and process are in the Ligus
[security policy](https://github.com/langstroth-ai/ligus/blob/main/SECURITY.md).

## License

MIT. See [LICENSE](LICENSE).
