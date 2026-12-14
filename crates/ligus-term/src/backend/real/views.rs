//! From the crates' projections to `lt`'s view models.
//!
//! Nothing here decides authorization: refusals come from
//! `ligus_core::authz::member_action_refusal` and the lockdown rule from
//! `ligus_runtime::lockdown_view`.

use ligus_core::authz::{MemberAction, RosterState, member_action_refusal};
use ligus_core::proposal_archive::{self, Archived};
use ligus_core::workflow::{self as wf, NodeRunStatus, WorkflowNodeKind, WorkflowRunStatus};
use ligus_core::workspace_repo::ApplyOutcome;
use ligus_core::{ActionProposal, ActorKind, ChatMessage, ChatSession, MessageRole, ModelProviderKind, Timestamp, WorkspaceRole};
use std::collections::BTreeSet;
use uuid::Uuid;

use crate::backend::model::*;

pub fn ms(t: &Timestamp) -> Millis {
    (t.inner().unix_timestamp_nanos() / 1_000_000) as Millis
}

pub fn role(r: WorkspaceRole) -> Role {
    match r {
        WorkspaceRole::Owner => Role::Owner,
        WorkspaceRole::Admin => Role::Admin,
        WorkspaceRole::Contributor => Role::Contributor,
        _ => Role::Viewer,
    }
}

pub fn workspace_role(r: Role) -> WorkspaceRole {
    match r {
        Role::Owner => WorkspaceRole::Owner,
        Role::Admin => WorkspaceRole::Admin,
        Role::Contributor => WorkspaceRole::Contributor,
        Role::Viewer => WorkspaceRole::Viewer,
    }
}

pub fn allowed(refusal: Option<String>) -> Allowed {
    match refusal {
        None => Allowed::Yes,
        Some(r) => Allowed::No(r),
    }
}

/// A message, with its author as the transcript shows it.
/// The workers message `anchor` started, when it split the work
/// (`ligus_core::flow::fan_out`): each with its task, where it stands, and its
/// reply once it has one.
fn workers(s: &ChatSession, anchor: uuid::Uuid) -> Vec<crate::backend::model::Worker> {
    use crate::backend::model::{Worker, WorkerStatus};
    use ligus_core::flow::fan_out;
    let Some(g) = fan_out::groups(s).into_iter().find(|g| g.anchor == anchor) else { return Vec::new() };
    g.workers
        .iter()
        .map(|w| {
            let failed = w.reply.and_then(|r| r.outcome.as_ref()).is_some_and(|o| o.status == ligus_core::outcome::ReplyStatus::Failed);
            Worker {
                handle: w.card.to_name.clone(),
                task: w.card.fan_out.as_ref().map(|f| f.task.clone()).unwrap_or_else(|| w.card.task.clone()),
                status: match (w.reply, failed) {
                    (None, _) => WorkerStatus::Working,
                    (Some(_), true) => WorkerStatus::Failed,
                    (Some(_), false) => WorkerStatus::Done,
                },
                reply: w.reply.map(|r| MessageId::new(r.id.to_string())),
            }
        })
        .collect()
}

pub fn message(s: &ChatSession, m: &ChatMessage) -> Message {
    let author = match m.role {
        MessageRole::System => Author::System,
        MessageRole::User => {
            let id = m.actor_identity.as_ref().map(|a| a.id.clone()).unwrap_or_default();
            let name = s.members.iter().find(|x| x.id == id).map(|x| x.actor.display_name.clone()).unwrap_or_else(|| m.author.clone());
            Author::Member { id: MemberId::new(id), name }
        }
        _ => {
            let agent = m.responder_id.and_then(|r| s.workspace_agents.iter().find(|a| a.id == r));
            Author::Agent {
                id: AgentId::new(m.responder_id.map(|r| r.to_string()).unwrap_or_default()),
                handle: agent.map(|a| a.name.clone()).unwrap_or_else(|| m.author.clone()),
                runtime: m.runtime_id.clone().unwrap_or_default(),
            }
        }
    };
    Message {
        id: MessageId::new(m.id.to_string()),
        chat: ChatId::new(s.id.to_string()),
        author,
        text: m.body.clone(),
        // When it was posted: a reply when it finished, never before the
        // message it answers.
        at: ms(&s.display_at(m)),
        streaming: m.is_streaming,
        note: outcome_note(s, m),
        thread_of: ligus_core::flow::fan_out::thread_anchor(s, m).map(|a| MessageId::new(a.to_string())),
        workers: workers(s, m.id),
        tools: m
            .tool_calls
            .iter()
            .map(|c| ToolCall { name: c.name.clone(), preview: preview(&c.input_json), ok: true, ..ToolCall::default() })
            .collect(),
    }
}

/// How a finished reply ended, when it didn't post normally: "Canceled" or
/// "Failed", with the model and host that ran it. A posted reply has none.
pub fn outcome_note(s: &ChatSession, m: &ChatMessage) -> Option<TurnNote> {
    use ligus_core::outcome::ReplyStatus;
    if m.is_streaming {
        return None;
    }
    let o = m.outcome.as_ref()?;
    let (kind, label) = match o.status {
        ReplyStatus::Failed => (NoteKind::Failed, "Failed"),
        ReplyStatus::Canceled => (NoteKind::Canceled, "Canceled"),
        _ => return None,
    };
    let host = (!o.host.is_empty()).then(|| {
        s.workspace_hosts
            .iter()
            .find(|h| h.id == o.host)
            .map(|h| ligus_runtime::human_presence::clean_display_name(&h.label))
            .filter(|l| !l.trim().is_empty())
            .unwrap_or_else(|| format!("host {}", o.host.get(..8).unwrap_or(&o.host)))
    });
    let where_: Vec<String> = [Some(o.model.clone()).filter(|m| !m.is_empty()), host].into_iter().flatten().collect();
    let text = if where_.is_empty() { label.to_string() } else { format!("{label} · {}", where_.join(" on ")) };
    Some(TurnNote { kind, text, run_here: false })
}

fn preview(json: &str) -> String {
    let one: String = json.chars().filter(|c| *c != '\n').take(80).collect();
    one
}

/// The transcript: chat rows only (proposal and tool records are their own
/// views).
///
/// Each message where it was posted: a reply where it finished, after
/// anything posted while it was written, and a reply still streaming last.
pub fn transcript(s: &ChatSession) -> Vec<Message> {
    s.transcript().into_iter().filter(|m| !m.superseded).map(|m| message(s, m)).collect()
}

/// One page of [`transcript`]: the latest `limit` rows before `before` (a
/// message id), or before the end. Only the page's rows are built. A
/// cursor that has since been fenced as a duplicate still pages from where
/// it was, and a fenced row doesn't count toward the page.
pub fn transcript_page(s: &ChatSession, before: Option<Uuid>, limit: usize) -> Result<TranscriptPage, String> {
    let all = s.transcript();
    let end = match before {
        Some(id) => all.iter().position(|m| m.id == id).ok_or_else(|| "that message isn't in this chat".to_string())?,
        None => all.len(),
    };
    let rows: Vec<&ChatMessage> = all[..end].iter().copied().filter(|m| !m.superseded).collect();
    let start = rows.len().saturating_sub(limit.max(1));
    let older = (start > 0).then(|| MessageId::new(rows[start].id.to_string()));
    Ok(TranscriptPage { messages: rows[start..].iter().map(|m| message(s, m)).collect(), older })
}

/// A proposal for `me`. `can_vote` is the backend's: an open proposal you
/// haven't voted on, at or above its role floor.
/// `hidden` is this device's "Hide for me" set for the workspace.
pub fn proposal(s: &ChatSession, p: &ActionProposal, me: &str, hosts: &[(String, String)], hidden: &BTreeSet<Uuid>) -> Proposal {
    let host_label = |id: &Uuid| {
        let id = id.to_string();
        hosts.iter().find(|(h, _)| *h == id).map(|(_, l)| l.clone()).unwrap_or(id)
    };
    let request = s.apply_requests.values().filter(|r| r.proposal_id == p.id).max_by_key(|r| r.id);
    let apply = match request {
        None => ApplyState::NotRequested,
        Some(r) => match s.apply_outcomes.get(&r.id) {
            None => ApplyState::Waiting { host: host_label(&r.host_device_id) },
            Some(ApplyOutcome::Applied { commit }) => {
                ApplyState::Applied { host: host_label(&r.host_device_id), commit: commit.clone().unwrap_or_default() }
            }
            Some(ApplyOutcome::Failed { reason }) => ApplyState::Failed { host: host_label(&r.host_device_id), reason: reason.clone() },
            Some(ApplyOutcome::Withdrawn) => ApplyState::Withdrawn,
        },
    };
    let my_role = s.role_of(me);
    let voted = p.approvals.iter().any(|a| a.actor_id == me);
    let can_vote = if p.status != ligus_core::ProposalStatus::Open {
        Allowed::No("this proposal is closed".into())
    } else if voted {
        Allowed::No("you already voted".into())
    } else if !s.members.iter().any(|m| m.id == me) {
        Allowed::No("you aren't a member of this workspace".into())
    } else if my_role.rank() < p.approval_role_floor.rank() {
        Allowed::No(format!("votes here need {} or above", role(p.approval_role_floor).label()))
    } else {
        Allowed::Yes
    };
    let name_of = |id: &str| s.members.iter().find(|m| m.id == id).map(|m| m.actor.display_name.clone());
    let gate = s.workflow_runs.iter().any(|r| r.nodes.iter().any(|n| n.proposal_id == Some(p.id)));
    // A gate whose run settled or reset is closed by the run (lt's
    // driver marks it dismissed while still open): out of the inbox, and
    // nothing to restore.
    let closed_gate = gate && p.dismissed && p.status == ligus_core::ProposalStatus::Open;
    let waiting = proposal_archive::waits_on_someone(p, s) && !closed_gate;
    let shelf = match ligus_runtime::chat_service::shelf(p, s, hidden, Timestamp::now()) {
        _ if closed_gate && !hidden.contains(&p.id) => Shelf::Archived,
        ligus_runtime::chat_service::Shelf::Inbox => Shelf::Inbox,
        ligus_runtime::chat_service::Shelf::Archived(Archived::ByPerson) => Shelf::Archived,
        ligus_runtime::chat_service::Shelf::Archived(Archived::Auto) => Shelf::AutoArchived,
        ligus_runtime::chat_service::Shelf::Hidden => Shelf::Hidden,
    };
    // Archiving is a Contributor's (the fold ignores anyone else's).
    let can_archive = if closed_gate {
        Allowed::No("its run no longer waits on it".into())
    } else if !s.members.iter().any(|m| m.id == me) {
        Allowed::No("you aren't a member of this workspace".into())
    } else if my_role.rank() < WorkspaceRole::Contributor.rank() {
        Allowed::No("only a Contributor or above".into())
    } else {
        Allowed::Yes
    };
    let kind = if p.workflow.is_some() {
        ProposalKind::Workflow
    } else if gate {
        ProposalKind::Gate
    } else if p.kind == ligus_core::ProposalKind::Decision {
        ProposalKind::Decision
    } else {
        ProposalKind::Change
    };
    let author = if gate { Some("workflow".to_string()) } else { None };
    let author = author
        .or_else(|| s.workspace_agents.iter().find(|a| Some(a.id) == p.producing_agent_id).map(|a| format!("@{}", a.name)))
        .or_else(|| name_of(&p.author_actor_id))
        .unwrap_or_else(|| p.author_actor_id.clone());
    Proposal {
        id: ProposalId::new(p.id.to_string()),
        chat: Some(ChatId::new(s.id.to_string())),
        kind,
        title: p.title.clone(),
        author,
        status: match p.status {
            ligus_core::ProposalStatus::Open => ProposalStatus::Open,
            ligus_core::ProposalStatus::Approved => ProposalStatus::Approved,
            ligus_core::ProposalStatus::Rejected => ProposalStatus::Rejected,
            ligus_core::ProposalStatus::Applied => ProposalStatus::Applied,
        },
        files_changed: p.changed_files.len(),
        approvals: p.approvals.iter().filter(|a| a.approved).count(),
        quorum: p.required_approvals as usize,
        votes: p
            .approvals
            .iter()
            .map(|a| Vote { member: name_of(&a.actor_id).unwrap_or_else(|| a.actor_id.clone()), role: role(a.role), approve: a.approved })
            .collect(),
        created_at: ms(&p.created_at),
        needs_presence: p.workflow.is_some(),
        apply,
        can_vote,
        shelf,
        waiting,
        can_archive,
    }
}

/// A unified diff, split into files and hunks.
pub fn parse_diff(text: &str) -> Diff {
    let mut files: Vec<FileDiff> = Vec::new();
    for line in text.lines() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            let path = rest.split(" b/").nth(1).unwrap_or(rest).to_string();
            files.push(FileDiff { path, added: 0, removed: 0, hunks: Vec::new() });
            continue;
        }
        if let Some(p) = line.strip_prefix("+++ ") {
            let p = p.trim();
            if let Some(f) = files.last_mut() {
                if p != "/dev/null" {
                    f.path = p.strip_prefix("b/").unwrap_or(p).to_string();
                }
            } else {
                files.push(FileDiff { path: p.strip_prefix("b/").unwrap_or(p).into(), added: 0, removed: 0, hunks: Vec::new() });
            }
            continue;
        }
        if line.starts_with("--- ") || line.starts_with("index ") || line.starts_with("new file") || line.starts_with("deleted file") {
            continue;
        }
        let Some(f) = files.last_mut() else { continue };
        if line.starts_with("@@") {
            f.hunks.push(Hunk { header: line.to_string(), lines: Vec::new() });
            continue;
        }
        let Some(h) = f.hunks.last_mut() else { continue };
        if let Some(a) = line.strip_prefix('+') {
            f.added += 1;
            h.lines.push(DiffLine::Added(a.to_string()));
        } else if let Some(r) = line.strip_prefix('-') {
            f.removed += 1;
            h.lines.push(DiffLine::Removed(r.to_string()));
        } else if let Some(c) = line.strip_prefix(' ') {
            h.lines.push(DiffLine::Context(c.to_string()));
        } else if line.is_empty() {
            h.lines.push(DiffLine::Context(String::new()));
        }
    }
    Diff { files }
}

/// The workspace's members for `me`, with what `me` may do to each.
pub fn members(config: &ChatSession, roster: &RosterState, me: &str) -> Vec<Member> {
    config
        .members
        .iter()
        .map(|m| {
            let you = m.id == me;
            let can_remove = if you {
                Allowed::Yes
            } else {
                allowed(member_action_refusal(roster, config, me, &MemberAction::Remove { member_id: m.id.clone() }))
            };
            let can_set_role = Role::ALL
                .iter()
                .map(|&r| {
                    let wr = workspace_role(r);
                    let a = if wr == m.role {
                        Allowed::No("already that role".into())
                    } else {
                        allowed(member_action_refusal(roster, config, me, &MemberAction::SetRole { member_id: m.id.clone(), role: wr }))
                    };
                    (r, a)
                })
                .collect();
            Member {
                id: MemberId::new(m.id.clone()),
                name: m.actor.display_name.clone(),
                role: role(m.role),
                founder: !roster.founder.is_empty() && roster.founder == m.id,
                service: m.actor.kind == ActorKind::Service,
                you,
                can_remove,
                can_set_role,
            }
        })
        .collect()
}

pub fn runtime_kind(p: ModelProviderKind) -> RuntimeKind {
    match p {
        ModelProviderKind::ClaudeCode => RuntimeKind::ClaudeCode,
        ModelProviderKind::Codex => RuntimeKind::Codex,
        ModelProviderKind::Antigravity => RuntimeKind::Antigravity,
        ModelProviderKind::Copilot => RuntimeKind::Copilot,
        ModelProviderKind::Pi => RuntimeKind::Pi,
        ModelProviderKind::Aider => RuntimeKind::Aider,
        ModelProviderKind::Ollama => RuntimeKind::Ollama,
        ModelProviderKind::Anthropic => RuntimeKind::Anthropic,
        ModelProviderKind::OpenAI | ModelProviderKind::Azure => RuntimeKind::OpenAi,
        ModelProviderKind::OpenRouter => RuntimeKind::OpenRouter,
        _ => RuntimeKind::Custom,
    }
}

// ── Workflows ───────────────────────────────────────────────────────────

fn stage_what(s: &ChatSession, kind: &WorkflowNodeKind) -> String {
    match kind {
        WorkflowNodeKind::Agent { agent_id: Some(id), .. } => {
            s.workspace_agents.iter().find(|a| a.id == *id).map(|a| format!("@{}", a.name)).unwrap_or_else(|| "@(removed agent)".into())
        }
        WorkflowNodeKind::Agent { agent_id: None, .. } => "@primary".into(),
        WorkflowNodeKind::Gate { required_approvals, .. } => {
            let n = (*required_approvals).max(1);
            format!("gate ({n} approval{})", if n == 1 { "" } else { "s" })
        }
    }
}

/// A chat's workflow definition. `can_start` is the backend's: Contributor
/// and above, an enabled, valid definition.
pub fn workflow(s: &ChatSession, d: &wf::WorkflowDefinition, me: &str) -> Workflow {
    let can_start = if d.disabled {
        Allowed::No("this workflow is turned off".into())
    } else if s.role_of(me).rank() < WorkspaceRole::Contributor.rank() {
        Allowed::No("a Viewer can't start a workflow".into())
    } else if let Err(e) = wf::validate(d) {
        Allowed::No(e)
    } else {
        Allowed::Yes
    };
    Workflow {
        id: WorkflowId::new(d.id.to_string()),
        chat: ChatId::new(s.id.to_string()),
        chat_title: s.title.clone(),
        name: d.name.clone(),
        description: d.description.clone(),
        input_label: d.input_label.clone().filter(|l| !l.is_empty()),
        stages: d
            .nodes
            .iter()
            .map(|n| StageDef { id: n.id.clone(), name: n.name.clone(), what: stage_what(s, &n.kind), depends_on: n.depends_on.clone() })
            .collect(),
        enabled: !d.disabled,
        can_start,
    }
}

pub fn run_status(st: WorkflowRunStatus) -> RunStatus {
    match st {
        WorkflowRunStatus::Running => RunStatus::Running,
        WorkflowRunStatus::AwaitingGate => RunStatus::AwaitingGate,
        WorkflowRunStatus::Completed => RunStatus::Completed,
        WorkflowRunStatus::Failed => RunStatus::Failed,
        WorkflowRunStatus::Halted => RunStatus::Halted,
        WorkflowRunStatus::Canceled => RunStatus::Canceled,
    }
}

fn stage_status(st: NodeRunStatus) -> StageStatus {
    match st {
        NodeRunStatus::Pending => StageStatus::Pending,
        NodeRunStatus::Running => StageStatus::Running,
        NodeRunStatus::AwaitingApproval => StageStatus::AwaitingApproval,
        NodeRunStatus::Succeeded => StageStatus::Succeeded,
        NodeRunStatus::Failed => StageStatus::Failed,
        NodeRunStatus::Rejected => StageStatus::Rejected,
        NodeRunStatus::Skipped => StageStatus::Skipped,
    }
}

/// A run as it stands; `driver` is the label of the device holding its lease.
pub fn run(s: &ChatSession, r: &wf::WorkflowRun, driver: Option<String>) -> Run {
    let name_of = |id: &str| s.members.iter().find(|m| m.id == id).map(|m| m.actor.display_name.clone());
    Run {
        id: RunId::new(r.id.to_string()),
        workflow: WorkflowId::new(r.definition_id.to_string()),
        chat: ChatId::new(s.id.to_string()),
        name: r.definition.name.clone(),
        input: r.input.clone(),
        status: run_status(r.status),
        stages: r
            .nodes
            .iter()
            .map(|n| {
                let def = r.definition.nodes.iter().find(|d| d.id == n.node_id);
                StageRun {
                    id: n.node_id.clone(),
                    name: def.map(|d| d.name.clone()).unwrap_or_else(|| n.node_id.clone()),
                    what: def.map(|d| stage_what(s, &d.kind)).unwrap_or_default(),
                    status: stage_status(n.status),
                    gate: n.proposal_id.map(|p| ProposalId::new(p.to_string())),
                    excerpt: n.output_excerpt.clone(),
                    error: n.error.clone(),
                    attempts: n.attempts,
                }
            })
            .collect(),
        started_by: name_of(&r.initiator_actor_id).unwrap_or_else(|| r.initiator_actor_id.clone()),
        started_at: ms(&r.started_at),
        updated_at: ms(&r.updated_at),
        driver,
    }
}

// ── Memory, task state, hand-offs ───────────────────────────────────────

pub fn memory(m: &ligus_core::memory::MemoryState) -> Memory {
    let mut entries: Vec<MemoryEntry> = m
        .live()
        .map(|e| MemoryEntry {
            id: MemoryId::new(e.id.to_string()),
            title: e.current.title.clone(),
            body: e.current.body.clone(),
            tags: e.current.tags.clone(),
            author: e.current.author.name.clone(),
            at: e.current.at_ms,
            revisions: e.revision_count,
        })
        .collect();
    entries.sort_by_key(|x| std::cmp::Reverse(x.at));
    Memory { entries, open_proposals: m.open_proposals().count() }
}

/// An agent key (`agent:<uuid>` or the primary) as a handle.
pub fn agent_name(s: &ChatSession, key: &str) -> String {
    match ligus_core::flow::agent_from_key(key) {
        Some(id) => s.workspace_agents.iter().find(|a| a.id == id).map(|a| a.name.clone()).unwrap_or_else(|| key.to_string()),
        None => "primary".into(),
    }
}

pub fn task_state(s: &ChatSession, now_ms: i64) -> Vec<TaskState> {
    s.flow
        .tasks
        .iter()
        .filter(|t| !t.stale(now_ms))
        .map(|t| TaskState {
            chat: ChatId::new(s.id.to_string()),
            agent: agent_name(s, &t.update.agent_key),
            status: t.update.status.as_str().to_string(),
            summary: t.update.summary.clone(),
            progress: t.update.progress,
            open_questions: t.update.open_questions.clone(),
            at: t.at_ms,
            active: t.active(now_ms),
        })
        .collect()
}

pub fn handoffs(s: &ChatSession) -> Vec<Handoff> {
    s.flow
        .handoffs
        .iter()
        .map(|h| Handoff {
            chat: ChatId::new(s.id.to_string()),
            from: if h.from_name.is_empty() { h.from.clone() } else { h.from_name.clone() },
            to: if h.to_name.is_empty() { h.to.clone() } else { h.to_name.clone() },
            task: h.task.clone(),
            class: h.task_class.clone(),
            files: h.files.len(),
            tests_passed: h.quality.tests_passed,
            notes: h.parcel.as_ref().is_some_and(|p| !p.is_empty()),
            at: h.at_ms,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_a_unified_diff() {
        let d = parse_diff(
            "diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+hello\n+world\ndiff --git a/a.rs b/a.rs\n--- a/a.rs\n+++ b/a.rs\n@@ -1,2 +1,2 @@\n ctx\n-old\n+new\n",
        );
        assert_eq!(d.files.len(), 2);
        assert_eq!((d.files[0].path.as_str(), d.files[0].added, d.files[0].removed), ("new.txt", 2, 0));
        assert_eq!((d.files[1].path.as_str(), d.files[1].added, d.files[1].removed), ("a.rs", 1, 1));
        assert_eq!(
            d.files[1].hunks[0].lines,
            vec![DiffLine::Context("ctx".into()), DiffLine::Removed("old".into()), DiffLine::Added("new".into())]
        );
    }

    /// A superseded answer (the dispatcher kept another) is hidden from the
    /// transcript, as the desktop hides it.
    #[test]
    fn the_transcript_hides_superseded_answers() {
        use ligus_core::{ActorIdentity, ActorKind, ChatMessage, MessageRole, SigningKeypair};
        use ligus_runtime::{ChatService, EventStore};
        let author = ActorIdentity::new("ana".to_string(), "Ana".to_string(), ActorKind::Human);
        let kp = SigningKeypair::generate().unwrap();
        let account = SigningKeypair::generate().unwrap();
        let mut svc = ChatService::new(EventStore::open_in_memory().unwrap(), kp, account, author);
        let ws = Uuid::new_v4();
        svc.ensure_workspace_config(ws).unwrap();
        let chat = svc.create_chat("c", ws, "").unwrap();
        let mut s = svc.load_in(ws, chat.id).unwrap().unwrap();
        let mut second = ChatMessage::new(MessageRole::Agent, "coder", "a second answer");
        second.superseded = true;
        s.messages.push(ChatMessage::new(MessageRole::Agent, "coder", "the answer"));
        s.messages.push(second);
        let shown: Vec<String> = transcript(&s).into_iter().map(|m| m.text).collect();
        assert!(shown.contains(&"the answer".to_string()), "{shown:?}");
        assert!(!shown.contains(&"a second answer".to_string()), "{shown:?}");
    }

    /// Pages walk back to the first message and join up into the whole
    /// transcript; a fenced row doesn't count toward a page, and a cursor
    /// fenced since still pages from where it was.
    #[test]
    fn transcript_pages_walk_back_to_the_first_message() {
        use ligus_core::{ChatMessage, MessageRole};
        let mut s = ChatSession::new("c", Uuid::nil(), "rt");
        s.messages = (0..25)
            .map(|i| {
                let mut m = ChatMessage::new(MessageRole::User, "Ana", format!("m{i}"));
                m.created_at = Timestamp::from_unix_seconds(1_800_000_000 + i as i64);
                m.posted_seq = Some(i as u64 + 1);
                m
            })
            .collect();
        s.messages[20].superseded = true;
        let text = |p: &TranscriptPage| p.messages.iter().map(|m| m.text.clone()).collect::<Vec<_>>();
        let latest = transcript_page(&s, None, 10).unwrap();
        assert_eq!(text(&latest).first().map(String::as_str), Some("m14"));
        assert_eq!(latest.older.as_ref(), Some(&latest.messages[0].id));
        let mut walked = latest.messages.clone();
        let mut cursor = latest.older.clone();
        while let Some(c) = cursor {
            let p = transcript_page(&s, Some(Uuid::parse_str(c.as_str()).unwrap()), 10).unwrap();
            walked.splice(0..0, p.messages);
            cursor = p.older;
        }
        assert_eq!(walked, transcript(&s));

        let cursor = Uuid::parse_str(latest.older.unwrap().as_str()).unwrap();
        s.messages[14].superseded = true;
        assert_eq!(text(&transcript_page(&s, Some(cursor), 3).unwrap()), vec!["m11", "m12", "m13"]);
        assert!(transcript_page(&s, Some(Uuid::new_v4()), 3).is_err());
    }

    #[test]
    fn roles_map_both_ways() {
        for r in Role::ALL {
            assert_eq!(role(workspace_role(r)), r);
        }
    }
}
