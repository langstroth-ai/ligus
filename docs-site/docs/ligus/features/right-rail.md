# The inspector

The panel on the right of a chat is the inspector: four panes behind text
tabs along its top.

| Pane | What's in it |
|---|---|
| [Session](#session) | This chat: what is running now (the agent's turn, queued mentions, workflow runs), the [context budget](#context), and the [workspace memory](memory.md) |
| [Review](#review) | Decisions waiting on people: agents' questions, proposal sets, pending proposals, the queue (mentions waiting for a host, runs at a gate, unassigned work), settled proposals, and notes on files |
| [People & hosts](#people-and-hosts) | Who is in the workspace and their roles, then [Hosts](#hosts): this device, your other computers and each box, with what runs there |
| [Agents & tools](#agents-and-tools) | This chat's runtime, workspace agents, MCP tools, skills, vaults and this chat's [workflows](workflows.md) |

[Activity](#activity), this device's runtime log, isn't a pane: it opens
from the status bar.

<div class="grid" markdown>

![The Agents & tools pane: the runtime, three workspace agents and two MCP servers (demo data)](../images/desktop-tools-light.png#only-light){ width="340" loading=lazy }
![The Agents & tools pane: the runtime, three workspace agents and two MCP servers (demo data)](../images/desktop-tools-dark.png#only-dark){ width="340" loading=lazy }

![The Review pane: a proposal with its diff, a comment, one of two approvals and Approve or Reject (demo data)](../images/desktop-review-light.png#only-light){ width="340" loading=lazy }
![The Review pane: a proposal with its diff, a comment, one of two approvals and Approve or Reject (demo data)](../images/desktop-review-dark.png#only-dark){ width="340" loading=lazy }

</div>

Open it with the panel icon at the right of the chat header, or **⌘J**.
**⌘⌥1** to **⌘⌥4** open the panes in tab order, and ⌘K lists them too.
**Review** and **Agents & tools** also open from their buttons at the bottom
of the sidebar; while the sidebar is collapsed, a narrow icon strip at the
inspector's edge repeats the tabs. On the tabs, the arrow keys, Home and End
move between panes. The Review tab carries a count, the same one as the
sidebar's Review button: this chat's proposals waiting on your vote or
ready to apply, plus the questions its agents asked that you may answer.
Close the inspector with the panel icon again, **⌘J**, or Esc. Each
section's `?` says what it is for and links to its part of these docs.

A pane id from an older build (a saved choice, a link) opens the pane that
holds that part now: Context and Memory open Session, Workflows, Skills and
Vaults open Agents & tools.

## Session {#session}

What this chat is doing, at a glance.

- **Task**: the reply being written now (who is writing it, with which
  runtime, and when it started), the `@agent` mentions queued for this chat, and its workflow runs
  with their stages and gates. Past runs fold under a line of their own.
  "Nothing running in this chat" when that's so.
- <span id="context"></span>**Context**: the context budget as a meter (how much of the
  model's window the chat uses), with a breakdown of what fills it and a
  note when the history was compacted. Past 70% it suggests trimming skills
  and vaults in Agents & tools. Pinning a context item bumps it to the top
  of the conversation prompt. See [Voice, slash commands and context](voice-and-slash.md#the-context-pane).
- **Memory** (tagged *workspace*: it isn't only this chat's): the five
  most recent notes agents read and propose changes to, the rest behind a
  line, and **New note**. See [Workspace memory and task state](memory.md).

### The status line

Above the composer, one line says what the chat's turn is doing, with the
one next action: "@ligus is working · 0:42" with **Stop** (an agent on
another host is named with it, as in "@builder is working on home-server"),
"@ligus is waiting for your answer" with **Answer** (it scrolls to the
question in the transcript), or "Interrupted" with **Retry**. The timer
counts from when the turn started, and the line is there when you come back
to a chat whose turn is still running or waiting on you. Nothing shows
while the chat is idle. Banners across the top are kept for states that
block work (a chat's lockdown, Guarded mode), and only one shows at a time.

## Review {#review}

Open it when an agent has proposed a write. An agent raises a
proposal by ending a reply with a `[[propose: …]]` directive; it's saved
here for review, never auto-run. Lists pending proposals, lets you claim /
approve / disposition — approval counts at the voter's real role and an
author can't approve their own — then **Implement** once quorum is met.
See [agent-authored proposals](multi-agent.md#agent-authored-proposals).
A proposal's description renders as Markdown. Once you've voted, the
card says **You approved** (or **You rejected**) with a link to change
your vote. **Implement** shows only when it can run: a proposal rejected
at or above the approval floor, or replaced by a newer revision, says so
instead, even when it has its quorum of approvals.
Each card shows what the proposal is and where it came from, as badges:
its **kind** (file change, command, decision, workflow), its **author**
(a person, or an agent with "agent-signed" when its own key signed it, or
"host-signed (legacy)" when its host signed for it; an author who isn't a
member, such as the chat's primary runtime, always shows as an agent),
**Config impact** when it touches configuration, CI, hooks, protected dirs
or MCP config (paths match ignoring case, and a command that runs inline
interpreter code such as `sh -c` is always flagged),
**Human gate**, **Presence required**, and **No exact command** for a
command filed without an argv. **Implement…** first shows exactly what
will run: the argv of a command (run as-is in the chat's worktree,
sandboxed and offline, with no model involved), or the instruction text
an agent receives, and which agent (by default the one that produced the
proposal), on which runtime and driver, in which sandbox, with which
network. The preview and the run come from the same function.
**Apply on ‹host›** asks one host (a `ligus serve` box, a worker, or a
desktop) to apply an approved proposal instead; that host applies it
once, in the chat's worktree of its checkout, and the card shows the
request as *open*, *applied* (with the commit), *failed* (with the
host's reason) or *withdrawn*. While a request is open, nobody else
applies the proposal (Implement says so) and no second request is taken;
its requester or an Admin can **Withdraw** it. Approving applies
nothing on its own, with one exception: when your vote on the desktop is
the one that approves a workflow proposal, it adds the workflow to
**Workflows** in [Agents & tools](#agents-and-tools) then and there (it doesn't run it). See
[Apply on a host](../../operate/ops/serve-box.md#apply-on-a-host).
**Needs your answer** lists the questions agents asked in this chat
(decision cards, and ACP permission requests that need a person) while they
are open. Each one also shows in the transcript where it was asked, and the
chat's status line says the agent is waiting; the asking turn waits for your
answer. See
[Questions from agents](agent-questions.md).
**Proposal sets** (competing alternatives with scout scores, the quorum
dial, and pre-flight then apply) sit above the pending proposals; see
[Exploring options](proposal-sets.md).
Settled proposals (applied, rejected, or replaced by a newer revision)
fold into a quiet **N settled** line (open it for them and **Archive
settled**), and old ones leave the pane; see
[Archiving proposals](#archiving-proposals) below.
**Queue** gathers what is waiting to start: every unanswered `@agent`
mention with its host's live status (online / offline / owner-device),
workflow runs stopped at a gate (**Open** takes you to the run in
Session), and **Unassigned work** (failing tests and Please review notes to
hand to an agent). If an agent's host is offline, a **Run on worker**
button reassigns it to an online worker so the backlog drains without
waiting for that laptop to wake. See
[Headless agents](../../operate/concepts/headless-agents.md).
When work is piling up, the line at the top says how many changes wait and
offers **Ask reviewers**; see [Review: what waits for you](approvals.md).
At the bottom, **Notes on files** (folded) holds the
[workspace notes](working-notes.md). The pane's **⋯** menu has
**Archived proposals** and **Leave a note…**.

## People & hosts {#people-and-hosts}

<span id="people"></span>**People** first: you, by your name and role as your profile shows it
("Mike · Owner"), with your devices that host no agents (a phone, say)
nested under you, then each other person and role, with their devices
nested under them. Then invites, cross-network rendezvous status and
nearby-on-LAN peers. Rows carry no
"device" or "worker" tags; details are on hover and actions are in each
row's **⋯** menu (right-click or Shift+F10 also opens it). A member's role picker,
**Remove**, **Remove & revoke** and **Allow new passkey** are disabled
where the workspace would refuse them, with the reason on hover: an
Admin can't remove or demote another Admin, only the founder cuts an
Owner, nobody cuts the founder, a service member (a box) is never raised
above Contributor and holds no passkey. The pane asks the same rule
function every device's fold uses. In a team (other people are
members) on a relay that doesn't check membership, a **?** next to the
**People** title says so and what Ligus checks regardless; a person on
their own sees nothing about it. The one action that can work from this
device is in the pane's **⋯** menu: **Claim this workspace on the
relay…** only when this device's relay token names an account, **Add a
relay token…** on a self-hosted relay when it doesn't, and nothing on
the community relay or a relay with membership off. When the relay
refuses this device (the workspace is claimed there and your token names
no member), one line under People says so. See
[Claiming a workspace](../../operate/ops/server-side-membership.md#claiming-a-workspace).
On a membership-enforcing relay it also
manages the server-side roster + issues join codes, and — for an admin with a
relay issuer key (Settings → Team sync) — a **Remote agents** section that
enrolls a headless agent and generates the one copy-paste command to run on its
box. See [Headless agents](../../operate/concepts/headless-agents.md).

### Hosts {#hosts}

The machines agents run on, each once: **this device** first, then your
other computers that run agents (`lt` on a laptop, say), then each
`ligus serve` or worker box ("home-server · online · offers rdna"). Each
row has a status dot and, when agents run there, a short "runs @ligus" hint
(two names at most, then "+N"). A device's **⋯** menu opens **My devices…**
(rename or revoke) and copies its id. A box is also its own service member:
its role and member actions are in its **⋯** menu, where they were. Rows
carry no "device" or "worker" tags; details are on hover.

On a membership-enforcing relay, **Relay only** (folded) lists roster
entries the relay knows that aren't members here.

## Agents & tools {#agents-and-tools}

It lists this chat's runtime, then the workspace agents (add, edit,
remove) and **Tools** (MCP servers), both tagged *workspace*, then
[Skills](../addons/skills.md), [Vaults](../concepts/vaults.md) and this
chat's [Workflows](workflows.md) (run, pause, delete, ask an agent to
change one). **Add an agent** is the pane's main action; its **⋯** menu has
**Install an MCP server…**, **Install a skill…** and **Add a vault…**. Open
it when a run is in flight (it shows each
agent's planning → working → awaiting-review state) or when an MCP
server is misbehaving and you want to disable a tool. An agent's **⋯** menu
has **Change model…** and **Runs on…** (see
[Changing an agent's model or where it runs](workspace-rules.md#change)).
An agent whose runtime keeps a model server's address on the workspace
shows one quiet line under it, with **Move it to this computer** on the
computer that runs it (see
[Model server addresses](workspace-rules.md#model-server-addresses)).
To remove an agent, open
its **⋯** menu and pick **Remove from workspace…**; the confirmation says
what follows: the agent leaves every chat in the workspace for everyone,
mentions of it go unanswered, workflow stages that use it stop with an
error, and its avatar and access settings are deleted.

## Activity {#activity}

<a id="flow"></a>

**Activity** in the status bar (always there, even when the rest of the bar
is quiet), **⌘⌥5**, or ⌘K **Show activity** opens this device's runtime log
above the status bar: agents, sync and errors, and the live chat stream, for
when something happened and you want to see what and when. Esc or its `×`
closes it.

## Archiving proposals {#archiving-proposals}

Old proposals stop taking up room in Review. Nothing is deleted:
every proposal stays in the chat's log and can be brought back.

- **Archive** (a settled proposal's row menu) takes it out of the inbox for
  everyone in the workspace. **Archive settled** does it for the whole
  Settled shelf. A Contributor or above archives; the change syncs like a
  vote. A proposal that still waits on someone (open, or approved and not
  yet applied) can't be archived: reject it first, or hide it for yourself.
  An archive from someone below Contributor is ignored by the inbox.
- **Hide for me** (any proposal's row menu) takes it out of your inbox on
  this device only. Nobody else is affected, and it isn't synced to your
  other devices: Ligus has no per-person settings channel between your own
  devices, so each device keeps its own hidden list.
- **Auto-archive**: a settled proposal leaves the inbox on its own once it
  has been settled for the workspace's auto-archive days (7 by default;
  an Admin changes it, or turns it off, in **Settings → Review**). This is a
  rule every device applies to the time the proposal settled (the time
  recorded on the event that settled it, never a device's own clock), so no
  device writes anything when a proposal ages out and every device agrees.
  A settled proposal restored after it was auto-archived stays in the inbox.

Archived and hidden proposals drop out of the Inbox, the needs-you counts,
the dock badge and what agents read with `ligus_read` (an agent can ask for
them with `archived: true`). They are listed in **Archived proposals**:
the Review pane's **⋯** menu, or ⌘K **Archived proposals**. It covers every
chat of the workspace and has a search box (title, chat, description, files).
Click a row to open it in its chat; its row menu has **Restore** (back in the
inbox for everyone) or, for one you hid, **Show again** (back on this device).

In lt the same actions are in a proposal's row menu, with an archived filter.
On the phone, a settled proposal's menu has **Archive**, and archived ones
are listed apart; see [the phone app](phone-app.md).
