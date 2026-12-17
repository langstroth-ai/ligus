# Workspace rules

A workspace's **rules** decide what every device accepts on it. New
workspaces start on **rules 7**. A workspace made with an older Ligus stays on
the rules it has until its Owner upgrades it, from **Settings → Workspace
rules** on the desktop or with `ligus workspace rules upgrade`. An upgrade
goes straight to rules 7, from rules 3, 4, 5 or 6.

## What rules 7 changes {#rules-7}

- **A paired phone can share a file in a chat**, as its person
  ([Sharing from the phone](attachments.md#sharing-from-the-phone)). Every
  device judges it by the same file rules as a share from a desktop: the
  workspace's attachment policy, the person's role, the file's type and size,
  and the blocklist. Before rules 7 every device refuses a share signed by a
  phone.
- **Devices on Ligus before 0.11 go read-only** on the workspace, as below.

## What rules 6 changes {#rules-6}

Upgrading from rules 3, 4 or 5 also brings what rules 6 adds:

- **An Admin removes passkeys only of members ranked below them**, as with
  removing a member or changing a role. Nobody removes the founder's
  passkeys, only the founder removes another Owner's, and an Admin can't
  remove another Admin's.
- **Limits on what one event can pile up**: a chat holds at most 256 open
  questions (a new one needs a slot, or an answered one to replace), and a
  dearth mode protects at most 256 paths, each within the same size limits
  as a review rule's.
- **File names and memory titles refuse every invisible or
  direction-changing character**, the same list display names use.
- **Devices on Ligus before 0.10 go read-only** on the workspace, as below.

The checks are in the
[threat model](../../operate/security/threat-model.md#rules-6).

## What rules 5 changes {#rules-5}

Upgrading from rules 3 or 4 also brings what rules 5 adds:

- **A chat's Ligus answers only from the devices of the person who started
  the chat.** `@ligus` already runs there. Before rules 5, a teammate's
  device could still post a reply as Ligus in your chat, which marked your
  question answered so your own devices never answered it. Every device now
  refuses that reply, so your question stays open and your device answers
  it. Named agents and **Run here this time** are unchanged.
- **Devices on a Ligus that doesn't know the newest rules go read-only** on
  the workspace (before 0.11 for rules 7): they still read it, but can't
  change anything in it until they're updated. That includes `lt` and
  `ligus serve` builds.
- **There is no going back** to the older rules.

The full list of checks is in the
[threat model](../../operate/security/threat-model.md#rules-5).

## What rules 4 changes {#what-rules-4-changes}

Upgrading from rules 3 also brings everything rules 4 adds:

- **Each agent carries its own model choice.** Changing the model of your own
  agent within the same source (another model from the same gateway, say)
  needs no passkey. Moving it, or changing what answers, takes one.
- **An agent runs only on a host that offers what it runs.** Placing your own
  agent on your own computer or worker is yours to do, with a passkey; placing
  an agent anywhere else, and changing a shared agent (one with no owner), is
  an Admin's.
- **Model server addresses stay on the hosts that run them.** An agent whose
  runtime keeps a server address on the workspace keeps working, but that
  address can't be changed, and no new one can be added (see
  [Model server addresses](#model-server-addresses)).
- **New members need an account**, and a chat can't carry its own copy of an
  agent: every chat runs the workspace's agent (see
  [An old copy of an agent in a chat](#old-copy)).

Its checks are in the
[threat model](../../operate/security/threat-model.md#rules-4).

## Upgrading an existing workspace {#upgrade}

Only the workspace's **Owner** upgrades it. **Settings → Workspace rules**
shows **Upgrade workspace rules** with:

- **The readiness list**, one line each:
    - devices whose last report says they run Ligus before 0.10, by name and
      build: "lt on mike-mbp (Mike) is on 0.8.2: it goes read-only here until
      it's updated";
    - devices that haven't said which Ligus they run (older builds don't):
      any of them before 0.10 goes read-only too;
    - from rules 3 only: agents placed on a host that wouldn't count under
      rules 4 (removed, revoked, or a host record that isn't its own
      device's): choose where they run again; members with no account (they
      keep working); runtimes that keep a model server address on the
      workspace.

  The list informs: you can upgrade anyway. Update the old devices first if
  you want them to keep working here.
- **What changes**, behind a disclosure.
- One button, **Upgrade workspace rules**. It asks for your passkey once, then
  every device applies the newest rules from that point on. Events before it are never
  judged again.

Your account needs a passkey and a recovery key first (Settings → Passkeys &
keys).

**A workspace used with security off moves to rules 6 before anyone else
joins.** If a workspace on rules 3, 4 or 5 was used without a passkey (see
[Using Ligus without a passkey](../concepts/local-mode.md)), turning
security on also upgrades it, in the same sheet. Until it is on rules 6,
every device refuses an invite, a new member, another computer and a box
admission there: "this workspace was used without security: move it to the
current workspace rules before anyone else joins". Ligus before 0.10 is
read-only on rules 6, so no older device ever writes to a workspace whose
history depends on changes confirmed without a passkey.

On the command line:

```sh
ligus workspace rules                     # the version, and the readiness list
ligus workspace rules upgrade --dry-run   # the list, nothing written
ligus workspace rules upgrade             # asks your desktop or phone for the passkey
ligus workspace rules upgrade --no-wait   # exit 4; finish with ligus handoff wait, then run it again
```

A terminal has no passkey of its own: the switch goes to your desktop or phone
to confirm (see [Steps that need your passkey](../reference/cli.md#handoff)),
or `--recovery-words-file PATH` confirms it with your recovery key.

## Pinning agents to what they run {#pin}

On rules 4 and later, an agent made before the upgrade may still name a runtime (a
preset with a model inside it). **Settings → Workspace rules** lists them as
"Pin @coder to Claude Code / opus": **Pin** makes the agent carry that source
and model itself, so changing its model later needs no passkey. Each pin asks
for your passkey once (it changes what the agent names). You see your own
agents; an Admin also sees everyone else's. **Change model…** in an agent's
**⋯** menu pins it the same way.

## Changing an agent's model or where it runs {#change}

Each agent's **⋯** menu (Agents & tools pane) has **Change model…** and **Runs on…**,
the same form as **Add an agent** with only that one field:

- **Change model…** lists what the agent's source offers where it runs: a
  gateway's own list from its host (with `auto` when the gateway picks the
  model itself), a coding CLI's models, a model server's.
- **Runs on…** lists your own devices and the hosts that offer the agent's
  source, each with its state ("ready", "signed in", "offline"), and one line
  saying what it means: "Turns run on build-1. When it's offline, @coder
  waits." A host that doesn't offer the source can't be picked.

What it asks for depends on the rules:

| | Rules 4 and 5 | Rules 3 |
|---|---|---|
| Your agent, another model from the same source | no passkey | an Admin's, with a passkey |
| Your agent, to your own device or worker | one passkey | an Admin's, with a passkey |
| Your agent, to someone else's host or a box you don't own | an Admin's, one passkey | an Admin's, with a passkey |
| A shared agent | an Admin's | an Admin's, with a passkey |

On rules 3 the model belongs to the agent's runtime: the form reuses a runtime
that runs the new model, or defines one first (then it asks **Confirm 1 of
2**, **2 of 2**). In `lt` the agent's menu has the same two items, and on the
command line it is `ligus agents set <agent> --model M` or
`--runs-on here|HOST`.

## Model server addresses {#model-server-addresses}

A runtime made before rules 4 may keep a model server's address (an Ollama or
OpenAI-compatible URL) on the workspace, where every member can read it. The
agent that uses it shows one quiet line in the Agents & tools pane: "Its model server's
address is visible to every member." On rules 4, on the computer that runs the
agent, **Move it to this computer** puts the address in this computer's
`host.toml` (it never leaves it), offers that server by name, and points your
agents that use it at that name, each with a passkey. A box lists the server
in its own `host.toml` instead (see
[What a host offers](../reference/cli.md#what-a-host-offers)). The old runtime
stays until an Admin removes it in Settings → Models & runtimes.

## An old copy of an agent in a chat {#old-copy}

Ligus before 0.5 could write an agent's record into one chat, which then ran
that copy instead of the workspace's agent. On rules 4 every chat runs the
workspace's agent, and new copies are refused. An Admin opening a chat that
still has one sees "This chat has an old copy of @x." with **Use the
workspace's @x**, which only hides the notice on this device: nothing is
written, and the chat already uses the workspace's agent.

<a id="path-zones"></a>

## Review rules by path {#review-rules-by-path}

Some folders need a stricter review, some a lighter one. In **Settings →
Workspace rules → Review rules by path** an Admin adds a rule for a folder
(`crates/core/`), a file, or a glob (`**/*.md`):

- **Stricter review**: a change touching any of these paths needs this
  rule's bar, two approvals from an Admin or above by default. A stricter
  rule only ever raises a bar.
- **Lighter review** (docs, tests, generated files): a change whose every
  file is on a lighter path may need fewer approvals, never fewer than one.

The strictest rule always wins. Review rules by path,
[proposal sets](proposal-sets.md) and the [workspace guards](guards.md) feed
one review bar: a set's dial can raise an alternative's bar but never lowers
what a path rule set, and a lighter rule can't lower the bar of a change to
a path the guards protect or in a locked-down chat. Stricter rules
are checked by every device; the lighter bar applies on every host that
files the change. These rules work on any rules version.

