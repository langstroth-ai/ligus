# Ligus architecture (Rust + Tauri) — developer guide

How Ligus fits together: the crates, the data flow, and the invariants. This is the
"inner workings" reference.

Mermaid diagrams below render on GitHub and in the mkdocs site.

---

## 1. System shape

A single Tauri v2 process hosts a **React/TypeScript** frontend (webview) and the
**Rust backend** in-process. They talk over **Tauri IPC** (commands = request/reply,
events = push). Multiuser goes through a separate **relay** (`langstroth-relay`).

```mermaid
flowchart LR
  subgraph Desktop["Tauri app (one process, per device)"]
    subgraph Web["web/ — React + TS (webview)"]
      UI["Views: Chat / Agents / Skills / Review / Diff / Logs / Settings"]
      IPCWrap["lib/ipc.ts (typed wrappers)"]
      UI --> IPCWrap
    end
    subgraph Shell["app (ligus-app)"]
      CMD["#[tauri::command] handlers + AppState"]
      SYNC["background sync loop"]
    end
    subgraph RT["ligus-runtime"]
      CS["ChatService"]
      ES["EventStore (SQLite)"]
      PROV["providers + dispatch + tool_loop"]
      SE["SyncEngine"]
      MCP["McpRegistry"]
      ID["IdentityStore"]
    end
    Core["ligus-core (pure: models, events, crypto, e2ee, config, context, prompts*)"]
    IPCWrap <-->|"invoke / emit"| CMD
    CMD --> CS --> ES
    CMD --> PROV
    SYNC --> SE
    CS & PROV & SE & MCP & ID --> Core
  end
  PROV -->|HTTPS/SSE| LLM["LLM providers (Anthropic / OpenAI-compat / Ollama)"]
  PROV -->|stdin/stdout| CLI["subprocess agents (aider / pi / claude-code)"]
  MCP -->|stdio / http JSON-RPC| MServers["MCP servers"]
  SE <-->|"/v1 envelopes (opaque, sealed)"| Relay["langstroth-relay (axum)"]
  Relay <--> SE2["other devices' SyncEngine"]
```

\* prompt assembly / mentions / context-compaction live in `ligus-runtime` (they
compose `ligus-core` types); pure domain logic lives in `ligus-core`.

---

## 2. Crates & dependency direction

```mermaid
flowchart TD
  proto["ligus-proto<br/>IPC DTOs + ts-rs"] 
  core["ligus-core<br/>models · events · crypto · e2ee · config · context_budget · git · proposals · skills · vault · mcp wire"]
  runtime["ligus-runtime<br/>event_store · chat_service · providers · dispatch · tool_loop · mcp · sync_engine · relay_client · identity_store · prompt · mentions · context"]
  app["app (ligus-app)<br/>commands · AppState · sync loop"]
  relay["langstroth-relay (axum)<br/>rendezvous + forwarding"]
  web["web/ (React)"]

  runtime --> core
  runtime --> proto
  app --> runtime
  app --> core
  app --> proto
  web -. "ts-rs bindings" .-> proto
  app -. "HTTP /v1" .-> relay
  relay -. "wire contract only (no shared code)" .-> runtime
```

Rule of thumb: **`ligus-core` is pure and dependency-light** (serde + crypto, no IO,
no tokio). Anything that does IO, spawns processes, or hits the network lives in
**`ligus-runtime`**. **`app`** is glue: it owns `AppState`, maps domain types
to `ligus-proto` DTOs, and wires the background tasks. The **relay shares no code**
with the client — only the `/v1` HTTP contract.

---

## 3. Event sourcing — the source of truth

Session state is never mutated directly. Every change is a signed
`SessionEventEnvelope` appended to SQLite; the current `ChatSession` is the
**projection** of that ordered stream.

```mermaid
flowchart LR
  Cmd["command e.g. send_message"] --> CSx["ChatService.append_signed"]
  CSx -->|sign Ed25519| Env["SessionEventEnvelope<br/>(payload + actor_stamp + signature)"]
  Env --> Store[("SQLite events table<br/>UNIQUE(session_id, sequence)<br/>UNIQUE(event_id)")]
  Store -->|"list() ordered by sequence"| Proj["project(envelopes)"]
  Proj --> Session["ChatSession (in-memory view)"]
  Session --> DTO["session_dto → ChatSessionDto"] --> UIx["React transcript"]
```

- `SessionEvent` is an **idiomatic Rust enum** (variant per kind), not Swift's
  optional-bag struct; the projector (`ChatSession::apply`) is an exhaustive match.
- Events are designed to be **commutative/idempotent** where possible (message
  upsert by id, member upsert, idempotent reactions) so out-of-order/merged streams
  converge — this is what makes relay sync work without a full CRDT.
- `kind_str()` + `scope()` drive the SQLite `kind`/`scope` columns and the
  workspace-vs-session log split.

---

## 4. A chat turn, end to end

```mermaid
sequenceDiagram
  participant U as React (ChatView)
  participant C as send_message (app)
  participant S as ChatService
  participant W as windowed_context + prompt + mentions
  participant D as provider::dispatch
  participant L as LLM / subprocess
  participant E as EventStore

  U->>C: invoke send_message(sessionId, body)
  C->>S: post_user_message (append signed MessageAppended)
  C->>W: assemble system prompt (roster+skills), parse @mentions,<br/>window history to model budget (+ summarize overflow)
  Note over C,W: a single @agent mention answers in that agent's identity;<br/>responder runtime resolved from config (BYO)
  C->>S: begin_assistant_message (streaming placeholder)
  alt MCP tools enabled & Anthropic
    C->>D: tool_loop: model ⇄ tool_use ⇄ tool_result (bounded)
    D->>L: run_messages(tools)
  else plain streaming
    C->>D: stream_reply
    D-->>C: deltas
    C->>E: append MessageChunkReceived (per delta)
    C-->>U: emit chat://stream {delta}
  end
  C->>S: complete_assistant_message (MessageCompleted)
  C-->>U: emit chat://stream {completed}
  Note over C: reply mentions another @agent → cascade (bounded);<br/>reply @you-mentions its requester → native notification (requester only)
```

### Turns on an always-on host

`ligus worker` runs its whole loop on the host runtime
(`ligus-runtime/src/host_runtime.rs`). Each round it beats, syncs, runs the
post-sync hooks (replies whose completion failed earlier, admissions, blob
renewals, apply requests), then a dispatch pass: it finds the turns for the
agents placed on it, gates them, claims them (`ChatService::dispatch_turn`)
and runs each claimed turn through `turn_engine::run`. While a turn runs it
keeps syncing, so a Stop pressed on another device, or a claim another
device won, stops the turn. A shutdown lets the turn in flight finish for a
grace period, then stops it.

What differs per host is its `HostProfile`: the transport, placement, how
an agent's runtime resolves, the repo gate, the turn's gates, the MCP
catalogue and the notification sink. The worker's profile is `BoxProfile`
(`ligus-cli/src/worker.rs`).

`ligus serve` runs on the same runtime with `ServeProfile`
(`ligus-cli/src/serve/host.rs`), which wraps `BoxProfile` and sets serve's
hooks: its own push-stream sync task syncs (`drives_sync` is false), honours
stop requests and finishes deferred completions after each sync; its
presence task beats. Both tasks run only with a relay URL: a serve with no
relay finishes deferred completions at the start of each round instead
(`deferred_completions`); a local write or hand-off wakes a round at once
(`wake`); an applied request tells the phones; and `ServeHandle::stop`
enforces the shutdown grace (`enforces_stop_grace` is false). A serve round
is therefore: apply requests, a dispatch pass, then a wait for a kick or
3 s.

The desktop runs on the same runtime with `DesktopProfile`
(`app/src/host.rs`), for now without the dispatch pass (`dispatches` is
false): it still finds, claims and runs its turns on its own path
(`send_message`, `maybe_respond`, the dispatch of what a sync brought in,
hand-offs). Its sync loop syncs (`drives_sync` is false) and keeps what must
stay in step with its pulls: closing settled box admissions once caught up,
finishing deferred completions, honouring stop requests and superseding
claims, and dispatching what a pull brought in. After each successful sync
it wakes the host (`wake`), whose round runs apply requests and attachment
offers and renewals (after a caught-up sync) and the workflow wakers (after
a sync that pulled something). With no relay each round finishes deferred
completions, as on serve.

---

## 5. IPC contract & type safety

```mermaid
flowchart LR
  protoT["ligus-proto types<br/>#[derive(Serialize, Deserialize, TS)]"]
  protoT -->|"cargo test export_bindings"| TS["web/src/bindings/*.ts"]
  TS --> ipc["web/src/lib/ipc.ts wrappers"]
  ipc -->|"invoke(name, args)"| handlers["#[tauri::command] in app"]
  handlers -->|"ligus-core → DTO mapping"| protoT
```

The frontend never imports `ligus-core` types directly — it consumes flat,
camelCase **DTOs** from `ligus-proto`, generated to TypeScript by **ts-rs**. CI runs
`cargo test -p ligus-proto export_bindings` and fails if `web/src/bindings/` drifts,
so the contract can't silently break. Bindings are committed.

---

## 6. Multiuser sync (relay forwarding + E2EE)

Each device runs a background loop that pushes new local envelopes and pulls remote
ones into its own SQLite connection (WAL). The relay is **content-blind**.

```mermaid
sequenceDiagram
  participant A as Device A (SyncEngine)
  participant R as langstroth-relay
  participant B as Device B (SyncEngine)

  Note over A,B: same LIGUS_RELAY_URL + LIGUS_WORKSPACE (room); optional LIGUS_WORKSPACE_KEY
  A->>A: take_unpushed (local events not yet sent)
  A->>A: seal each w/ workspace key (ChaCha20-Poly1305) [if key set]
  A->>R: POST /v1/workspaces/{room}/envelopes (ciphertext)
  B->>R: GET /v1/workspaces/{room}/envelopes?after=cursor
  R-->>B: opaque bodies (ciphertext)
  B->>B: open w/ key → SessionEventEnvelope; ingest (dedup by event_id)
  B->>B: project → UI; emit workspace://synced
  Note over B: wrong/no key ⇒ body skipped (room can't poison the store)
```

Ordering = relay server-sequence on fetch + local ingestion order; the commutative
projector tolerates it. Dedup is by `event_id` (so re-pushes/restarts are
harmless). Direct P2P (STUN/hole-punch via the rendezvous board) is a future
optimization; relay forwarding is sufficient for multiuser.

---

## 7. Cryptography

Two independent layers, both in `ligus-core`:

```mermaid
flowchart TD
  subgraph Signing["Authenticity — crypto.rs (Ed25519)"]
    acct["HumanAccount keypair"] -->|signs| cert["DeviceCertificate"]
    dev["per-device keypair"] -->|"signs every envelope"| sig["envelope.signature"]
    cert -. "chains device→account" .-> acct
  end
  subgraph Sealing["Confidentiality — e2ee.rs"]
    sym["workspace key (32B)"] -->|"ChaCha20-Poly1305"| wire["sealed body on the relay wire"]
    hpke["per-device HPKE (X25519+HKDF+ChaCha)"] -->|"seals workspace key per device"| rot["WorkspaceKeyRotation (excludes removed devices)"]
  end
```

- **Signing** (live): every event is signed by the writing device; `EnvelopeVerifier`
  verifies on read and quarantines bad signatures.
- **Sealing on the wire** (live, opt-in): shared `LIGUS_WORKSPACE_KEY` → symmetric
  seal so the relay sees only ciphertext.
- **Per-device HPKE + rotation** (built + tested): the path for distributing the
  workspace key without a shared secret; wiring to membership exchange is a
  follow-up.
- Private keys live in a `KeyVault` (file-backed now; OS keystore at packaging).
- **TLS** (transport only): every HTTP client is built with
  `ligus_forge::http_client_builder` / `new_http_client` (reqwest 0.13, rustls
  with the ring provider, installed once per process). Server certificates are
  checked against the OS trust store, so roots an administrator installed are
  trusted too; on a host with no CA certificates (a minimal Linux container)
  the bundled Mozilla roots are used instead. One probe
  (`ligus_forge::uses_platform_roots`) makes that choice for the whole
  process. TLS outside reqwest uses `ligus_forge::tls_client_config`, which
  makes the same choice. The relay tunnel's WebSockets use it, so a relay
  that answers for sync behind a TLS-inspecting proxy whose root the OS
  trusts also works for remote access. They still refuse any message or
  frame over 65 535 bytes.
- **Proxies**: reqwest applies the environment proxies (`HTTPS_PROXY`,
  `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`) and, where those set nothing, the
  OS proxy settings on macOS and Windows (hyper-util `Matcher::from_system`;
  `ligus-forge` enables `client-proxy-system`, so this holds in every binary,
  not only the desktop). The code-host guard reads the same matcher: its
  public-only resolver lets a proxy's own host through whether the proxy came
  from the environment or the OS, and it refuses a target named like a proxy
  host that `NO_PROXY` sends direct, unless the connection is marked
  internal. Behind a proxy, the proxy resolves the target.
- **Update check**: the version manifest is read up to 64 KiB, with 8 s per
  URL, then the next URL is tried.
- Content never depends on TLS: sync is end-to-end encrypted, updates are
  minisign-signed, and the update notice only links to the langstroth-ai/ligus
  releases page. Sealing a workspace key (`e2ee::seal` / `open`) refuses a
  low-order X25519 key (an all-zero shared secret), as the tunnel's Noise
  handshake does.

---

## 8. Extensibility: MCP, skills, vaults, providers

```mermaid
flowchart LR
  cfg["ligus.config.toml"] --> reg["McpRegistry (enable gate)"]
  reg -->|"enabled only"| tools["list_all_tools (stdio/http JSON-RPC)"]
  tools --> loop["tool_loop: model ⇄ tools"]
  resolver["remote_manifest resolver"] --> skills["SkillProfile → injected into prompts"]
  resolver --> mcpInstall["MCP install"]
  vault["VaultSource (GitHub/GitLab/HTTPS)"] --> fetch["vault_fetcher"]
  cfg --> runtimes["RuntimeTarget catalog"] --> dispatch["provider::dispatch<br/>Anthropic / OpenAI-compat / subprocess"]
```

**Security gate (carried from Swift):** an MCP server is **inert until explicitly
enabled** — `McpRegistry` never launches/connects a disabled server. Enabling is
what opens the connection.

---

## 9. Key invariants (don't break these)

| Invariant | Where enforced |
|---|---|
| All state changes go through signed events; UI reads projections | `ChatService.append_signed`, `events::project` |
| Append-only; dedup by `event_id`; per-session `sequence` unique | `EventStore` schema + `ingest` |
| Frontend ↔ backend types come from `ligus-proto` via ts-rs (CI-gated) | `ligus-proto`, `rust-tauri.yml` |
| MCP servers inert until enabled | `McpRegistry::enabled` / `list_tools` gate |
| Relay is content-blind (ciphertext with a workspace key) | `SyncEngine::encode/decode` |
| `ligus-core` stays pure (no IO/tokio/network) | crate boundary |
| Bad signatures quarantined, never projected | `envelope_verifier` |

---

## 10. Where to start reading

- A feature touching state → `ligus-core::events` (add a variant + projector arm) →
  `ChatService` (a signed write path) → a command in `app` → a DTO in
  `ligus-proto` (regen bindings) → a view in `web/`.
- A new provider → `ligus-runtime::provider` + a `dispatch` arm.
- A new MCP/skill/vault source → `ligus-runtime::{mcp, remote_manifest, vault_fetcher}`.
