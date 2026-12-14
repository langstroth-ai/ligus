# Using Ligus without a passkey {#local-mode}

You don't need a passkey to use Ligus. If you're the only person in a
workspace and you use it on one computer, you can skip security and get
on with it. Ligus calls this **security off (local only)**.

## How you get there

- **Desktop:** on the first run, the Security row has **Skip — use Ligus
  locally without a passkey**. The row then says **Off (local only)**.
  Nothing else on the first screen changes: **Start** still needs only
  your name.
- **CLI:** a workspace you found with `ligus new` starts this way. `ligus
  status` shows `security      : off (local only)`.
- **`lt`:** creating a workspace, the **Security** row's `←`/`→` chooses
  **Skip — use Ligus locally without a passkey**; `lt` asks once more, and
  only `y` goes on. A pipe on stdin or an agent's turn can't take the skip.

There's no switch to find later. A workspace is in local mode while it's
still one person on one computer with no passkey or recovery key. The
moment that stops being true, it ends for good (see
[Turning security on](#turn-on)).

## What changes while security is off

Some changes in a workspace normally ask for your passkey, because they
decide what agents may do. For example: adding or removing an agent,
changing where it runs, adding a repository, workflows, sandbox grants,
attachment rules, clearing a chat's lockdown, Guarded mode, and approving
a proposal a person has to decide.

With security off, these ask for a confirmation instead of a passkey:

- **In the app:** a **Confirm** sheet shows what is about to change and a
  short code. Choose **Confirm**, or **Cancel** to leave it as it was.
- **In a terminal** (`ligus`, `lt`): type the 4-character code shown:

  ```text
  Security is off in this workspace (local only).
  Confirm: Add repository "app"
  Type A1B2 to confirm, or press Enter to cancel:
  ```

  Enter, or anything but the code, writes nothing.

Everything else works as usual: chats, agents, proposals, worktrees,
memory, and syncing or backing up to a relay. Your messages stay
end-to-end encrypted whether security is on or off.

### Agents and confirmations

The confirmation is meant for a person, clicking in the app or typing at
their own terminal:

- An agent's own writes never count as yours, with or without security.
- A `ligus` command started by an agent (Ligus sets `LIGUS_AGENT_TURN` in
  every agent's turn), a script, a pipe or CI has no one to ask. It stops
  with exit code 4 and the message *security is off in this workspace, so
  this needs your confirmation in the Ligus app or in your own terminal*.
  Nothing is written. `--yes`, `--json` and environment variables never
  confirm.

Those checks keep honest automation from confirming by accident. They
aren't a wall: with security off, what stands in for your passkey is this
computer's own Ligus key, so **any program that runs as you and can read
Ligus's data folder can confirm in your place** (it can open a terminal of
its own, or sign with that key directly). What keeps agents away from that
folder is the agent sandbox: agents can't confirm for you **while they run
sandboxed, or unsandboxed with the data-folder guard** (see
[Running your own agents without the sandbox](security.md#unsandboxed)).
An agent that runs with no sandbox and no guard at all (for example on a
Linux host without Landlock, with the sandbox switched off) can. If that
matters to you, turn security on: then only your passkey approves.

## What needs security on first

These let someone or something else into the workspace, so they wait until
security is on:

- **Inviting someone**
- **Adding a computer** (another computer of yours)
- **Adding a phone**
- **Admitting a box** (`ligus serve` or `ligus worker`)

The app shows **Turn on security first** with a **Set up** button that
turns it on and then carries on with what you were doing. The CLI stops
with exit code 4 and says *security is off in this workspace (local only):
turn it on first (a passkey and a recovery key)*.

A few other changes can only be confirmed with a passkey, even with
security off: removing a member, revoking a device, rotating your account
key, and the quantum-safe key delivery setting. With security off the app
says **This step needs security on** and offers **Turn on security**;
nothing is changed, and once security is on you do the step again. The
CLI stops with exit code 4 and the same *turn it on first* sentence.

Phones and boxes always need security on. A box (`ligus serve`, `ligus
worker`) never confirms anything by itself, and joins only a workspace
whose security is on.

## The trade-off, in plain words

A passkey asks for something only you have: your fingerprint, your face,
your device PIN or a security key. A confirmation in local mode asks only
that someone is at this computer, signed in as you.

- **What you give up:** anyone (or any program) that can use your
  computer as you can confirm these changes. With a passkey they'd also
  need you.
- **What stays the same:** your workspace key never leaves your devices;
  what syncs to a relay is end-to-end encrypted; and agents run in their
  sandbox where this computer has one, which also keeps them from
  confirming for you (see [Agents and confirmations](#agents-and-confirmations)).
- **When to turn it on:** before anyone else joins, before you add another
  device, or whenever you'd like your fingerprint or face to stand behind
  the changes that decide what agents may do.

Security off doesn't turn off the agent sandbox. That is a separate,
per-device switch (see [Running your own agents without the
sandbox](security.md#unsandboxed)). Where Touch ID doesn't confirm that
switch (off macOS), it normally takes a passkey; with security off, and
nobody else in any workspace on this computer, the same **Confirm** sheet
confirms it instead. That matters on **Windows**, and on Linux without
`bwrap` or Landlock: there is no agent sandbox there, so CLI agents
(Claude Code, Codex and the like) run only once the switch is on. A click
turns it off only until Ligus quits and only for workspaces with security
off: once you turn security on, or anyone else joins a workspace on this
computer, your agents are sandboxed again until you turn the switch off
with your passkey.

## Turning security on {#turn-on}

- **Desktop:** **Settings → Passkeys & keys**, the top row **Security: off
  (local only)**, **Turn on**. It makes a passkey, then your recovery key
  (24 words). An older workspace also moves to the current
  [workspace rules](../features/workspace-rules.md) in the same sheet.
  If no passkey is made, nothing changes and security stays off. Once it
  is made, security is on: the sheet's **Finish later** leaves it on
  without a recovery key, and until you save one, a lost passkey can't
  be replaced and the changes that need it stay locked.
- **CLI:** `ligus recovery-key create --out PATH` registers a recovery key
  (24 words, written to `PATH`) as your first credential. For an older
  workspace, then run `ligus workspace rules upgrade --recovery-words-file
  PATH`.
- **If a confirmation was cancelled** after the passkey was made (the
  second passkey prompt, which names the workspace rules with your passkey),
  invites are refused until it is done: **Settings → Passkeys & keys**,
  **Finish**, the **Upgrade** on the setup checklist's Workspace row, or
  `ligus workspace rules upgrade` does it.

Turning security on is one way: it can't be turned off again for that
workspace, even if you remove the passkey later. Changes you confirmed
while security was off stay as they are.

## Checking it

| Where | What it shows |
|---|---|
| App | **Settings → Passkeys & keys**: **Security: off (local only)** |
| `ligus status` | `security      : off (local only)`; with `--json`, `security.localMode` is `true` |
| `ligus doctor` | the check `security.local-mode` passes with `off (local only)` (never a warning) |
| `ligus help local-mode` | this page, in the terminal |

See also: [Security & trust](security.md#passkeys), [Onboarding](../features/onboarding.md),
[Invites](../features/invites.md).
