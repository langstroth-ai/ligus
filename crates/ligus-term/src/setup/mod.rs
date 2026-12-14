//! Guided setup flows in `lt`, on the shared engine
//! (`ligus_runtime::setup`, docs/design/setup-flows.md in the ligus repo).
//!
//! The engine owns the flows, their steps and fields, validation, the check
//! ids and fix lines, idempotency, rollback and the secret rules. `lt`
//! implements the engine's `SetupOps` in each backend (the real one over
//! the crates, the demo's in memory) and renders what the engine returns:
//!
//! * the full-screen app: the Set up list (`u`, the palette, empty states)
//!   and a step-by-step popup per flow ([`crate::ui::setup`]);
//! * `lt setup [FLOW] [--FIELD VALUE …] [--json] [--dry-run]`, the same
//!   flags as `ligus setup` ([`cli`]).
//!
//! This module holds what both share: lt's flow ids (the engine's seven
//! plus the `device` hook), the view models the backends return, the
//! conversions from the engine's types, and the secret and cancel types
//! the reducer carries. Every run is a person's ([`Driver::Person`]): the
//! engine refuses agent-driven runs, and lt never claims to be one.

pub mod cli;
pub mod complete;

use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use ligus_runtime::checks::{Check, Report};
use ligus_runtime::setup::{self as engine, Driver, FieldKind, FlowId, Inputs, RunOpts, SetupOps};
use zeroize::Zeroizing;

pub use ligus_runtime::checks::Status as CheckStatus;
pub use ligus_runtime::setup::{Progress, StepKind, exit};

/// The harnesses an lt device runs agents on (`local:…` runtimes). The
/// engine offers Aider, Pi and model gateways too; lt shows them disabled.
pub const LT_HARNESSES: &[&str] = &["claude-code", "codex", "copilot", "antigravity", "local"];

/// The coding CLIs the engine offers as sources (their ids).
const ENGINE_CLIS: &[&str] = &["claude-code", "codex", "copilot", "antigravity", "aider", "pi"];

/// Why a harness isn't offered here.
pub const NOT_IN_LT: &str = "not in lt yet";
/// A harness whose sign-in is being checked (`agy models`) right now.
pub const CHECKING_SIGN_IN: &str = "checking sign-in…";

/// A flow as lt lists it: one of the engine's, or linking this computer
/// to your devices.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum LtFlow {
    Engine(FlowId),
    /// `lt setup device`: link this computer as one of your devices. Listed
    /// when the backend links ([`crate::backend::Backend::links_devices`]);
    /// in the full-screen app it opens lt's Add to my devices screens, and
    /// `lt setup device` hands the steps to them (`computer_link::setup`
    /// in the crates lists them), not an engine form.
    Device,
}

/// The device flow's words, as the crates register it.
pub use ligus_runtime::computer_link::setup as device;

impl LtFlow {
    /// The engine's flows, in order.
    pub fn engine_flows() -> impl Iterator<Item = LtFlow> {
        FlowId::ALL.into_iter().map(LtFlow::Engine)
    }

    /// The id on the command line (`lt setup <id>`).
    pub fn id(self) -> &'static str {
        match self {
            LtFlow::Engine(f) => f.as_str(),
            LtFlow::Device => device::FLOW_ID,
        }
    }

    pub fn parse(s: &str) -> Option<LtFlow> {
        let s = s.trim();
        if s == device::FLOW_ID {
            return Some(LtFlow::Device);
        }
        FlowId::parse(s).map(LtFlow::Engine)
    }

    /// The palette and popup title ("Set up an agent").
    pub fn title(self) -> &'static str {
        match self {
            LtFlow::Engine(f) => f.def().title,
            LtFlow::Device => device::TITLE,
        }
    }

    pub fn summary(self) -> &'static str {
        match self {
            LtFlow::Engine(f) => f.def().summary,
            LtFlow::Device => device::SUMMARY,
        }
    }

    pub fn why(self) -> &'static str {
        match self {
            LtFlow::Engine(f) => f.def().why,
            LtFlow::Device => device::WHY,
        }
    }

    /// The docs page and section behind the flow's explanation
    /// ([`Self::why`]): "Learn more", opened with ctrl-o.
    pub fn help(self) -> &'static str {
        use crate::help_links as h;
        use ligus_runtime::setup::FlowId;
        match self {
            LtFlow::Engine(FlowId::Agent) => h::SETUP_AGENT,
            LtFlow::Engine(FlowId::Tool) => h::SETUP_TOOL,
            LtFlow::Engine(FlowId::Folder) => h::SETUP_FOLDER,
            LtFlow::Engine(FlowId::Box) => h::SETUP_BOX,
            LtFlow::Engine(FlowId::Phone) => h::SETUP_PHONE,
            LtFlow::Engine(FlowId::Invite) => h::SETUP_INVITE,
            LtFlow::Engine(FlowId::Relay) => h::SETUP_RELAY,
            LtFlow::Device => h::DEVICES_LINK,
        }
    }

    /// Words the palette also matches.
    pub fn keywords(self) -> &'static str {
        match self {
            LtFlow::Engine(f) => f.def().keywords,
            LtFlow::Device => "device computer link my devices",
        }
    }
}

// ── View models ─────────────────────────────────────────────────────────────

/// Text as lt may draw or print it: a check's detail can carry what a
/// network peer chose (an MCP server's tool names, a repository's or an
/// agent's name, a model id), so control characters (escape sequences:
/// CSI, OSC, C1) and bidi controls become U+FFFD.
pub fn shown(s: &str) -> String {
    s.chars()
        .map(|c| {
            if c.is_control()
                || matches!(c, '\u{061C}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}')
            {
                '\u{FFFD}'
            } else {
                c
            }
        })
        .collect()
}

/// One row of the Set up list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlowRow {
    pub flow: LtFlow,
    pub progress: Progress,
    /// One line ("2 agents", "no relay yet").
    pub detail: String,
}

/// One check, as the popup and `lt setup` show it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupCheck {
    pub id: String,
    pub status: CheckStatus,
    pub title: String,
    pub detail: String,
    pub fix: Option<String>,
    pub notes: Vec<String>,
}

impl SetupCheck {
    fn of(c: &Check) -> Self {
        SetupCheck {
            id: shown(&c.id),
            status: c.status,
            title: shown(&c.title),
            detail: shown(&c.detail),
            fix: c.fix.as_deref().map(shown),
            notes: c.notes.iter().map(|n| shown(n)).collect(),
        }
    }

    /// The `ligus.checks.v1` text form: the status, the title, what was
    /// found, then `fix:` under anything that isn't ok.
    pub fn text(&self) -> String {
        let mut s = format!("{:<5} {:<15} {}\n", self.status.as_str(), self.title, self.detail);
        for n in &self.notes {
            s.push_str(&format!("      {n}\n"));
        }
        if let (Some(f), false) = (&self.fix, self.status == CheckStatus::Ok) {
            s.push_str(&format!("      fix: {f}\n"));
        }
        s
    }
}

/// One option of a choice.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupChoice {
    pub value: String,
    pub label: String,
    pub hint: Option<String>,
    pub disabled: bool,
    /// What to do instead, on a disabled choice that stays shown (dimmed):
    /// a place the agent's harness can't run at all (agy on a Mac).
    pub fix: Option<String>,
}

/// How a field is entered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FieldType {
    Text,
    Choice(Vec<SetupChoice>),
    /// Several, comma-separated on the command line.
    Multi(Vec<SetupChoice>),
    /// Free text with suggestions.
    Suggest(Vec<SetupChoice>),
    /// Masked; held only in [`SetupSecrets`].
    Secret,
    /// A folder on this device.
    Path,
    Toggle,
}

impl FieldType {
    pub fn options(&self) -> &[SetupChoice] {
        match self {
            FieldType::Choice(o) | FieldType::Multi(o) | FieldType::Suggest(o) => o,
            _ => &[],
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupField {
    /// Also the command-line flag: `--<id>`.
    pub id: String,
    pub label: String,
    pub kind: FieldType,
    pub required: bool,
    pub default: Option<String>,
    pub help: String,
    /// Shown only when another field has one of these values.
    pub when: Option<(String, Vec<String>)>,
    /// One quiet line under it, for the values so far ("Turns run on
    /// box-1. When it's offline, @coder waits.").
    pub note: Option<String>,
}

impl SetupField {
    /// Whether it applies given the other values.
    pub fn applies(&self, inputs: &SetupInputs) -> bool {
        match &self.when {
            None => true,
            Some((f, vals)) => inputs.get(f).map(|v| v.trim()).is_some_and(|v| vals.iter().any(|x| x == v)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupStep {
    pub id: String,
    pub title: String,
    pub kind: StepKind,
    pub fields: Vec<SetupField>,
    /// For a person's step: where it happens.
    pub where_: String,
}

/// A flow's form: preflight checks, then its steps.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupForm {
    pub flow: LtFlow,
    pub preflight: Vec<SetupCheck>,
    /// A preflight check failed: the flow can't run here as things are.
    pub blocked: bool,
    pub steps: Vec<SetupStep>,
    /// The one button's words ("Add @coder").
    pub action: Option<String>,
    /// How many passkey confirmations the run asks for (2: "Confirm 1 of 2").
    pub confirmations: usize,
}

impl SetupForm {
    pub fn fields(&self) -> impl Iterator<Item = &SetupField> {
        self.steps.iter().flat_map(|s| s.fields.iter())
    }
}

/// What a run did. `json` is the `ligus.checks.v1` document `lt setup
/// FLOW --json` prints.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupOutcome {
    pub flow: LtFlow,
    pub checks: Vec<SetupCheck>,
    pub next: Vec<String>,
    pub exit: i32,
    pub done: bool,
    pub dry_run: bool,
    pub results: BTreeMap<String, String>,
    pub json: serde_json::Value,
}

impl SetupOutcome {
    /// A person must act (exit 4).
    pub fn person(&self) -> bool {
        self.exit == exit::PERSON
    }
}

/// Non-secret field values by field id.
pub type SetupInputs = BTreeMap<String, String>;

/// Secret field values by field id: zeroized on drop, redacted in `Debug`,
/// not serializable. They go from the popup's [`SecretBuf`] (or `lt setup`'s
/// stdin or owner-only file) straight to the engine.
#[derive(Clone, Default, PartialEq, Eq)]
pub struct SetupSecrets(BTreeMap<String, Zeroizing<String>>);

impl SetupSecrets {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn set(&mut self, id: &str, v: Zeroizing<String>) {
        self.0.insert(id.to_string(), v);
    }
    pub fn is_empty(&self) -> bool {
        self.0.values().all(|v| v.trim().is_empty())
    }
    /// The ids that hold a value (never the values).
    pub fn ids(&self) -> Vec<String> {
        self.0.iter().filter(|(_, v)| !v.trim().is_empty()).map(|(k, _)| k.clone()).collect()
    }
    fn into_engine(self) -> engine::Secrets {
        let mut s = engine::Secrets::new();
        for (k, v) in self.0 {
            s.set(&k, v);
        }
        s
    }
}

impl std::fmt::Debug for SetupSecrets {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_map().entries(self.0.keys().map(|k| (k, "***"))).finish()
    }
}

/// A secret field being typed: zeroized on drop, redacted in `Debug`,
/// drawn as a fixed row of dots (not even its length shows).
#[derive(Clone, Default, PartialEq, Eq)]
pub struct SecretBuf(Zeroizing<String>);

impl SecretBuf {
    pub fn push(&mut self, c: char) {
        // Room up front: growing would leave unzeroed copies behind.
        if self.0.capacity() == 0 {
            self.0 = Zeroizing::new(String::with_capacity(1024));
        }
        if !c.is_control() && self.0.len() < 1024 {
            self.0.push(c);
        }
    }
    /// A paste: one line, control characters dropped.
    pub fn push_str(&mut self, s: &str) {
        for c in s.trim().chars() {
            self.push(c);
        }
    }
    pub fn pop(&mut self) {
        self.0.pop();
    }
    pub fn clear(&mut self) {
        // Zeroizing clears the old buffer when it is replaced.
        self.0 = Zeroizing::new(String::new());
    }
    pub fn is_empty(&self) -> bool {
        self.0.trim().is_empty()
    }
    /// The value, for the run (copied into another zeroizing buffer).
    pub fn value(&self) -> Zeroizing<String> {
        Zeroizing::new(self.0.trim().to_string())
    }
    /// How it is drawn.
    pub fn masked(&self) -> &'static str {
        if self.is_empty() { "" } else { "\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}\u{2022}" }
    }
}

impl std::fmt::Debug for SecretBuf {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(if self.is_empty() { "SecretBuf(empty)" } else { "SecretBuf(***)" })
    }
}

/// Stops a run between steps (the engine undoes the run's own writes).
/// Shared between the popup and the running effect; equal when it is the
/// same flag.
#[derive(Clone, Default)]
pub struct CancelFlag(Arc<AtomicBool>);

impl CancelFlag {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
    fn arc(&self) -> Arc<AtomicBool> {
        self.0.clone()
    }
}

impl PartialEq for CancelFlag {
    fn eq(&self, o: &Self) -> bool {
        Arc::ptr_eq(&self.0, &o.0)
    }
}

impl Eq for CancelFlag {}

impl std::fmt::Debug for CancelFlag {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "CancelFlag({})", self.is_cancelled())
    }
}

// ── On the engine ───────────────────────────────────────────────────────────

/// The Set up list: the engine's flows with what is done (cheap, no
/// network), then the device row when the backend links devices.
pub fn rows(ops: &dyn SetupOps, device: Option<FlowRow>) -> Vec<FlowRow> {
    let mut out: Vec<FlowRow> = engine::status(ops)
        .into_iter()
        .map(|s| FlowRow { flow: LtFlow::Engine(s.flow.id), progress: s.progress, detail: shown(&s.detail) })
        .collect();
    out.extend(device);
    out
}

fn choices(o: &[engine::Choice]) -> Vec<SetupChoice> {
    o.iter()
        .map(|c| SetupChoice {
            value: c.value.clone(),
            label: shown(&c.label),
            hint: c.hint.as_deref().map(shown),
            disabled: c.disabled,
            fix: c.fix.as_deref().map(shown),
        })
        .collect()
}

fn field(f: &engine::Field) -> SetupField {
    let kind = match &f.kind {
        FieldKind::Text => FieldType::Text,
        FieldKind::Choice { options } => FieldType::Choice(choices(options)),
        FieldKind::Multi { options } => FieldType::Multi(choices(options)),
        FieldKind::Suggest { options } => FieldType::Suggest(choices(options)),
        FieldKind::Secret => FieldType::Secret,
        FieldKind::Path => FieldType::Path,
        FieldKind::Toggle => FieldType::Toggle,
    };
    SetupField {
        id: f.id.to_string(),
        label: f.label.to_string(),
        kind,
        required: f.required,
        default: f.default.clone(),
        help: f.help.to_string(),
        when: f.when.as_ref().map(|(k, v)| (k.to_string(), v.iter().map(|s| s.to_string()).collect())),
        note: f.note.as_deref().map(shown),
    }
}

fn engine_inputs(inputs: &SetupInputs) -> Inputs {
    Inputs(inputs.iter().filter(|(_, v)| !v.trim().is_empty()).map(|(k, v)| (k.clone(), v.clone())).collect())
}

/// The engine's text for lt: where it names `ligus setup FLOW` to run on
/// this device, lt's own command (a box's `ligus setup box` stays: it runs on
/// the box).
fn for_lt(flow: FlowId, s: &str) -> String {
    if flow == FlowId::Box {
        return s.to_string();
    }
    let f = flow.as_str();
    s.replace(&format!("`ligus setup {f}"), &format!("`lt setup {f}"))
}

fn check(flow: FlowId, c: &Check) -> SetupCheck {
    let mut c = SetupCheck::of(c);
    c.fix = c.fix.map(|f| for_lt(flow, &f));
    c
}

/// The agent flow's source the inputs name (`--harness` and `--gateway`
/// are its older spellings).
fn source_input(inputs: &SetupInputs) -> Option<String> {
    let get = |k: &str| inputs.get(k).map(|v| v.trim().to_string()).filter(|v| !v.is_empty());
    get("source").or_else(|| match (get("harness"), get("gateway")) {
        (Some(h), Some(g)) if h == "gateway" => Some(format!("gateway:{g}")),
        (None, Some(g)) => Some(format!("gateway:{g}")),
        (h, _) => h,
    })
}

/// A coding CLI the engine offers that lt can't run on this device (Aider,
/// Pi): it can still run on a host that offers it.
fn cli_not_here(value: &str) -> bool {
    ENGINE_CLIS.contains(&value) && !LT_HARNESSES.contains(&value)
}

/// The hosts (other than this device) that list a CLI, by its id.
fn cli_hosts(ops: &dyn SetupOps) -> Vec<String> {
    ops.host_sources().into_iter().filter(|h| !h.this_device && h.kind == "cli").map(|h| h.name).collect()
}

/// A flow's form, with the sources lt can't run here disabled and the
/// places an agent can't run hidden.
pub fn form(flow: FlowId, ops: &dyn SetupOps, inputs: &SetupInputs) -> SetupForm {
    let f = engine::form(flow, ops, &engine_inputs(inputs));
    let mut steps: Vec<SetupStep> = f
        .steps
        .iter()
        .map(|s| SetupStep {
            id: s.id.to_string(),
            title: s.title.to_string(),
            kind: s.kind,
            fields: s.fields.iter().map(field).collect(),
            where_: s.where_.to_string(),
        })
        .collect();
    if flow == FlowId::Agent {
        let checking: Vec<String> = ops.harnesses().into_iter().filter(|h| h.login_detail == CHECKING_SIGN_IN).map(|h| h.id).collect();
        let elsewhere = cli_hosts(ops);
        let picked = source_input(inputs)
            .or_else(|| steps.iter().flat_map(|s| s.fields.iter()).find(|f| f.id == "source").and_then(|f| f.default.clone()))
            .unwrap_or_default();
        for fd in steps.iter_mut().flat_map(|s| s.fields.iter_mut()) {
            match (fd.id.as_str(), &mut fd.kind) {
                ("source", FieldType::Choice(opts)) => {
                    // A CLI lt can't run here, and no host offers: not here.
                    for o in opts.iter_mut().filter(|o| cli_not_here(&o.value) && !elsewhere.contains(&o.value)) {
                        o.disabled = true;
                        o.hint = Some(NOT_IN_LT.into());
                    }
                    // A sign-in check still under way says so, not "unknown".
                    for o in opts.iter_mut() {
                        if checking.contains(&o.value) {
                            o.hint = Some(CHECKING_SIGN_IN.into());
                        }
                    }
                }
                ("runs-on", FieldType::Choice(opts)) => {
                    // Where it can run, and (dimmed, with why) where its
                    // harness can't run at all; the engine marks the rest.
                    opts.retain(|o| (!o.disabled || o.fix.is_some()) && !(o.value == HERE && cli_not_here(&picked)));
                    if fd.default.as_deref() == Some(HERE) && cli_not_here(&picked) {
                        fd.default = None;
                    }
                }
                _ => {}
            }
        }
    }
    SetupForm {
        flow: LtFlow::Engine(flow),
        preflight: f.preflight.iter().map(|c| check(flow, c)).collect(),
        blocked: f.blocked,
        steps,
        action: f.action.as_deref().map(shown),
        confirmations: f.confirmations,
    }
}

/// `--runs-on here`: this device.
pub const HERE: &str = "here";

/// lt's document: the engine's, named as lt's.
fn lt_json(mut d: serde_json::Value) -> serde_json::Value {
    d["tool"] = "lt".into();
    d["version"] = env!("CARGO_PKG_VERSION").into();
    d
}

/// Run a flow as a person: gate, preflight, validation, the steps, verify.
pub fn run(
    flow: FlowId,
    ops: &mut dyn SetupOps,
    inputs: &SetupInputs,
    secrets: SetupSecrets,
    dry_run: bool,
    cancel: &CancelFlag,
) -> SetupOutcome {
    // A CLI lt can't run, on this device, is a usage error here, before
    // anything (on a host that offers it, it runs there).
    if flow == FlowId::Agent
        && let Some(h) = source_input(inputs).filter(|h| cli_not_here(h))
        && match inputs.get("runs-on").map(|v| v.trim()).filter(|v| !v.is_empty()) {
            Some(v) => v == HERE,
            None => !cli_hosts(ops).contains(&h),
        }
    {
        let mut r = Report::new("setup agent");
        r.add(Check::fail("agent.input.source", "what answers", format!("lt doesn't run {h} agents on this device yet")).fix(format!(
            "pick one of {} here, a host that offers {h} (--runs-on), or run ligus setup agent (or the desktop) for {h}",
            LT_HARNESSES.join(", ")
        )));
        return outcome_of(LtFlow::Engine(flow), &r, exit::USAGE, false, dry_run, BTreeMap::new(), flow);
    }
    let mut inputs = engine_inputs(inputs);
    // A toggle left off is off: the engine's default (a test turn for the
    // first agent) is what the popup starts from, not what a run without
    // the flag does.
    if flow == FlowId::Agent && inputs.get("test-turn").is_none() {
        inputs.set("test-turn", "false");
    }
    let opts = RunOpts { dry_run, driver: Driver::Person, cancel: Some(cancel.arc()) };
    let o = engine::run(flow, ops, &inputs, &secrets.into_engine(), &opts);
    let json = lt_json(o.to_json(dry_run));
    SetupOutcome {
        flow: LtFlow::Engine(flow),
        checks: o.report.checks.iter().map(|c| check(flow, c)).collect(),
        next: o.report.next.iter().map(|n| shown(&for_lt(flow, n))).collect(),
        exit: o.exit,
        done: o.done,
        dry_run,
        results: o.results,
        json,
    }
}

fn outcome_of(
    flow: LtFlow,
    r: &Report,
    exit: i32,
    done: bool,
    dry_run: bool,
    results: BTreeMap<String, String>,
    f: FlowId,
) -> SetupOutcome {
    let mut d = r.to_json(exit);
    d["flow"] = flow.id().into();
    d["done"] = done.into();
    d["dryRun"] = dry_run.into();
    d["results"] = serde_json::to_value(&results).unwrap_or_default();
    SetupOutcome {
        flow,
        checks: r.checks.iter().map(|c| check(f, c)).collect(),
        next: r.next.clone(),
        exit,
        done,
        dry_run,
        results,
        json: lt_json(d),
    }
}

/// `lt setup --json`: the flows and what is done, as checks
/// (`<flow>.status`), the same document as `ligus setup --json`.
pub fn list_json(rows: &[FlowRow]) -> serde_json::Value {
    let mut r = Report::new("setup");
    for row in rows {
        let id = format!("{}.status", row.flow.id());
        let fix = format!("lt setup {}", row.flow.id());
        let c = match row.progress {
            Progress::Done => Check::ok(&id, row.flow.title(), row.detail.clone()),
            Progress::Waiting => Check::warn(&id, row.flow.title(), row.detail.clone()).fix(fix),
            Progress::Todo => Check::skip(&id, row.flow.title(), row.detail.clone()).fix(fix),
            Progress::Unavailable => Check::skip(&id, row.flow.title(), row.detail.clone()),
        };
        if row.progress == Progress::Todo && r.next.len() < 2 {
            r.next(format!("lt setup {}", row.flow.id()));
        }
        r.add(c);
    }
    lt_json(r.to_json(0))
}

/// The device row: linked (as whose device) or not yet.
pub fn device_row(linked: Option<String>) -> FlowRow {
    match linked {
        Some(p) => FlowRow { flow: LtFlow::Device, progress: Progress::Done, detail: shown(&format!("one of {p}'s devices")) },
        None => FlowRow { flow: LtFlow::Device, progress: Progress::Todo, detail: "not linked to your devices".into() },
    }
}

/// The device flow's form: its steps, a person's where the crates say so.
/// Its fields are lt's link screens', not flags (`lt setup device` takes
/// none: the request and the code are made and pasted there).
pub fn device_form() -> SetupForm {
    SetupForm {
        flow: LtFlow::Device,
        preflight: vec![],
        blocked: false,
        action: None,
        confirmations: 0,
        steps: device::STEPS
            .iter()
            .map(|(id, title, person)| SetupStep {
                id: id.to_string(),
                title: title.to_string(),
                kind: if *person { StepKind::Person } else { StepKind::Verify },
                fields: vec![],
                where_: if *person { "your desktop: Settings > Profile > My devices > Add a computer".into() } else { String::new() },
            })
            .collect(),
    }
}

/// `lt setup device`: done when this computer is linked; otherwise the
/// steps are a person's, in lt's link screens and on their desktop (exit 4).
pub fn device_run(linked: Option<String>) -> SetupOutcome {
    match linked {
        Some(p) => device_outcome(
            vec![Check::ok("device.linked", "device", format!("this computer is one of {p}'s devices"))],
            vec![],
            exit::OK,
            true,
        ),
        None => {
            let what = "in lt: the palette's Link this computer to my devices (or lt link-request), approve it on your desktop under My devices > Add a computer, then press Copy for lt there and paste it back (or run lt --plain link-redeem: it reads the clipboard)";
            device_outcome(
                vec![
                    Check::warn(
                        "device.request",
                        "device",
                        "this computer isn't one of your devices yet: linking needs your desktop and your passkey",
                    )
                    .fix(what),
                ],
                vec![what.to_string()],
                exit::PERSON,
                false,
            )
        }
    }
}

/// A device-flow outcome.
fn device_outcome(checks: Vec<Check>, next: Vec<String>, exit: i32, done: bool) -> SetupOutcome {
    let mut r = Report::new("setup device");
    for c in checks {
        r.add(c);
    }
    for n in next {
        r.next(n);
    }
    outcome_of(LtFlow::Device, &r, exit, done, false, BTreeMap::new(), FlowId::Agent)
}

// ── Set up Ligus: the checklist ─────────────────────────────────────────────

/// The "Set up Ligus" rows (`ligus_runtime::setup::checklist`): the same as
/// the desktop's Settings > Set up Ligus, `ligus setup` and the phone's
/// Health, from the same facts.
pub use ligus_runtime::setup::checklist::{Checklist, CleanupActionId, CleanupItem, Row as ChecklistRow, RowState};

/// Where a row's one action is done from lt: a flow in the list below, or
/// the device (or command) that can do it.
pub fn lt_how(action: &str) -> Option<&'static str> {
    Some(match action {
        "profile" => "ligus profile set --name NAME, or your desktop",
        "passkey" | "recovery" | "upgradeRules" => "on your desktop, Settings > Passkeys & keys",
        "deviceName" => "ligus devices rename this NAME",
        "addComputer" => "Add to my devices, below",
        "devices" => "ligus devices list, or your desktop's My devices",
        "addPhone" => "Add a phone, below",
        "push" => "on your phone, Settings > Notifications",
        "addBox" => "Add a box, below",
        "upgradeBox" => "on the box, ligus-local upgrade",
        "addAgent" | "agents" => "Add an agent, below",
        "sandboxFix" => "ligus doctor --sandbox prints the fix for this host",
        "home" => "on your desktop, Settings > Folder & Git",
        "cleanup" => "x",
        _ => return None,
    })
}

/// [`lt_how`] short enough for the Set up list's row.
pub fn lt_short_how(action: &str) -> Option<&'static str> {
    Some(match action {
        "profile" | "passkey" | "recovery" | "upgradeRules" => "on your desktop",
        "deviceName" => "ligus devices rename",
        "addComputer" => "Add a computer ↓",
        "devices" => "ligus devices list",
        "addPhone" => "Add a phone ↓",
        "push" => "on your phone",
        "addBox" => "Add a box ↓",
        "upgradeBox" => "ligus-local upgrade on the box",
        "addAgent" | "agents" => "Add an agent ↓",
        "sandboxFix" => "ligus doctor --sandbox",
        "home" => "on your desktop",
        "cleanup" => "x",
        _ => return None,
    })
}

/// Where a Clean up item that removes something from the workspace is done:
/// its own passkey ceremony, on the desktop.
pub const REMOVE_ON_DESKTOP: &str = "Remove it on your desktop: Settings > Set up Ligus > Clean up (it asks for your passkey).";

/// The checklist as `lt setup` prints it.
pub fn checklist_text(list: &Checklist) -> String {
    ligus_runtime::setup::checklist::render_text(list, &|id| lt_how(id).map(str::to_string))
}

/// `lt setup --json`: the flows' document with the checklist under
/// `checklist` (additive, as `ligus setup --json`).
pub fn with_checklist(mut doc: serde_json::Value, list: Option<&Checklist>) -> serde_json::Value {
    if let Some(l) = list {
        doc["checklist"] = serde_json::to_value(l).unwrap_or_default();
    }
    doc
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flow_ids_round_trip_and_device_is_its_own() {
        for f in LtFlow::engine_flows() {
            assert_eq!(LtFlow::parse(f.id()), Some(f));
        }
        assert_eq!(LtFlow::parse("device"), Some(LtFlow::Device));
        assert_eq!(LtFlow::parse("nope"), None);
        assert_eq!(LtFlow::Engine(FlowId::Tool).title(), "Connect a tool");
    }

    #[test]
    fn secrets_never_print() {
        let mut s = SetupSecrets::new();
        s.set("token", Zeroizing::new("hrt1-canary".into()));
        assert_eq!(format!("{s:?}"), r#"{"token": "***"}"#);
        let mut b = SecretBuf::default();
        b.push_str("  hrt1-canary\n");
        assert_eq!(format!("{b:?}"), "SecretBuf(***)");
        assert!(!b.masked().contains("hrt1"));
        assert_eq!(b.value().as_str(), "hrt1-canary");
        b.clear();
        assert!(b.is_empty());
    }

    #[test]
    fn a_cancel_flag_is_shared() {
        let a = CancelFlag::default();
        let b = a.clone();
        assert_eq!(a, b);
        assert_ne!(a, CancelFlag::default());
        b.cancel();
        assert!(a.is_cancelled());
    }

    /// This Mac with agy signed in, a Mac box and a Linux box with
    /// bubblewrap that both list agy.
    struct AgyOnAMac;

    impl SetupOps for AgyOnAMac {
        fn surface(&self) -> engine::Surface {
            engine::Surface::Term
        }
        fn sandbox(&self) -> engine::SandboxFact {
            engine::SandboxFact { tier: "seatbelt".into(), summary: String::new() }
        }
        fn harnesses(&self) -> Vec<engine::HarnessFact> {
            vec![engine::HarnessFact {
                id: "antigravity".into(),
                label: "Google Antigravity CLI".into(),
                installed: true,
                login: ligus_runtime::cli_detect::LoginState::LoggedIn,
                login_detail: "signed in".into(),
                login_command: "agy".into(),
                install_command: String::new(),
                version: None,
            }]
        }
        fn host_sources(&self) -> Vec<engine::HostSourceFact> {
            let host = |id: &str, os: &str, tier: &str| engine::HostSourceFact {
                host_id: id.into(),
                host_label: id.into(),
                host_kind: "worker".into(),
                online: true,
                name: "antigravity".into(),
                kind: "cli".into(),
                ready: Some(true),
                os: os.into(),
                sandbox: tier.into(),
                ..Default::default()
            };
            vec![host("mac-mini", "macos", "seatbelt"), host("build-1", "linux", "bwrap")]
        }
    }

    #[test]
    fn runs_on_keeps_where_agy_cant_run_dimmed_with_why_and_the_fix() {
        let inputs = SetupInputs::from([("source".to_string(), "antigravity".to_string())]);
        let f = form(FlowId::Agent, &AgyOnAMac, &inputs);
        let opts = f
            .steps
            .iter()
            .flat_map(|s| s.fields.iter())
            .find_map(|fd| match (&fd.id[..], &fd.kind) {
                ("runs-on", FieldType::Choice(o)) => Some(o.clone()),
                _ => None,
            })
            .unwrap();
        let get = |v: &str| opts.iter().find(|o| o.value == v).cloned().unwrap_or_else(|| panic!("{v}: {opts:?}"));
        let here = get(HERE);
        assert!(here.disabled && here.hint.as_deref() == Some("agy can't run on macOS") && here.fix.is_some(), "{here:?}");
        assert!(get("mac-mini").disabled && get("mac-mini").fix.as_deref().is_some_and(|f| f.contains("bubblewrap")));
        assert!(!get("build-1").disabled);
    }

    #[test]
    fn fixes_name_lt_for_this_device_but_not_for_a_box() {
        assert_eq!(for_lt(FlowId::Tool, "see `ligus setup tool --help`"), "see `lt setup tool --help`");
        assert_eq!(for_lt(FlowId::Box, "run `ligus setup box` on the box itself"), "run `ligus setup box` on the box itself");
    }
}
