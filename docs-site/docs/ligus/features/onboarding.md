# Onboarding

Ligus's first run appears automatically the first time you open the app on
a fresh data dir. It is gated on the data dir itself: it shows until
`settings.json` in `ai.ligus.desktop/` records `"onboarded": true`, which
finishing it writes. Nothing in the webview's own storage counts, and
neither does a display name, so deleting the data dir (or resetting it)
always brings the first run back with a new identity. The feature tour that
runs after it is tracked the same way (`"tour_seen"`); reopen the tour any
time from ⌘K → **Take the tour**.

## The first screen {#the-first-question}

The first run is one screen. Its headline, **Welcome to Ligus.**, says how
many agents are ready to use, from what it found on this device: Claude
Code, Codex, the coding CLIs installed here (each with its own sign-in
state) and Ollama. A CLI that isn't signed in shows **Sign in first:** and
the command that signs it in. Detection only reads what's installed and a
CLI's own sign-in state; it never reads another tool's credentials or
history.

| Row         | What it does                                          |
|-------------|-------------------------------------------------------|
| You         | Display name (prefilled from git) and an optional picture; your safety code is behind the **?** |
| Agents      | The agents found here. **Add an agent** opens the **Add an agent** sheet in place. The **"Let agents edit files and run commands"** checkbox sets the permission mode |
| Code folder | **Choose…** binds a folder to your first workspace, on this device only |
| Security    | **Set up** makes a passkey, then your recovery key; **Skip — use Ligus locally without a passkey** leaves security off |
| Phone       | **Set up after Start** finishes the first run and opens **Settings → Set up Ligus** |

Only a name is needed. **Start** saves it and opens Ligus.

Your first workspace (named after you, for example "Ana's workspace") is
made the first time something needs it: **Add an agent**, **Choose…**,
Security's **Set up**, or **Start**. No relay is asked for it. If the app
quits before you finish, the next first run reuses the same workspace
instead of making another (`"first_run_workspace"` in `settings.json`).

**Security is optional, but never half-done.** **Skip — use Ligus locally
without a passkey** leaves it off: the row then says **Off (local only)**,
and under it "You can turn it on later in Settings. You'll need it before
you invite people or add another computer, a phone or a box." While it's
off, you use Ligus on this computer as usual, and a change a passkey would
approve (adding an agent or a repository, say) asks for a click in a
**Confirm** sheet instead. See
[Using Ligus without a passkey](../concepts/local-mode.md).
Once you choose **Set up**, the recovery key's 24 words are shown once, and
**Start** stays off until you choose **I wrote them down**. If the passkey
was made but the recovery key wasn't, the button says **Create a recovery
key** and makes only that.

If you close the system passkey dialog (Windows Hello, Touch ID), the
**Create a passkey** sheet stays up and offers your browser instead, or
**Cancel**. Cancelling, a timeout or an error leaves nothing half-made: every
button works again and the row says "Passkey not created. You can try again
or skip; it's optional." **Set up** tries again; **Start** goes on without
it.

The agent row's sheet is the same **Add an agent** sheet as everywhere
else (see [Add an agent](../getting-started/set-up.md#add-an-agent)), with
the best source found already picked and a test turn on. An agent that runs
on this device also answers untagged messages here. You can add
more agents later from ⌘K or the **Agents & tools** pane.

The relay and your team aren't asked here. They come up when they first
mean something: when you invite someone or join a team (**Create or join
a workspace…** in the workspace menu, opened by clicking the workspace name
at the top of the sidebar). The theme is in **Settings → Appearance**.

### Link this device instead {#link-this-device}

At the bottom of the screen, **Already use Ligus on another device? Link
this one instead.** links this device to your account instead of starting
here. The line is gone once the first workspace exists. Linking asks for no
name and makes or joins no workspace, so you never end up as a second
person in your own workspaces: you type the short code your other device
shows (`K7Q-4MX`, or paste its approval address), both screens show the
same code, and your other device confirms with your passkey (see
[From a second desktop](linked-devices.md#desktop)). The workspace and your
profile then come from your other device. The first run ends there, unless
your account has no passkey yet: then one screen says to add it on your
first device. **Back** returns to the first screen.

Which way this device went is kept in `settings.json`
(`"first_run_path"`): `first` when the first workspace is made, `link` when
linking starts. The invite guard below reads it.

## The invite guard

When you paste an invite or a short code under **＋ → Join**, and it looks
like you already use Ligus on another device, one line says **Looks like you
already use Ligus. Link this device instead.** It's a hint only: **Join
workspace** still works, and invites stay for other people. It shows when
this device's first run started linking it, when this device
is already linked to an account, or when the invite is for a workspace your
own account made that isn't on this device. An invite for a workspace this
device already has shows nothing.

The first run persists your settings and identity into the app data dir
(`ai.ligus.desktop/`): public account and device records as JSON, and
`settings.json`. Private keys, and any API key you paste, go to the OS
secret store; `settings.json` only records that one is set (see
[Key storage](../concepts/identity.md#key-storage)).

## What's left after the first run

**Set up after Start** on the Phone row finishes the first run and opens
[Set up Ligus](set-up-ligus.md), one line each for your passkey, your other
devices, a phone, a box, agents and Clean up. It's always in **Settings > Set
up Ligus**, on the empty Home and in **⌘K**.

## Re-running onboarding

The first run returns whenever the data dir is new. The supported way to
start over is **Settings → Danger zone → Reset local data…**,
which wipes this device's chats, identity, keys, settings, and
workspaces and relaunches Ligus fresh into the first run. Quitting Ligus and
deleting `ai.ligus.desktop/` has the same effect.

## Headless / pre-seeded config

You can pre-populate runtimes and transport by shipping a
`ligus.config.toml` in your workspace root; the Settings UI is a GUI
over the same fields. Note this does **not** skip the first run on its
own — onboarding still runs until it has been finished on this data dir.
Minimum viable config:

```toml
[app]
name = "Ligus"
local_mode = true
sync_mode = "local"
default_runtime = "anthropic"
default_model = "claude-sonnet-4-5"

[transport]
kind = "local"

[sync]
enabled = false
server = ""
device_name = "my-mac"
end_to_end_encryption = true

[retrieval]
mode = "manual"
top_k = 8
chunk_size = 1200
keyword_weight = 0.35
semantic_weight = 0.65
recency_bias = false

[[runtimes]]
id = "anthropic"
name = "Anthropic"
provider = "anthropic"
kind = "remote"
endpoint = ""      # Anthropic's own; a proxy takes its full Messages URL
preferred_model = "claude-sonnet-4-5"
supports_tools = true

[chat_defaults]
permission_preset = "default"
retrieval_mode = "manual"
show_context_panel = true
show_activity_panel = true
```

See the [Configuration reference](../../operate/reference/config-toml.md) for
the full schema.
