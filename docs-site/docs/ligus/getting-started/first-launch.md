# First launch

Ligus is a desktop app for macOS, Windows and Linux. On first launch it
shows one screen: your name, the agents it found, a code folder, security
and your phone. Only your name is needed.

## Install

On macOS, install with Homebrew:

```bash
brew install --cask langstroth-ai/ligus/ligus-app
```

Or grab a bundle for your OS from the
[releases page](https://github.com/langstroth-ai/ligus/releases), or build from source:

```bash
git clone https://github.com/langstroth-ai/ligus.git
cd ligus
cargo tauri build        # bundles for the current OS → target/release/bundle/
# or a fast dev loop without bundling:
cargo tauri dev
```

See [Building the dist](../../operate/ops/build.md) for per-OS details and cross-builds.
Release DMGs for macOS (and the Homebrew cask) are signed and notarized, so
they open normally. Windows and Linux release builds, and anything you build
from source, are unsigned, so first launch needs a nudge:

- **macOS:** right-click → **Open** (or `xattr -dr com.apple.quarantine /Applications/Ligus.app`).
- **Windows:** SmartScreen → **More info → Run anyway**.
- **Linux:** `chmod +x Ligus_*.AppImage && ./Ligus_*.AppImage`.

## First run

The first run is one screen. The headline, **Welcome to Ligus.**, says how
many agents are ready, from what Ligus found on this device.

![Welcome to Ligus. 3 agents ready.: the first run's one screen, with rows for You, Agents (Claude Code, GitHub Copilot CLI and Ollama found), Code folder, Security and Phone, then Start (demo data)](../images/desktop-onboarding-first-light.png#only-light){ width="560" loading=lazy }
![Welcome to Ligus. 3 agents ready.: the first run's one screen, with rows for You, Agents (Claude Code, GitHub Copilot CLI and Ollama found), Code folder, Security and Phone, then Start (demo data)](../images/desktop-onboarding-first-dark.png#only-dark){ width="560" loading=lazy }

- **You**: a display name (prefilled from git) and, optionally, a picture.
  Ligus has already made your account key and this device's key behind the
  scenes; your safety code is behind the **?** (see below).
- **Agents**: what Ligus found here: Claude Code, Codex, the coding CLIs
  installed on this device and Ollama. A CLI that isn't signed in says
  **Sign in first:** and the command to run. Ligus only reads what's
  installed and a CLI's own sign-in state, never another tool's credentials
  or history. **Add an agent** opens the **Add an agent** sheet in place: a
  name, what answers (the coding CLIs on this device, a model server such
  as Ollama, an Anthropic or OpenAI-compatible API key, and anything your
  hosts offer), its model and where it runs. Ligus picks the best one it
  finds, with a test turn on (see [Add an agent](set-up.md#add-an-agent)).
  The **"Let agents edit files and run commands"** checkbox sets the
  permission mode.
- **Code folder**: **Choose…** picks the folder agents work in. It's bound
  to your first workspace on this device only.
- **Security**: **Set up** creates a passkey, then your recovery key (24
  words, shown once). The passkey confirms changes to who's in a workspace
  and what agents may do. Security is optional: **Skip — use Ligus locally
  without a passkey** leaves it off, and the row says **Off (local only)**.
  You use Ligus on this computer as usual, and changes a passkey would
  approve ask for a click instead. Inviting people, adding another
  computer, a phone or a box needs it on first; turn it on any time in
  **Settings → Passkeys & keys** (see
  [Using Ligus without a passkey](../concepts/local-mode.md)). Once the
  words are on screen, **Start** waits until you choose **I wrote them
  down**. If you close the passkey dialog or choose **Cancel**, the row says
  "Passkey not created. You can try again or skip; it's optional." and
  every button works again.
- **Phone**: **Set up after Start** finishes the first run and opens
  **Settings → Set up Ligus**, for a phone, a home box or your other
  computers.

**Start** needs only a name. Ligus makes your first workspace, named after
you (for example "Ana's workspace"), the first time something needs it:
**Add an agent**, **Choose…**, Security's **Set up**, or **Start**.

![The Add an agent sheet: the coding CLIs on this device with their sign-in state, a local model or a gateway on a host, then a name, a model and a test turn (demo data)](../images/desktop-add-agent-light.png#only-light){ width="460" loading=lazy }
![The Add an agent sheet: the coding CLIs on this device with their sign-in state, a local model or a gateway on a host, then a name, a model and a test turn (demo data)](../images/desktop-add-agent-dark.png#only-dark){ width="460" loading=lazy }

### Already use Ligus on another device?

Choose **Already use Ligus on another device? Link this one instead.** at
the bottom of the screen (it's there until your first workspace is made).
This computer becomes one more of your devices, not a new you (starting
here would make a second you, with its own name and keys). It asks no name
and makes no workspace. On your other device, open **Settings → Profile →
My devices → Add a computer**: it shows **Link a device** with a code like
`K7Q-4MX`. Type it here and choose **Continue** (or paste the approval
address it shows under **Other ways to link**). Both screens show the same
code: check it, choose **Codes match**, and confirm on your other device
with your passkey. Then choose **Link** when this computer asks **Link this
computer as Ana?**. Your workspace and your profile come from your other
device. If your relay can't carry the request, choose **Use a request code
instead** (see [From a second desktop](../features/linked-devices.md#desktop)).
One link brings every workspace your other device can add it to (see
[All your workspaces at once](../features/linked-devices.md#all-workspaces)).
**Back** returns to the first screen.

The relay and your team come up when they first mean something: click
the workspace name at the top of the sidebar and choose **Create or join a
workspace…** to invite people or join a team (the
[community relay](../../operate/networking/community-relay.md) is
preselected there). The theme is in **Settings → Appearance**. See
[Onboarding](../features/onboarding.md) for the details.

## What gets written

After the first run:

- The app data dir `ai.ligus.desktop/`: the event store `ligus.db`
  (every workspace's signed events, and the folder you bound to each
  workspace on this device), your account and device records (public
  parts) in `identity.json`, and `settings.json` (preferences and
  connection settings). Private keys, API keys and workspace keys go to
  the OS secret store, not to these files (see
  [Key storage](../concepts/identity.md#key-storage)).
- `<workspace>/ligus.config.toml` — optional file-based runtime +
  transport config.
- `<workspace>/.ligus/` — per-chat git worktrees (`worktrees/`), saved
  patches of interrupted turns (`stopped-turns/`) and the workspace's
  `runtimes.json` / `mcp-servers.json`.

Everything is local. Nothing leaves your machine unless you
explicitly configure a transport (relay endpoint or LAN discovery
toggle).

## Your account and safety code {#your-account-and-safety-code}

There is no sign-in. On first launch Ligus makes an account key and a random
account id on this device, silently, and certifies this device with it.
The first run shows your **safety code** (behind the **?** on You), the fingerprint of that key, which
people compare with the code they see for you (see
[Identity & devices](../concepts/identity.md#safety-code)).

- **More devices** join your account from **Settings → Profile → My
  devices** (**Add a phone**, **Add a computer**). They don't sign in
  anywhere. **Add a computer** shows a short code, and the computer types
  it in the desktop app's first run (**Already use Ligus on another device? Link this one
  instead.**), in `lt` (**Add to my devices**) or with `ligus devices request
  --code`. Don't invite yourself from another computer: that makes
  a second member. See [Add a computer](../features/linked-devices.md).
- **Commits** Ligus makes on your behalf are attributed to the commit email
  in your profile.
- **Reaching people** works through invite links and through the workspaces
  you share. See [People, contacts & DMs](../features/collaborators.md).

A GitHub, GitLab or Forgejo connection is only ever for repository work,
never for signing in.

## Reset local data

To start completely over on a device, use **Settings → Danger zone →
"Reset local data"**. It wipes this device's chats, identity, keys,
settings, and workspaces, then relaunches Ligus fresh.

This is the **supported way to start over** — uninstalling the app leaves
your data behind on disk. If you ever need to clean up manually, Ligus's
data directory is:

| OS | Path |
|---|---|
| macOS | `~/Library/Application Support/ai.ligus.desktop` |
| Windows | `%APPDATA%\ai.ligus.desktop` (plus `%LOCALAPPDATA%\ai.ligus.desktop` for the WebView2 cache) |
| Linux | `~/.local/share/ai.ligus.desktop` |

!!! danger "Reset is irreversible"
    Reset local data cannot be undone. Anything not synced to a peer or
    pushed to git is gone. Back up your workspace folder first if in doubt.

## Next steps

- [Start your first chat](first-chat.md)
- [Add another agent](set-up.md#add-an-agent), or change an agent's model
  or where it runs from its **⋯** menu
- [See what's left to set up](../features/set-up-ligus.md)
- [Set up a relay so peers can find you](../../operate/networking/self-host.md)
