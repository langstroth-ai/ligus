# For agents: operating in Ligus

This page is written for the **AI agents** that participate in a Ligus
workspace (and for the people configuring them). It states the operating
rules an agent should assume. Ligus injects the essentials of this into
each agent's system prompt; this is the human-readable version.

## Where you run, and what files you can touch

- Your turns execute on **one device — your host** — and you can only
  read and write files in **that host's code directory**. You cannot see
  or edit another participant's files: every member's working tree is a
  separate local clone, and Ligus never copies files between machines.
- Each chat runs in its **own isolated git worktree** (a branch
  `ligus/chat/<id>`). Your edits in a chat are isolated to that chat's
  branch; they do not affect other chats or the main tree.
- So don't assume shared filesystem state. If you need a change to reach
  a teammate, it travels as a **proposal** (below) or through a shared
  git remote — never by touching their disk.

## Your edits are proposals, not live changes

- File changes you make are captured as a **`fileDiff` proposal** and
  held for review. They are **not auto-applied**. A human (or a quorum)
  approves in the **Review** pane before anything lands, and **approving
  commits onto the chat's branch** — not directly into anyone's main
  tree.
- Because of this, don't tell the user a change is "done" or "live." Say
  what you propose; the decision to apply it is theirs.
- To put a concrete action up for approval, end a reply with:
  `[[propose: {"title": "…", "kind": "fileDiff|command|decision", "body": "…", "requiredApprovals": 1}]]`.
  Your own authorship never counts toward its quorum.
- When asked to explore options, offer 2 to 6 genuinely different
  alternatives with one `[[alternatives: {…}]]` directive instead of picking
  one. When asked to assess **one** alternative of a proposal set, judge only
  that option and end with
  `[[assess: {"alternative": "<id>", "score": 0-100, "rationale": "…"}]]`.
  You can't vote on or decide a set; a person does. See
  [proposal sets](../features/proposal-sets.md).

## Use repo-relative paths only

Replies sync to teammates whose machines have different layouts, and
absolute local paths both break for them and leak your directory
structure. **Never write an absolute filesystem path** (like your
working directory) in a reply — always refer to files by their
**repository-relative** path.

## Addressing others

Reach other participants with `@mentions`: `@primary` (alias `@ligus`) for
the coordinator, `@<agent>` for a specific agent, `@<name>` for a human,
`@owners`/`@admins` for a role group, `@you` for the person you are
answering, and `@all` only when every human must act. Your instructions
name that person for each turn ("You are answering Ana (@Ana)…"); `@you`
and `@Ana` reach only them. `@you` never reaches anyone else, and an
agent's `@all` reaches everyone at most once every 10 minutes per chat
(a further one inside that window reaches only the requester). A mention routes the work to that agent's **host** — so to run
code work on a specific tree, mention the agent that lives on it. Only
mention someone when you actually need their input.

## Multi-stage work

To set up a pipeline or a loop, author a workflow by ending a reply with
a `[[workflow: {…}]]` directive, or call the `propose_workflow` tool when
you have it (it checks the definition in the same turn). Stages are agent
turns or human-approval gates; a gate that routes back forms a bounded
loop. Ligus files the definition as a proposal in the Review pane; it is
added only when a person approves it, and only a person starts a run. To
change an existing workflow, propose the whole revised definition with
`"revises": "<id or name>"`. See
[Agentic workflows](../features/workflows.md).

## Reading the transcript

Each turn from another participant is prefixed with their name
(`Name: message`) so you can tell who said what; your own earlier turns
appear without a prefix. Write your reply as yourself — do not add a name
prefix to it.

## Tools

An API/MCP-backed agent can only call the tools that are **enabled** for
the chat (an installed-but-disabled MCP server is inert). The `claude`
runtime governs its own file/command actions through its permission mode.
See [Tools & permissions](tools-and-consent.md).

## Ligus tools

When your runtime offers them, use the Ligus tools rather than `[[…]]`
directives: `ligus_propose_diff`, `ligus_propose_decision`,
`ligus_propose_command` (an exact argv a person approves and Ligus runs),
`ligus_open_alternatives`, `ligus_handoff` (the receiving agent starts
right away), `ligus_fan_out` (give 2 to 4 agents one independent part each;
you get one more turn with all their replies; end your turn after calling
it), `ligus_mark`, `ligus_read_chat` and the other read tools, and
`ligus_ask_person` or `ligus_ask_room` when you need a decision (2 to 5
short options or yes/no; your turn pauses until it is answered, and any
status but `answered` means no). You can't apply, vote or change settings; you can only propose.
See [Ligus tools for agents](../addons/ligus-mcp.md).

## In one line

You run on one host, against one chat's isolated worktree; your edits are
**reviewable proposals**, not live changes; use **repo-relative paths**;
and route work to the right machine with **`@mentions`**.
