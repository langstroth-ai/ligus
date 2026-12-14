//! Helpers for the real-backend tests: file secrets, the in-process relay,
//! a fake model, a software passkey playing the browser, and `lt` devices
//! with temporary data dirs. Nothing here touches the login keychain.

#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Once};
use std::time::Duration;

use axum::Router;
use axum::routing::post;
use futures::StreamExt;
use ligus_core::presence::soft::SoftAuthenticator;
use ligus_core::presence::unb64url;
use ligus_term::backend::model::*;
use ligus_term::backend::presence::{Opener, urlencode};
use ligus_term::backend::real::{RealBackend, RealConfig};
use ligus_term::backend::{Backend, Event};

static ENV: Once = Once::new();

/// File secrets for every device in this process: never the login keychain.
pub fn file_secrets() {
    ENV.call_once(|| unsafe { std::env::set_var("LIGUS_SECRET_BACKEND", "file") });
}

pub async fn serve(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    format!("http://{addr}")
}

/// An OpenAI-compatible model that streams one reply, word by word.
pub async fn fake_model() -> String {
    fake_model_counted().await.0
}

/// [`fake_model`], and how many requests it has had.
pub async fn fake_model_counted() -> (String, Arc<std::sync::atomic::AtomicUsize>) {
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let seen = calls.clone();
    let words = ["Hello ", "from ", "the ", "agent."];
    let body: String = words
        .iter()
        .map(|w| format!("data: {}\n\n", serde_json::json!({"choices": [{"index": 0, "delta": {"content": w}}]})))
        .chain(std::iter::once("data: [DONE]\n\n".to_string()))
        .collect();
    let router = Router::new().route(
        "/v1/chat/completions",
        post(move || {
            let body = body.clone();
            seen.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            async move {
                axum::response::Response::builder().header("content-type", "text/event-stream").body(axum::body::Body::from(body)).unwrap()
            }
        }),
    );
    (format!("{}/v1/chat/completions", serve(router).await), calls)
}

/// Plays the system browser with a software passkey: reads the hand-off
/// page, runs `create` or `get` over its challenge and posts the result
/// back to the loopback, as the hand-off page does.
pub struct SoftBrowser(pub Arc<SoftAuthenticator>);

impl Opener for SoftBrowser {
    fn open(&self, page: &Path) -> std::io::Result<()> {
        let html = std::fs::read_to_string(page)?;
        let start = html.find("location.replace(\"").unwrap() + "location.replace(\"".len();
        let url = html[start..].split('"').next().unwrap().to_string();
        let frag = url.split_once('#').unwrap().1.to_string();
        let get = |k: &str| frag.split('&').find_map(|p| p.strip_prefix(&format!("{k}="))).unwrap_or_default().to_string();
        let (port, nonce, op) = (get("p"), get("n"), get("op"));
        let challenge = unb64url(&get("c")).unwrap();
        let soft = self.0.clone();
        std::thread::spawn(move || {
            use std::io::{Read, Write};
            let a = if op == "create" { soft.create(&challenge) } else { soft.get(&challenge) };
            let field = if op == "create" { "attestationObject" } else { "authenticatorData" };
            let body = format!(
                "credentialId={}&{field}={}&clientDataJSON={}&signature={}",
                urlencode(&a.credential_id),
                urlencode(&a.authenticator_data),
                urlencode(&a.client_data_json),
                urlencode(&a.signature)
            );
            let mut s = std::net::TcpStream::connect(format!("127.0.0.1:{port}")).unwrap();
            write!(
                s,
                "POST /{nonce} HTTP/1.1\r\nHost: x\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            )
            .unwrap();
            let mut resp = String::new();
            let _ = s.read_to_string(&mut resp);
        });
        Ok(())
    }
}

/// One `lt` device and everything it emitted.
pub struct Device {
    pub b: RealBackend,
    pub events: Arc<Mutex<Vec<Event>>>,
    /// A recovery-words file to answer `joinApproved` prompts with.
    pub words_file: Arc<Mutex<Option<PathBuf>>>,
    /// Set: no prompt is answered on its own (the test answers).
    pub manual: Arc<std::sync::atomic::AtomicBool>,
}

pub fn device(dir: &Path, name: &str, relay: &str) -> Device {
    device_with(dir, name, relay, |_| {})
}

/// A device, with `tune` adjusting its config first.
pub fn device_with(dir: &Path, name: &str, relay: &str, tune: impl FnOnce(&mut RealConfig)) -> Device {
    file_secrets();
    let mut cfg = RealConfig::new(dir.to_path_buf());
    cfg.device_name = name.into();
    cfg.relay_url = Some(relay.into());
    cfg.sync_every = Duration::from_millis(150);
    cfg.opener = Arc::new(SoftBrowser(Arc::new(SoftAuthenticator::es256())));
    cfg.presence_wait = Duration::from_secs(20);
    cfg.cli_fallback = false;
    cfg.beat_every = Duration::from_millis(300);
    tune(&mut cfg);
    // Opening loads this data dir's host.toml over the process's: keep the
    // tests' model servers in it.
    let b = open_backend(cfg).unwrap();
    let events = Arc::new(Mutex::new(Vec::new()));
    let words_file: Arc<Mutex<Option<PathBuf>>> = Arc::new(Mutex::new(None));
    let manual = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut stream = b.events();
    let (b2, ev, wf, man) = (b.clone(), events.clone(), words_file.clone(), manual.clone());
    tokio::spawn(async move {
        while let Some(e) = stream.next().await {
            // A passkey hand-off to the person's desktop or phone waits for
            // the test to play that device (or to answer it here).
            if let Event::PresencePrompt(p) = &e
                && p.handoff.is_none()
                && !man.load(std::sync::atomic::Ordering::SeqCst)
            {
                // The invite is confirmed with the recovery words; every
                // other prompt with the (software) passkey in the browser.
                let answer = match (p.kind.as_str(), wf.lock().unwrap().clone()) {
                    ("joinApproved", Some(path)) => PresenceAnswer::RecoveryWordsFile(path.display().to_string()),
                    _ => PresenceAnswer::Browser,
                };
                let (b3, id) = (b2.clone(), p.id);
                tokio::spawn(async move { b3.answer_presence(id, answer).await.unwrap() });
            }
            ev.lock().unwrap().push(e);
        }
    });
    Device { b, events, words_file, manual }
}

impl Device {
    pub fn saw(&self, f: impl Fn(&Event) -> bool) -> bool {
        self.events.lock().unwrap().iter().any(f)
    }
}

/// A progress line for a slow runner, written straight to stderr (not
/// captured), so a hung test shows where it stopped.
pub fn trace(what: &str) {
    use std::io::Write;
    let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or_default();
    let name = std::thread::current().name().unwrap_or("?").to_string();
    let _ = writeln!(std::io::stderr(), "[{t:.1}] {name}: {what}");
}

/// Ends the test process with a message if `name` is still running after
/// `secs`: a hang on CI fails fast and says which test, instead of holding
/// the job for hours.
pub fn watchdog(name: &'static str, secs: u64) -> WatchdogGuard {
    let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let d = done.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(secs));
        if !d.load(std::sync::atomic::Ordering::SeqCst) {
            use std::io::Write;
            let _ = writeln!(std::io::stderr(), "WATCHDOG: {name} still running after {secs} s; exiting");
            std::process::exit(101);
        }
    });
    WatchdogGuard(done)
}

pub struct WatchdogGuard(Arc<std::sync::atomic::AtomicBool>);

impl Drop for WatchdogGuard {
    fn drop(&mut self) {
        self.0.store(true, std::sync::atomic::Ordering::SeqCst);
    }
}

/// Poll `f` until it returns `Some`, up to 60 s (only a hung test waits that long).
pub async fn until<T, F, Fut>(what: &str, mut f: F) -> T
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Option<T>>,
{
    // A wall-clock bound too: on a slow runner each poll can take seconds.
    let deadline = std::time::Instant::now() + Duration::from_secs(240);
    for _ in 0..600 {
        match tokio::time::timeout(Duration::from_secs(90), f()).await {
            Ok(Some(v)) => return v,
            Ok(None) => {}
            Err(_) => {
                trace(&format!("a call hung for 90 s while waiting for {what}"));
                panic!("a call hung for 90 s while waiting for {what}")
            }
        }
        if std::time::Instant::now() > deadline {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    trace(&format!("timed out waiting for {what}"));
    panic!("timed out waiting for {what}");
}

pub fn git(dir: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// The model servers tests list (see [`local_model`]), and the lock that
/// keeps them in this process's host config while devices start (each
/// device's start loads its own `host.toml` over it).
static LOCAL_MODELS: Mutex<Vec<ligus_runtime::host_config::LocalSource>> = Mutex::new(Vec::new());

fn restore_local_models(list: &[ligus_runtime::host_config::LocalSource]) {
    let mut cfg = (*ligus_runtime::host_config::host()).clone();
    for l in list {
        if !cfg.local.iter().any(|x| x.name == l.name) {
            cfg.local.push(l.clone());
        }
    }
    ligus_runtime::host_config::install(cfg);
    ligus_runtime::host_offers::invalidate_status();
}

/// [`RealBackend::open`], keeping the tests' model servers in this
/// process's host config. Opening installs the data dir's `host.toml` as
/// the process's, and tests running in parallel read it at any moment (a
/// synced turn decides once whether this computer has the agent's model):
/// so the servers go into this device's `host.toml` first, and opening
/// never drops them, not even briefly.
pub fn open_backend(cfg: RealConfig) -> std::result::Result<RealBackend, String> {
    let list = LOCAL_MODELS.lock().unwrap();
    if !list.is_empty() {
        list_in_host_toml(&cfg.data_dir, &list);
    }
    let b = RealBackend::open(cfg);
    restore_local_models(&list);
    b
}

/// Add `list`'s model servers to `data_dir`'s `host.toml` (created
/// owner-only, as lt creates the data dir).
fn list_in_host_toml(data_dir: &Path, list: &[ligus_runtime::host_config::LocalSource]) {
    use ligus_runtime::host_config::HostConfig;
    std::fs::create_dir_all(data_dir).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(data_dir, std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let mut cfg = HostConfig::load(data_dir).unwrap();
    let before = cfg.local.len();
    for l in list {
        if !cfg.local.iter().any(|x| x.name == l.name) {
            cfg.local.push(l.clone());
        }
    }
    if cfg.local.len() != before {
        cfg.save(data_dir).unwrap();
    }
}

/// A model server this machine lists in its `host.toml` (rules 4 keeps a
/// server's address on the host that runs it): `url` under a fresh name,
/// added to this process's host config. Returns the name agents run it by.
#[allow(dead_code)]
pub fn local_model(url: &str) -> String {
    let mut list = LOCAL_MODELS.lock().unwrap();
    let name = format!("gw-{}", list.len());
    list.push(ligus_runtime::host_config::LocalSource { name: name.clone(), harness: "openai".into(), url: url.into() });
    restore_local_models(&list);
    name
}

/// An agent named `name` that runs `source`'s test model by name (its own
/// run spec, rules 4).
#[allow(dead_code)]
pub fn run_agent(name: &str, source: &str) -> ligus_core::WorkspaceAgent {
    let run = ligus_core::agent_run::AgentRun { harness: String::new(), source: source.into(), model: "test-model".into(), resolved: None };
    let mut agent = ligus_core::WorkspaceAgent::new(name, ligus_core::agent_run::legacy_id(&run));
    agent.run = Some(run);
    agent
}
