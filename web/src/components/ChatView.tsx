import { argPreview, summarizeWork } from "@/lib/workSummary";
import { isPlanCall, latestPlan } from "@/lib/taskPlan";
import { TaskChecklist } from "@/components/TaskChecklist";
import { TaskStatePanel } from "@/components/TaskStatePanel";
import { DecisionCard } from "@/components/DecisionCard";
import { placeTurnAsks } from "@/lib/askPlacement";
import { responderBadge } from "@/lib/responderBadge";
import { Profiler, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  fetchLatestChat,
  loadOlderMessages,
  loadOlderUntil,
  onTranscriptPrepend,
  qk,
  useAgents,
  useAppSettings,
  useAsks,
  useChat,
  useLoadingOlder,
  useMembers,
  usePresence,
  useSyncStatus,
  useWorkspaceHosts,
} from "@/lib/queries";
import { HandoffLine } from "@/components/work/HandoffLine";
import { NoteChatLine, notesByMessage, useWorkspaceNotes } from "@/components/work/WorkspaceNotes";
import { handoffsByMessage, listHandoffs, routedReplies } from "@/lib/flow";
import {
  exportChat,
  onChatStream,
  onChatActivity,
  presencePing,
  saveAttachment,
  shareAttachment,
  listAttachments,
  readImageDataUrl,
  readWorkspaceFile,
  listWorkspaceFiles,
  sendMessage,
  stopTurn,
  resetChatDispatch,
  regenerate,
  summarizeChat,
  compactChat,
  linearIssuesContext,
  setChatRuntime,
  setChatModel,
  chatModelProblem,
  onModelUnavailable,
  type ModelProblemDto,
  founderStatus,
  toggleReaction,
  type ChatMessageDto,
  type ChatSessionDto,
  type RuntimeSummaryDto,
  type WorkspaceAgentDto,
  answerAsk,
  type AskDto,
} from "@/lib/ipc";
import { cancelAskReply, useAskReply } from "@/lib/askReply";
import { splitAttachments, fileBaseName, isImagePath } from "@/lib/attachments";
import { SharedAttachmentCard } from "@/components/SharedAttachmentCard";
import { useContextMenu } from "@/components/ContextMenu";
import { relTime, absTime, clockTime, dayKey, dayLabel } from "@/lib/time";
import { PRIMARY_NAME, PRIMARY_HANDLE, namesPrimary } from "@/lib/agent";
import {
  IconCopy,
  IconRegenerate,
  IconSmile,
  IconSend,
  IconStop,
  IconPaperclip,
  IconFile,
  IconImage,
  IconInfo,
  IconWrench,
  IconArrowDown,
  IconMessage,
  IconX,
  IconChevronDown,
  IconChevronRight,
  IconCheck,
  IconUsers,
} from "@/lib/icons";
import { toast, errMsg } from "@/components/Toast";
import { SkeletonBubbles } from "@/components/Skeleton";
import { EmojiPicker } from "@/components/EmojiPicker";
import {
  loadEmojiIndex,
  searchEmoji,
  exactEmoji,
  detectShortcode,
  closingShortcodeWord,
  type EmojiEntry,
} from "@/lib/emoji";
import { Avatar } from "@/components/Avatar";
import { safeColorHex } from "@/lib/avatar";
import { ChatRepoChip, PinnedHostWarning } from "@/components/ChatRepoChip";
import { OldAgentCopyNotice } from "@/components/OldAgentCopyNotice";
import { TurnRouteRow, ReplyOutcomeLine } from "@/components/TurnRouteRow";
import { TurnStatusLine, hostName, revealAsk, turnStartedAt, turnStatus } from "@/components/TurnStatusLine";
import {
  ModelStep,
  effectiveModel,
  looksModelUnavailable,
  modelProblemText,
  popoverArrowKeys,
  runtimeLabelWithModel,
  useChatModel,
} from "@/components/ModelPicker";
import { liveTurns, useLiveTurns } from "@/state/liveTurns";
import { Modal, Popover, PopoverItem, candidateKey, ErrorState, isModalOpen } from "@/components/ui";
import { escStopsTurn } from "@/lib/shortcuts";
import { Markdown } from "@/components/Markdown";
import { WorkerStrip } from "@/components/work/WorkerStrip";
import { threadedIds } from "@/lib/threads";
import { addressed, readSendTo, routeMentionFor, writeSendTo } from "@/lib/sendTo";
import { agentMentionCandidates, detectMention, filterMentions, mentionSelectable, type MentionCandidate } from "@/lib/mentions";
import { editorStore } from "@/state/editorStore";
import { applyStreamDeltas, createDeltaBatcher, retireStream, turnSince, type DeltaBatcher, type SentTurn } from "@/lib/streams";
import { pinToBottom, pinAfterScroll, jumpHint } from "@/lib/autoscroll";
import { detectSlash } from "@/lib/slash";
import { parseSetupCommand, setupSlashItems } from "@/lib/setup";
import { openSetup, registerTranscriptFinder, registerTranscriptLoader, registerTranscriptRevealer } from "@/lib/nav";
import { VirtualList, type VirtualListHandle } from "@/components/kit/VirtualList";
import { probeCount, probeDuration } from "@/lib/perfProbe";
import { confirmThen } from "@/lib/confirm";
import { promptDialog } from "@/components/Dialog";
import { loadTemplates } from "@/lib/templates";
import { PeopleTyping, TypingDots } from "@/components/TypingDots";
import { routeRefetchMs } from "@/lib/routeRefresh";

/// An agent's name as the handle the status line shows: the default agent
/// ("Ligus") is @ligus.
function asHandle(name: string): string {
  const bare = name.replace(/^@/, "");
  return !bare || namesPrimary(bare) ? PRIMARY_HANDLE : bare;
}

// Clickable starter prompts shown in an empty chat — concrete examples of what
// to do, spanning understand / change / git / docs. Clicking fills the composer.
const STARTER_PROMPTS = [
  "Explain what this project does and how it's structured.",
  "Find and fix the failing tests.",
  "Summarize the changes on the current git branch.",
  "Add a setup section to the README.",
];

export function runtimePickerLabel(runtime: RuntimeSummaryDto) {
  const provider = runtime.provider.trim();
  const model = runtime.model.trim();
  if (provider && model) return `${provider} / ${model}`;
  if (provider) return provider;
  if (model) return model;
  return runtime.label.trim() || runtime.name.trim() || "runtime";
}

// Per-chat drafts and reading positions, kept across chat switches (and the
// ChatView remounts that Diff/Code cause) for the life of the window.
const chatDrafts = new Map<string, string>();
const chatScroll = new Map<string, { top: number; pinned: boolean }>();

/// The backend's refusal while a workspace waits for its founder's signed
/// founding (`ligus_runtime::chat_service::WAITING_FOR_FOUNDER`).
export function isWaitingForFounder(message: string): boolean {
  return message.includes("waiting for the workspace's founder");
}

/// The heading of the waiting state.
export function founderWaitTitle(founderName: string | null): string {
  return founderName ? `Waiting for ${founderName}'s founding to sync` : "Waiting for the workspace's founder";
}

export function ChatView({
  sessionId,
  runtimes,
  currentRuntimeId,
  onOpenTools,
  onOpenReview,
  embedded = false,
  hideRepoChip = false,
  pendingInsert,
  onConsumePendingInsert,
}: {
  sessionId: string;
  runtimes: RuntimeSummaryDto[];
  currentRuntimeId: string;
  onOpenTools?: () => void;
  /// Opens Review (the status line's Answer, when no question card is in view).
  onOpenReview?: () => void;
  embedded?: boolean;
  /// The chat's repository chip is shown elsewhere (the context card).
  hideRepoChip?: boolean;
  /// A one-shot snippet the editor asked to drop into the composer ("Send
  /// selection to chat"). Appended to the draft, then cleared via the callback.
  pendingInsert?: string | null;
  onConsumePendingInsert?: () => void;
}) {
  const qc = useQueryClient();
  const [input, setInput] = useState("");
  const inputLatest = useRef(input);
  inputLatest.current = input;
  const [sending, setSending] = useState(false);
  const [optimisticUser, setOptimisticUser] = useState<string | null>(null);
  // The turn this composer started last (what was sent, by whom, and the
  // transcript's ids just before): only replies to that message are its own.
  const sentTurnRef = useRef<SentTurn | null>(null);
  // messageId → accumulated text. A Map (not a single slot) because workflow
  // fan-out streams several assistant messages into the chat concurrently.
  const [streams, setStreams] = useState<Map<string, string>>(new Map());
  // Deltas arrive per token; they land in `streams` at most once per frame.
  // Applying a batch skips any message retired since its text was queued.
  const deltaBatcher = useRef<DeltaBatcher | null>(null);
  if (!deltaBatcher.current) {
    deltaBatcher.current = createDeltaBatcher((batch) => {
      for (const id of batch.keys()) if (retiredIdsRef.current.has(id)) batch.delete(id);
      if (batch.size > 0) setStreams((prev) => applyStreamDeltas(prev, batch));
    });
  }
  const msgCtx = useContextMenu();
  // Live, ephemeral "background processing" per streaming message: the tool
  // calls the agent (Claude Code) is making, their results, and whether it's
  // thinking. Fed into the generating bubble's tool cards; cleared when the turn
  // retires (see the terminal handler) and on session switch. Never persisted.
  type LiveActivity = {
    calls: { id: string; name: string; inputJson: string; serverId: string | null }[];
    results: { callId: string; content: string; isError: boolean }[];
    thinking: boolean;
  };
  const [activity, setActivity] = useState<Map<string, LiveActivity>>(new Map());
  // Set when a turn dies mid-stream (phase "error") so a failed generation is
  // visibly distinct from a finished one; cleared on the next send / session.
  const [streamError, setStreamError] = useState<string | null>(null);
  // Watchdog: a turn is "stalled" when it's been in flight with no delta for a
  // while. The backend can resolve `sendMessage` yet emit nothing (a hung CLI, a
  // dropped event), leaving "thinking" forever with no recovery — this surfaces a
  // Stop-and-retry affordance instead of an indefinite spinner. `lastActivityRef`
  // is the ms timestamp of the last send/delta (a ref so deltas don't re-render).
  const [stalled, setStalled] = useState(false);
  // Who the message in flight was sent to, read from what was sent (the
  // composer empties on send, so its own route falls back to the default).
  const [sentTo, setSentTo] = useState<{ name: string; handle: string } | null>(null);
  const lastActivityRef = useRef(0);
  // A follow-up composed while a turn is in flight (#101). The composer stays live;
  // rather than block it or race a concurrent turn, we hold one queued message and
  // deliver it as the next turn when the current one ends. Cancelable until sent.
  const [queued, setQueued] = useState<string | null>(null);
  // Message ids whose terminal (completed/error) we've already handled, so a
  // duplicate terminal for the same message can't re-run retire (P2-11).
  const retiredIdsRef = useRef<Set<string>>(new Set());
  // Autoscroll only when already pinned to the bottom; otherwise surface a pill.
  const [atBottom, setAtBottom] = useState(true);
  // Mirrors `atBottom` for the pin loop, which runs across frames and needs the
  // live value, not the one captured when it started.
  const atBottomRef = useRef(true);
  // Last position the scroll handler saw, so it can tell a reader scrolling up
  // from the layout growing underneath a settling pin (lib/autoscroll).
  const pendingRestore = useRef<number | null>(null);
  const scrollMark = useRef(0);
  const [hasNew, setHasNew] = useState(false);
  // @-mention autocomplete in the composer.
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [mentionActive, setMentionActive] = useState(0);
  // /-slash command menu in the composer.
  const [slash, setSlash] = useState<{ query: string } | null>(null);
  const [slashActive, setSlashActive] = useState(0);
  // Pending composer attachments (saved to disk; referenced by path on send).
  const [attachments, setAttachments] = useState<{ name: string; path: string; image: boolean }[]>([]);
  // Composer emoji: the picker-panel toggle + the inline `:shortcode` menu.
  // @file picker: a fuzzy-searchable list of workspace files (loaded on open),
  // replacing the blind "type the exact path" prompt.
  const [filePicker, setFilePicker] = useState<{ files: string[]; query: string } | null>(null);
  const [emojiIndex, setEmojiIndex] = useState<EmojiEntry[]>([]);
  const [emojiSc, setEmojiSc] = useState<{ start: number; query: string } | null>(null);
  const [emojiScActive, setEmojiScActive] = useState(0);
  // Composer route pill: the "default recipient when no @mention" popover.
  const [routeOpen, setRouteOpen] = useState(false);
  // The popover's second step: the runtime whose models are shown (null =
  // the runtime list).
  const [modelStep, setModelStep] = useState<string | null>(null);
  // The one line shown when the chat's model won't run (with "Pick another
  // model"), instead of a failed turn.
  const [modelNotice, setModelNotice] = useState<ModelProblemDto | null>(null);
  useEffect(() => setModelNotice(null), [sessionId]);
  // Composer focus ring (the turn-shaped card lights its accent border).
  const [composerFocused, setComposerFocused] = useState(false);
  const routeRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef(sessionId);
  sessionRef.current = sessionId;
  const scrollRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const lastTypingPing = useRef(0);
  const stopTypingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const chat = useChat(sessionId, {
    // A waiting turn's row changes with time (queued, then the host reads
    // offline), and a recent unanswered message's row may become due: look
    // again now and then.
    refetchInterval: (q) => routeRefetchMs(q.state.data?.messages),
  });
  // Hand-off cards recorded in this chat, refetched whenever the chat does.
  const handoffs = useQuery({
    queryKey: ["handoffs", sessionId, chat.dataUpdatedAt],
    queryFn: () => listHandoffs(sessionId),
    placeholderData: (prev) => prev,
  });
  const handoffIndex = useMemo(() => handoffsByMessage(handoffs.data ?? []), [handoffs.data]);
  // Working notes left in this chat, each as a quiet line after the message
  // it followed.
  const workspaceNotes = useWorkspaceNotes();
  const noteIndex = useMemo(
    () => notesByMessage(workspaceNotes, sessionId, chat.data?.messages ?? [], Boolean(chat.data?.olderCursor)),
    [workspaceNotes, sessionId, chat.data?.messages, chat.data?.olderCursor],
  );
  // Replies the experimental automatic assignment picked: each says so.
  const routed = useQuery({
    queryKey: ["routed-replies", sessionId, chat.dataUpdatedAt],
    queryFn: () => routedReplies(sessionId),
    placeholderData: (prev) => prev,
  });
  const routedIds = useMemo(() => new Set((Array.isArray(routed.data) ? routed.data : []).map((r) => r.messageId)), [routed.data]);
  // Agents' decision cards sit in the transcript where the agent asked:
  // before the asking turn's reply once settled (the reply is posted when
  // the turn ends, after the answer), after it while still waiting, or
  // (while that turn still streams) after the live bubble.
  const asks = useAsks(sessionId, { enabled: Boolean(sessionId), refetchInterval: 4000 });
  const asksByTurn = useMemo(() => {
    const m = new Map<string, AskDto[]>();
    for (const a of [...(asks.data ?? [])].sort((x, y) => x.atMs - y.atMs)) {
      const k = a.turnId ?? "";
      m.set(k, [...(m.get(k) ?? []), a]);
    }
    return m;
  }, [asks.data]);
  // A question being answered from the composer (its card's Reply). It ends
  // when the question settles or stops waiting.
  const askReply = useAskReply(sessionId);
  useEffect(() => {
    if (!askReply || !asks.data) return;
    if (!asks.data.some((a) => a.askId === askReply.askId && a.live)) cancelAskReply(askReply.askId);
  }, [askReply, asks.data]);

  // The local user's display name — the same author the backend stamps on a
  // persisted message. Used to label the optimistic bubble so it doesn't flip
  // from "You" to the display name once the message lands.
  const appSettings = useAppSettings();
  const selfName = appSettings.data?.displayName?.trim() || "You";
  const selfAvatarUrl = appSettings.data?.avatarUrl ?? undefined;

  // Live presence (other users' typing + online), polled while the chat is open
  // — but only when a relay is configured. Solo/relay-less workspaces skip the
  // poll entirely so the IPC bridge isn't churned (Windows responsiveness).
  const sync = useSyncStatus();
  // Joined from an invite whose founder's signed founding hasn't synced yet:
  // nothing is sent until it does. Shown as a waiting state, polled briskly
  // until it clears.
  const founder = useQuery({
    queryKey: ["founder-status", sessionId],
    queryFn: () => founderStatus(sessionId),
    refetchInterval: (q) => (q.state.data?.waiting ? 4000 : 60000),
  });
  const waitingForFounder = Boolean(founder.data?.waiting);
  const relayConfigured = Boolean(sync.data?.relayConfigured);
  const presence = usePresence(sessionId, {
    enabled: relayConfigured,
    refetchInterval: relayConfigured ? 3000 : false,
  });

  // Heartbeat "typing" (throttled), then auto-clear shortly after the last key.
  function pingTyping() {
    // Nothing can be sent while waiting for the founder: no typing either.
    if (!relayConfigured || waitingForFounder) return;
    const now = Date.now();
    if (now - lastTypingPing.current > 1500) {
      lastTypingPing.current = now;
      void presencePing(sessionId, true).catch(() => {});
    }
    if (stopTypingTimer.current) clearTimeout(stopTypingTimer.current);
    stopTypingTimer.current = setTimeout(() => {
      void presencePing(sessionId, false).catch(() => {});
    }, 3000);
  }
  function clearTyping() {
    if (stopTypingTimer.current) clearTimeout(stopTypingTimer.current);
    lastTypingPing.current = 0;
    if (!relayConfigured) return;
    void presencePing(sessionId, false).catch(() => {});
  }

  // Stable across renders so memoized bubbles don't re-render on every keystroke
  // / stream token (the transcript otherwise re-rendered with the composer).
  const handleReact = useCallback(
    (messageId: string, emoji: string) => {
      void toggleReaction(sessionId, messageId, emoji).then(() =>
        qc.invalidateQueries({ queryKey: ["chat", sessionId] }),
      );
    },
    [sessionId, qc],
  );

  useEffect(() => {
    const unlisten = onChatStream((e) => {
      if (e.sessionId !== sessionRef.current) return;
      if (e.phase === "delta") {
        // Progress → reset the stall watchdog (setState is a no-op when already
        // false, so this is cheap even at token rate).
        lastActivityRef.current = Date.now();
        setStalled(false);
        // A stopped or finished stream's late delta must not bring it back.
        if (retiredIdsRef.current.has(e.messageId)) return;
        deltaBatcher.current?.push(e.messageId, e.text);
      } else {
        // completed/error: retire only this message's live stream; others may
        // still be in flight (parallel workflow stages). An "error" phase means
        // the turn died mid-generation — flag it distinctly (a died-mid-stream
        // turn must not read as a finished one).
        if (e.phase === "error") {
          setStreamError(e.text?.trim() || "Generation failed or was interrupted.");
        }
        // Land the persisted turn in the transcript BEFORE retiring its live
        // stream bubble. If we retire first, the streamed text vanishes for a
        // frame (stream gone, refetch not back yet) and the bottom-anchor spacer
        // recomputes — so the whole thread visibly jumps up then drops. Refetch,
        // then retire, so the persisted copy replaces the bubble seamlessly.
        const mid = e.messageId;
        // Land the text still queued for this frame first, so the bubble holds
        // the whole reply until the persisted copy replaces it.
        deltaBatcher.current?.flush();
        // Skip the refetch for an already-handled duplicate terminal (perf); the
        // authoritative idempotency + retire + clear decision is `handleTerminal`
        // (unit-tested in lib/streams). It ignores a duplicate so it can't collapse
        // a sibling turn's state, retires this message's live stream, and reports
        // whether the LAST one is gone (→ clear sending/optimistic). Zero-delta
        // completions still clear when they're the only in-flight turn.
        // A duplicate terminal is a no-op, so it can't collapse a sibling
        // turn's state. Whether the turn is over is decided from the
        // transcript (the settle effect below), never from "no stream left":
        // between the hops of a cascade no stream is live either.
        if (retiredIdsRef.current.has(mid)) return;
        retiredIdsRef.current.add(mid);
        const sid = e.sessionId;
        const retire = () => {
          // Switched chats meanwhile: the new chat's state isn't this one's.
          if (sessionRef.current !== sid) return;
          // Drop the ephemeral activity strip — the persisted turn (final prose)
          // now stands in the transcript.
          setActivity((prev) => {
            if (!prev.has(mid)) return prev;
            const n = new Map(prev);
            n.delete(mid);
            return n;
          });
          setStreams((prev) => (prev.has(mid) ? retireStream(prev, mid) : prev));
          setTerminals((n) => n + 1);
        };
        void qc
          .invalidateQueries({ queryKey: ["chat", sid] })
          .finally(() => {
            void qc.invalidateQueries({ queryKey: ["chats"] });
            retire();
          });
      }
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [qc]);

  // Live background-activity (Claude Code tool calls / results / thinking).
  // Accumulates per streaming message; the generating bubble renders it as tool
  // cards. Dedups tool calls by id (the CLI re-emits an assistant snapshot as the
  // input fills in) and results by call id.
  useEffect(() => {
    const unlisten = onChatActivity((e) => {
      if (e.sessionId !== sessionRef.current) return;
      lastActivityRef.current = Date.now();
      setStalled(false);
      if (retiredIdsRef.current.has(e.messageId)) return;
      setActivity((prev) => {
        const next = new Map(prev);
        const cur = next.get(e.messageId) ?? { calls: [], results: [], thinking: false };
        const calls = cur.calls.slice();
        const results = cur.results.slice();
        let thinking = cur.thinking;
        if (e.kind === "tool") {
          const call = { id: e.id, name: e.name, inputJson: e.inputJson, serverId: null };
          const i = calls.findIndex((c) => c.id === e.id);
          if (i >= 0) calls[i] = call;
          else calls.push(call);
          thinking = false; // a real tool call supersedes the thinking hint
        } else if (e.kind === "result") {
          const res = { callId: e.id, content: e.content, isError: e.isError };
          const i = results.findIndex((r) => r.callId === e.id);
          if (i >= 0) results[i] = res;
          else results.push(res);
        } else if (e.kind === "thinking") {
          thinking = true;
        }
        next.set(e.messageId, { calls, results, thinking });
        return next;
      });
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    deltaBatcher.current?.clear();
    setStreams(new Map());
    setActivity(new Map());
    // A turn that failed while you were in another chat still shows here.
    setStreamError(liveTurns.failureOf(sessionId));
    setStalled(false);
    setQueued(null);
    retiredIdsRef.current = new Set();
    sentTurnRef.current = null;
    setTerminals(0);
    setOptimisticUser(null);
    setSending(false);
    setInput("");
    setMention(null);
    setSlash(null);
    setAttachments([]);
    // Returning to a chat restores its unsent draft and, if you had scrolled up
    // to read, where you were. Otherwise a chat starts at the bottom.
    // Re-pinning here (rather than in an effect declared after the follow
    // effect below) matters on a session switch: the follow effect fires on the
    // incoming chat's data and must not see the outgoing session's state.
    setInput(chatDrafts.get(sessionId) ?? "");
    const saved = chatScroll.get(sessionId);
    const resume = saved && !saved.pinned;
    pendingRestore.current = resume ? saved.top : null;
    atBottomRef.current = !resume;
    setAtBottom(!resume);
    setHasNew(false);
    scrollMark.current = resume ? saved.top : 0;
    if (stopTypingTimer.current) clearTimeout(stopTypingTimer.current);
    lastTypingPing.current = 0;
    return () => {
      // Remember the outgoing chat's draft and reading position.
      const draft = inputLatest.current;
      if (draft.trim()) chatDrafts.set(sessionId, draft);
      else chatDrafts.delete(sessionId);
      // scrollMark tracks the last scroll offset (the element may already be
      // detached when this cleanup runs on unmount).
      chatScroll.set(sessionId, { top: scrollMark.current, pinned: atBottomRef.current });
    };
  }, [sessionId]);

  // Older pages. A long chat opens on its latest page; scrolling near the top
  // of what is loaded asks for the page above, one request at a time
  // (lib/queries/chatPages). The view stays where it was as a page goes on top.
  const olderCursor = chat.data?.olderCursor ?? null;
  const loadingOlder = useLoadingOlder(sessionId);
  // The cursor whose page failed to load: not asked again on scroll, only by
  // the line's Retry.
  const [olderFailed, setOlderFailed] = useState<string | null>(null);
  useEffect(() => setOlderFailed(null), [sessionId]);
  const olderRef = useRef({ cursor: olderCursor, failed: olderFailed });
  olderRef.current = { cursor: olderCursor, failed: olderFailed };
  // How far the view was from the end of the content as a page went on top,
  // put back once it is laid out; and that it was, for the follow effect.
  const prependGap = useRef<number | null>(null);
  const prepended = useRef(false);
  useEffect(
    () =>
      onTranscriptPrepend(sessionId, (apply) => {
        const el = scrollRef.current;
        prependGap.current = el && !atBottomRef.current ? el.scrollHeight - el.scrollTop : null;
        if (!apply()) prependGap.current = null;
      }),
    [sessionId],
  );
  const loadOlder = useCallback(
    (force = false) => {
      const { cursor, failed } = olderRef.current;
      if (!cursor || (failed === cursor && !force)) return;
      const sid = sessionRef.current;
      setOlderFailed(null);
      void loadOlderMessages(qc, sid).catch(() => {
        if (sessionRef.current === sid) setOlderFailed(cursor);
      });
    },
    [qc],
  );
  // Near the top of what is loaded, or loaded messages that don't fill the
  // view: ask for the page above. Following the end, only the latter (the
  // view starts at the top while a chat opens).
  const maybeLoadOlder = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !olderRef.current.cursor) return;
    const room = atBottomRef.current ? el.scrollHeight - el.clientHeight : el.scrollTop;
    if (room <= OLDER_NEAR_TOP_PX) loadOlder();
  }, [loadOlder]);
  useEffect(() => {
    if (loadingOlder || !olderCursor) return;
    const id = requestAnimationFrame(maybeLoadOlder);
    return () => cancelAnimationFrame(id);
  }, [olderCursor, loadingOlder, maybeLoadOlder]);
  // A jump to a message further back than the loaded pages loads them until
  // it is there (lib/nav).
  useEffect(
    () =>
      registerTranscriptLoader((messageId, sid) => {
        const own = sessionRef.current;
        if (sid && sid !== own) return null;
        const cached = qc.getQueryData<ChatSessionDto | null>(qk.chat(own));
        if (!cached?.olderCursor || cached.messages.some((m) => m.id === messageId)) return null;
        return loadOlderUntil(qc, own, (messages) => messages.some((m) => m.id === messageId));
      }),
    [qc],
  );

  // Jump to the newest turn and hold there while the layout settles — one
  // scroll isn't enough, because the turn rows' `content-visibility` makes
  // scrollHeight an underestimate until they're really laid out (lib/autoscroll).
  const cancelPin = useRef<(() => void) | null>(null);
  const pin = useCallback(() => {
    cancelPin.current?.();
    cancelPin.current = pinToBottom(() => scrollRef.current, {
      pinned: () => atBottomRef.current,
    });
  }, []);
  useEffect(() => () => cancelPin.current?.(), []);
  useEffect(
    () => () => {
      deltaBatcher.current?.clear();
    },
    [],
  );
  // Read by the transcript list after it re-lays out: follow the end, or keep
  // the reader's place.
  const isPinned = useCallback(() => atBottomRef.current, []);

  function setPinned(next: boolean) {
    atBottomRef.current = next;
    setAtBottom(next);
  }
  function scrollToBottom() {
    setPinned(true);
    setHasNew(false);
    pin();
  }
  function onScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const next = pinAfterScroll({ top: scrollMark.current, pinned: atBottomRef.current }, el);
    scrollMark.current = el.scrollTop;
    setPinned(next);
    if (next) setHasNew(false);
    maybeLoadOlder();
  }
  // Follow the conversation only when pinned to the bottom; if the user has
  // scrolled up, flag new content with a pill instead of yanking them down.
  // This also covers mount: switching to another view unmounts ChatView, so
  // coming back re-runs it and re-pins the freshly rendered transcript.
  useEffect(() => {
    const restore = pendingRestore.current;
    if (restore != null && chat.data) {
      pendingRestore.current = null;
      const el = scrollRef.current;
      if (el) el.scrollTop = restore;
      return;
    }
    // Older messages put on top: nothing new arrived at the end.
    if (prepended.current) {
      prepended.current = false;
      return;
    }
    if (atBottomRef.current) pin();
    else setHasNew(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.data, streams, optimisticUser]);

  const currentRuntime = useMemo(
    () => runtimes.find((rt) => rt.id === currentRuntimeId) ?? runtimes[0] ?? null,
    [currentRuntimeId, runtimes],
  );

  function autoGrow() {
    const ta = taRef.current;
    if (!ta) return;
    ta.style.height = "auto";
    ta.style.height = `${Math.min(Math.max(ta.scrollHeight, 56), 220)}px`;
  }

  // --- attachments ------------------------------------------------------
  function readAsBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result);
        resolve(res.includes(",") ? res.slice(res.indexOf(",") + 1) : res);
      };
      reader.onerror = () => reject(reader.error ?? new Error("read failed"));
      reader.readAsDataURL(file);
    });
  }
  async function addFiles(files: FileList | File[]) {
    for (const file of Array.from(files)) {
      try {
        const b64 = await readAsBase64(file);
        const path = await saveAttachment(file.name || "file", b64);
        setAttachments((a) => [...a, { name: file.name || fileBaseName(path), path, image: isImagePath(path) }]);
      } catch (e) {
        toast.error(`Couldn't attach ${file.name}: ${errMsg(e)}`);
      }
    }
  }

  // --- emoji (`:shortcode` autocomplete + picker) -----------------------
  // Load the emoji index once (lazy chunk); shared with the reaction picker.
  useEffect(() => {
    let alive = true;
    void loadEmojiIndex().then((idx) => {
      if (alive) setEmojiIndex(idx);
    });
    return () => {
      alive = false;
    };
  }, []);
  const emojiMatches = useMemo(
    () => (emojiSc ? searchEmoji(emojiIndex, emojiSc.query) : []),
    [emojiSc, emojiIndex],
  );
  // Replace the active `:shortcode` with the chosen emoji.
  function acceptEmojiShortcode(emoji: string) {
    if (!emojiSc) return;
    const sc = emojiSc;
    const end = sc.start + 1 + sc.query.length;
    setInput((cur) => cur.slice(0, sc.start) + emoji + cur.slice(end));
    setEmojiSc(null);
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      const pos = sc.start + emoji.length;
      ta.setSelectionRange(pos, pos);
      autoGrow();
    });
  }

  // --- @-mention autocomplete -------------------------------------------
  const memberList = useMembers(sessionId, { enabled: Boolean(sessionId) });
  const agentList = useAgents(sessionId, { enabled: Boolean(sessionId) });
  const workspaceHosts = useWorkspaceHosts({ staleTime: 30_000 });
  // The route menu's "Send to" choice for this chat (this device only).
  const [sendTo, setSendToState] = useState<string | null>(() => readSendTo(sessionId));
  useEffect(() => setSendToState(readSendTo(sessionId)), [sessionId]);
  const setSendTo = (handle: string | null) => {
    writeSendTo(sessionId, handle);
    setSendToState(handle);
  };
  const sendableAgents = (agentList.data ?? []).filter((a) => a.available && a.name.toLowerCase() !== PRIMARY_HANDLE);
  const canSendTo = (handle: string) => sendableAgents.some((a) => a.name.toLowerCase() === handle.toLowerCase());
  const agentWhere = (hostId: string) => {
    if (!hostId) return "this device";
    const h = (workspaceHosts.data ?? []).find((x) => x.id === hostId);
    return h?.label ? `on ${h.label}` : "on a worker";
  };
  // Author (handle) → roster agent, so a turn can tell a personal agent (owner
  // device) from a workspace-owned "shared" one (empty ownerActorId), and pick
  // up the agent's stored avatar tint as its turn accent.
  const agentByName = useMemo(() => {
    const m = new Map<string, WorkspaceAgentDto>();
    // A roster agent named after the default agent never takes the face of
    // the default agent's replies (authored "Ligus").
    for (const a of agentList.data ?? []) if (!namesPrimary(a.name)) m.set(a.name, a);
    return m;
  }, [agentList.data]);
  const mentionCands = useMemo(() => {
    const out: MentionCandidate[] = [
      { handle: PRIMARY_HANDLE, kind: "Default agent" },
      { handle: "all", kind: "Everyone" },
    ];
    // An agent this person can't use (agent access controls) stays listed,
    // greyed out with the reason, and can't be inserted.
    out.push(...agentMentionCandidates(agentList.data ?? []));
    for (const m of memberList.data ?? []) out.push({ handle: m.displayName, kind: m.role });
    return out.filter((c) => c.handle.trim().length > 0);
  }, [agentList.data, memberList.data]);
  const mentionMatches = useMemo(
    () => (mention ? filterMentions(mentionCands, mention.query) : []),
    [mention, mentionCands],
  );

  function acceptMention(cand: MentionCandidate | undefined) {
    const ta = taRef.current;
    if (!ta || !mention || !cand || !mentionSelectable(cand)) return;
    const handle = cand.handle;
    const caret = ta.selectionStart ?? input.length;
    const next = `${input.slice(0, mention.start)}@${handle} ${input.slice(caret)}`;
    setInput(next);
    setMention(null);
    const pos = mention.start + handle.length + 2;
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(pos, pos);
    });
  }


  // @file: pull a workspace file's contents into the composer as a fenced block,
  // so it rides into the model's context with the message.
  // "@" then "Workspace file…": drop the typed "@query" and open the picker.
  function pickFileFromMention() {
    const ta = taRef.current;
    if (mention) {
      const caret = ta?.selectionStart ?? input.length;
      setInput(`${input.slice(0, mention.start)}${input.slice(caret)}`);
    }
    setMention(null);
    void addFileRef();
  }
  // The @ menu lists the agents that match, plus a way to add a file while
  // nothing follows the @ yet or some agent still matches.
  const mentionMenuOpen = Boolean(mention && (mentionMatches.length > 0 || mention.query === ""));

  async function addFileRef() {
    // Open the fuzzy picker. Fall back to a plain prompt if the file list can't
    // be loaded (no git / no root), so referencing a file still works.
    try {
      const files = await listWorkspaceFiles();
      if (files.length > 0) {
        setFilePicker({ files, query: "" });
        return;
      }
    } catch {
      /* fall through to the prompt */
    }
    const path = await promptDialog("Reference a workspace file", {
      placeholder: "path relative to the workspace root",
    });
    if (path && path.trim()) await insertFileRef(path.trim());
  }

  async function insertFileRef(path: string) {
    setFilePicker(null);
    try {
      const content = await readWorkspaceFile(path);
      const block = "```" + path + "\n" + content.replace(/\s+$/, "") + "\n```\n";
      setInput((cur) => (cur ? `${cur}\n${block}` : block));
      requestAnimationFrame(() => {
        taRef.current?.focus();
        autoGrow();
      });
    } catch (e) {
      toast.error(`Couldn't reference file: ${errMsg(e)}`);
    }
  }

  // Consume a snippet the editor sent over ("Send selection to chat"): append it
  // to the current draft (blank line between, like @file) and focus the composer.
  useEffect(() => {
    if (!pendingInsert) return;
    setInput((cur) => (cur ? `${cur}\n\n${pendingInsert}` : pendingInsert));
    onConsumePendingInsert?.();
    requestAnimationFrame(() => {
      taRef.current?.focus();
      autoGrow();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingInsert]);

  // Stable so the memoized last-assistant Bubble doesn't re-render every render
  // (e.g. on each composer keystroke).
  const handleRegenerate = useCallback(async () => {
    // Clear any prior failure banner up front — otherwise the stale red
    // "Generation failed" message keeps shouting over the new (often successful)
    // regenerated turn as it streams in.
    setStreamError(null);
    // Busy while it runs (dots, Stop, and a new message queues), like a send.
    sentTurnRef.current = null;
    setSending(true);
    lastActivityRef.current = Date.now();
    try {
      await regenerate(sessionId);
    } catch (e) {
      toast.error(`Couldn't regenerate: ${errMsg(e)}`);
    } finally {
      if (sessionRef.current === sessionId) setSending(false);
      qc.invalidateQueries({ queryKey: ["chat", sessionId] });
    }
  }, [sessionId, qc]);

  function insertText(text: string) {
    setInput(text);
    setSlash(null);
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (ta) {
        ta.focus();
        ta.setSelectionRange(text.length, text.length);
        autoGrow();
      }
    });
  }
  async function exportChatToFile() {
    setSlash(null);
    setInput("");
    try {
      const path = await exportChat(sessionId);
      if (path) toast.success(`Exported transcript to ${path}`);
    } catch (e) {
      toast.error(`Export failed: ${errMsg(e)}`);
    }
  }
  async function runSummarize() {
    setSlash(null);
    setInput("");
    try {
      await summarizeChat(sessionId);
      qc.invalidateQueries({ queryKey: ["chat", sessionId] });
      toast.success("Summary added.");
    } catch (e) {
      toast.error(`Couldn't summarize: ${errMsg(e)}`);
    }
  }
  function runCompact() {
    setSlash(null);
    setInput("");
    confirmThen(
      "Compact this chat? Earlier messages are collapsed into a single summary and removed from the transcript.",
      async () => {
        try {
          await compactChat(sessionId);
          qc.invalidateQueries({ queryKey: ["chat", sessionId] });
          qc.invalidateQueries({ queryKey: ["chats"] });
          toast.success("Conversation compacted.");
        } catch (e) {
          toast.error(`Couldn't compact: ${errMsg(e)}`);
        }
      },
    );
  }
  async function pullLinearIssues() {
    setSlash(null);
    setInput("");
    try {
      const block = await linearIssuesContext();
      setInput((cur) => (cur ? `${cur}\n${block}\n` : `${block}\n`));
      requestAnimationFrame(() => {
        taRef.current?.focus();
        autoGrow();
      });
      toast.success("Linear issues added to the composer.");
    } catch (e) {
      toast.error(`Couldn't fetch Linear issues: ${errMsg(e)}`);
    }
  }
  const slashItems = useMemo(() => {
    if (!slash) return [];
    const all: { id: string; label: string; hint: string; run: () => void }[] = [
      { id: "summarize", label: "Summarize conversation", hint: "Context", run: () => void runSummarize() },
      { id: "compact", label: "Compact conversation", hint: "Context", run: () => runCompact() },
      { id: "linear", label: "Insert Linear issues", hint: "Context", run: () => void pullLinearIssues() },
      // Agents answer an options request with a proposal set (alternatives that
      // scouts assess independently; you make the call in the Review pane).
      { id: "explore", label: "Explore options", hint: "Proposals", run: () => insertText("Explore options for ") },
      { id: "export", label: "Export chat → Markdown", hint: "File", run: () => void exportChatToFile() },
      { id: "clear", label: "Clear input", hint: "Edit", run: () => setInput("") },
      // Guided setup: the wizard opens; nothing is sent.
      ...setupSlashItems(slash.query).map((i) => ({
        id: i.id,
        label: i.label,
        hint: "Set up",
        run: () => {
          setInput("");
          setSlash(null);
          openSetup(i.flow);
        },
      })),
      ...loadTemplates().map((t) => ({
        id: t.id,
        label: t.name,
        hint: "Template",
        run: () => insertText(t.body),
      })),
    ];
    const q = slash.query.toLowerCase();
    return all.filter((i) => i.label.toLowerCase().includes(q) || (i.id.startsWith("setup-") && setupSlashItems(q).some((x) => x.id === i.id))).slice(0, 8);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slash]);

  // Dispatch a fully-built message body as a turn (the actual send).
  async function sendBody(body: string, sentAttachments: typeof attachments, runHere: string | null = null) {
    setStreamError(null);
    setOptimisticUser(body);
    setSentTo(recipientFor(body));
    setSending(true);
    lastActivityRef.current = Date.now();
    setStalled(false);
    // The transcript's messages before this send: `send_message` posts the
    // message and then runs the whole turn, so it can fail long after the
    // message went out (an agent's turn failing after its questions).
    const before = new Set((qc.getQueryData<ChatSessionDto | null>(["chat", sessionId])?.messages ?? []).map((m) => m.id));
    sentTurnRef.current = { body, author: selfName, before };
    setTerminals(0);
    sendInFlightRef.current += 1;
    setSendsInFlight((n) => n + 1);
    try {
      await sendMessage(sessionId, body, runHere ?? undefined);
      sendInFlightRef.current -= 1;
      setSendsInFlight((n) => Math.max(0, n - 1));
    } catch (e) {
      sendInFlightRef.current -= 1;
      setSendsInFlight((n) => Math.max(0, n - 1));
      // Only the chat it was sent in: you may have moved on and sent there.
      if (sessionRef.current === sessionId) {
        setSending(false);
        setOptimisticUser(null);
      }
      // Posted, and its turn failed: the transcript shows the failure on the
      // reply. The message is sent; never put it back in the composer.
      const posted = await wasPosted(sessionId, body, before);
      // Not posted: keep the draft + attachments so nothing is lost, and
      // offer a retry. Only in the chat it was written in.
      if (!posted && sessionRef.current === sessionId) {
        setInput((cur) => cur || body);
        setAttachments((cur) => (cur.length ? cur : sentAttachments));
      }
      if (looksModelUnavailable(errMsg(e))) {
        // The chat shows its one line with "Pick another model" (the
        // backend's event); no second error here.
        if (currentRuntime) {
          setModelNotice((cur) => cur ?? { runtimeId: currentRuntimeId, model: effectiveModel(currentRuntime, choiceFor(currentRuntimeId)), reason: "unavailable" });
        }
        return;
      }
      if (posted) return;
      if (isWaitingForFounder(errMsg(e))) {
        // Not a failure: the workspace's founding hasn't synced yet.
        void founder.refetch();
        toast.info("Waiting for the workspace's founder. Your draft is kept; send it once their founding syncs.");
        return;
      }
      toast.error(`Couldn't send: ${errMsg(e)}`, { label: "Retry", run: () => void sendBody(body, sentAttachments, runHere) });
    } finally {
      qc.invalidateQueries({ queryKey: ["chat", sessionId] });
      qc.invalidateQueries({ queryKey: ["chats"] });
    }
  }

  // Whether a send that came back with an error had already posted `body`
  // (a new user message with that text since `before`).
  async function wasPosted(sid: string, body: string, before: Set<string>): Promise<boolean> {
    const fresh = await qc.fetchQuery({ queryKey: qk.chat(sid), queryFn: () => fetchLatestChat(qc, sid), staleTime: 0 }).catch(() => null);
    return (fresh?.messages ?? []).some((m) => m.role === "user" && !before.has(m.id) && m.body.trim() === body.trim());
  }

  // "Run here this time" for the next message to a pinned agent whose host
  // lacks the chat's repository (one message; reset on send or chat switch).
  // The agent (its id) whose turn runs here; null: none.
  const [runHereOnce, setRunHereOnce] = useState<string | null>(null);
  useEffect(() => setRunHereOnce(null), [sessionId]);

  async function handleSend() {
    const text = input.trim();
    if (askReply) {
      // The composer answers the question its card's Reply pointed at: the
      // words are the answer, nothing is posted as a message.
      if (!text) return;
      try {
        await answerAsk(sessionId, askReply.askId, { text });
      } catch (e) {
        toast.error(`Couldn't send your answer: ${errMsg(e)}`);
        return;
      }
      cancelAskReply(askReply.askId);
      setInput("");
      setMention(null);
      setSlash(null);
      clearTyping();
      if (taRef.current) taRef.current.style.height = "auto";
      void qc.invalidateQueries({ queryKey: ["asks", sessionId] });
      void qc.invalidateQueries({ queryKey: ["chatAttention"] });
      return;
    }
    if (!text && attachments.length === 0) return;
    // `/setup agent` opens the wizard; it is never sent as a message.
    const setup = attachments.length === 0 ? parseSetupCommand(text) : undefined;
    if (setup !== undefined) {
      setInput("");
      setSlash(null);
      if (setup) openSetup(setup);
      else setSlash({ query: "setup" });
      return;
    }
    // An untagged message runs on the chat's model: when this device
    // already knows that model won't run, say so instead of sending.
    if (routeHandle === "primary") {
      const problem = await chatModelProblem(sessionId).catch(() => null);
      if (problem) {
        setModelNotice(problem);
        return;
      }
    }
    const sentAttachments = attachments;
    setInput("");
    setAttachments([]);
    setMention(null);
    setSlash(null);
    clearTyping();
    if (taRef.current) taRef.current.style.height = "auto";
    // Turn each attachment into a marker. Relay upload is off in this release,
    // so this is a device-local path marker (the backend owns the guard).
    // Agents read the resolved path; the API runtime inlines image markers.
    let markers = "";
    if (sentAttachments.length > 0) {
      try {
        const ms = await Promise.all(sentAttachments.map((a) => shareAttachment(sessionId, a.path)));
        markers = ms.join("\n");
      } catch (e) {
        toast.error(`Couldn't share attachment: ${errMsg(e)}`);
        setAttachments((cur) => (cur.length ? cur : sentAttachments));
        return;
      }
    }
    const body = [addressed(text, sendTo, canSendTo), markers].filter(Boolean).join("\n\n");
    if (busy) {
      // A turn is in flight (#101): queue this as the next turn instead of blocking
      // the composer or racing a concurrent turn. The queue holds one message;
      // sending again replaces it. Delivered by the flush effect when the turn ends.
      setQueued(body);
      return;
    }
    void sendBody(body, sentAttachments, runHereOnce);
    setRunHereOnce(null);
  }

  // Stop the in-flight turn and free the composer immediately. The backend
  // aborts generation (killing any CLI subprocess); locally we drop the live
  // streams, the "thinking"/sending state, and the optimistic echo so the user
  // can send a new message right away rather than waiting for a stuck turn.
  /// `sendQueued`: the queued follow-up goes out as soon as the turn has
  /// stopped (Send now), instead of back into the composer.
  async function handleStop({ sendQueued = false }: { sendQueued?: boolean } = {}) {
    liveTurns.stopped(sessionId);
    let stopped = true;
    try {
      await stopTurn(sessionId);
    } catch (e) {
      stopped = false;
      toast.error(`Couldn't stop: ${errMsg(e)}`);
    } finally {
      // Retire what was live, so the stopped turn's late delta or terminal
      // can't touch the next turn's state.
      const queued = deltaBatcher.current?.clear() ?? [];
      for (const id of [...streams.keys(), ...activity.keys(), ...queued]) retiredIdsRef.current.add(id);
      setStreams(new Map());
      setActivity(new Map());
      setSending(false);
      setOptimisticUser(null);
      // A queued follow-up goes back in the composer rather than out, unless
      // this was Send now: then the flush below sends it once the turn ends.
      if (!sendQueued || !stopped) takeBackQueued();
      qc.invalidateQueries({ queryKey: ["chat", sessionId] });
    }
  }
  function takeBackQueued() {
    if (queued == null) return;
    const q = queued;
    setQueued(null);
    setInput((cur) => (cur.trim() ? cur : q));
  }
  const messages: ChatMessageDto[] = chat.data?.messages ?? [];
  // Where this composer's own turn stands (`turnSince`): only replies to the
  // message it sent count.
  const turn = turnSince(messages, sentTurnRef.current);
  // Live streams on this device that answer someone else's message (a
  // teammate's turn that runs here): shown, but not this composer's turn,
  // so they neither block the composer nor name "who is thinking".
  const othersLive = useMemo(() => {
    const byId = new Map(messages.map((m) => [m.id, m]));
    const ids = new Set<string>();
    for (const id of [...streams.keys(), ...activity.keys()]) {
      const to = byId.get(id)?.replyToId;
      if (to && to !== turn.echoId) ids.add(id);
    }
    return ids;
  }, [messages, streams, activity, turn.echoId]);
  const ownLive = new Set([...streams.keys(), ...activity.keys()].filter((id) => !othersLive.has(id))).size;
  // A turn is in flight whenever we're sending or a stream of ours is live.
  const busy = sending || ownLive > 0;
  // Tell the sidebar (it can't see this view's send-to-first-delta gap).
  useEffect(() => {
    liveTurns.setSending(sessionId, busy);
  }, [sessionId, busy]);
  useEffect(() => () => liveTurns.setSending(sessionId, false), [sessionId]);

  // Esc stops a streaming turn, unless something else owns the key (a dialog,
  // a menu) or focus is in a field with text in it: Esc never costs a draft,
  // and stopping leaves the composer as it is.
  const escRef = useRef({ busy, menuOpen: false, stop: () => {} });
  escRef.current = {
    busy,
    menuOpen: Boolean(mention || slash || emojiSc || routeOpen || filePicker),
    stop: () => void handleStop(),
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const r = escRef.current;
      if (!escStopsTurn({ busy: r.busy, defaultPrevented: e.defaultPrevented, modalOpen: isModalOpen(), menuOpen: r.menuOpen, target: e.target })) return;
      e.preventDefault();
      r.stop();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Mirrored into refs so the stall watchdog (deps: [busy]) reads fresh transcript
  // state without re-subscribing on every token. Assigned once `messages` is
  // derived, below.
  const streamsSizeRef = useRef(0);
  const anyStreamingRef = useRef(false);
  const replyDeliveredRef = useRef(false);
  // Sends whose `send_message` call hasn't returned yet (it returns at once
  // when the turn is another host's, and after the turn when it runs here).
  const sendInFlightRef = useRef(0);
  // The same count as state, so effects that wait for it to reach 0 re-run.
  const [sendsInFlight, setSendsInFlight] = useState(0);
  // Terminal stream events seen since the last send (a local turn ended).
  const [terminals, setTerminals] = useState(0);

  // Stall watchdog: while a turn is in flight, once ~40s pass with no delta,
  // reconcile against the authoritative transcript. If a reply was actually
  // delivered (persisted, not streaming) and nothing is live, the turn finished
  // but its terminal `completed` event was missed or late — self-heal the stuck
  // `sending` state rather than show a false "Still working…" on a done reply.
  // Otherwise (a genuine slow start / login wait, or a live-but-silent stream)
  // surface the stall as before.
  useEffect(() => {
    if (!busy) {
      setStalled(false);
      return;
    }
    const id = window.setInterval(() => {
      if (Date.now() - lastActivityRef.current <= 40_000) return;
      if (streamsSizeRef.current === 0 && !anyStreamingRef.current && replyDeliveredRef.current) {
        setSending(false);
        setOptimisticUser(null);
        setStalled(false);
      } else {
        setStalled(true);
      }
    }, 4000);
    return () => window.clearInterval(id);
  }, [busy]);

  // Flush a queued follow-up once the current turn ends (#101).
  useEffect(() => {
    if (!busy && queued != null) {
      const body = queued;
      setQueued(null);
      void sendBody(body, []);
    }
    // sendBody is a stable-enough closure; deps intentionally narrow to the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, queued]);

  // Fan-out workers' replies live in their coordinator's thread (a strip
  // under its message), not in the main transcript.
  const threaded = useMemo(() => threadedIds(messages), [messages]);
  const messageById = useMemo(() => new Map(messages.map((m) => [m.id, m])), [messages]);
  // Feed the stall watchdog's refs from the authoritative transcript.
  streamsSizeRef.current = ownLive;
  anyStreamingRef.current = turn.streaming;
  replyDeliveredRef.current = turn.replyDelivered;
  // The turn is over once send_message has returned (a local turn returns
  // after its whole cascade; one deferred to another host returns at once),
  // nothing of ours is live, and its reply has landed or a local stream
  // ended. A reply from another host has no local stream to retire, so this
  // is also what clears "is thinking" for it.
  const settled =
    sending && sendsInFlight === 0 && ownLive === 0 && !turn.streaming && (turn.replyDelivered || (terminals > 0 && turn.echoId != null));
  useEffect(() => {
    if (settled) {
      setSending(false);
      setOptimisticUser(null);
      setStalled(false);
    }
  }, [settled]);
  // A turn running on another host makes progress here only through sync:
  // count a change in its replies as activity, so a healthy remote turn
  // doesn't read as stalled.
  const remoteProgress = messages
    .filter((m) => turn.echoId != null && m.replyToId === turn.echoId)
    .map((m) => `${m.id}:${m.body.length}:${m.isStreaming ? 1 : 0}`)
    .join("|");
  useEffect(() => {
    if (!remoteProgress) return;
    lastActivityRef.current = Date.now();
    setStalled(false);
  }, [remoteProgress]);
  // Retire the optimistic echo the moment the persisted user message lands in
  // the transcript — don't wait for the agent's stream to retire. Waiting made
  // the sent message double-render (persisted copy + optimistic bubble) for the
  // whole turn, and never de-dupe at all when the turn stalled (agent stuck on
  // "thinking"). Matched among the messages that arrived since the send, not
  // on the tail: an older reply still streaming is drawn after it.
  useEffect(() => {
    if (optimisticUser && turn.echoId != null) setOptimisticUser(null);
  }, [turn.echoId, optimisticUser]);
  // Attribution is PER MESSAGE: each turn is stamped with the runtime that
  // produced it (m.runtimeId), so we resolve provenance from the message, not
  // from the chat's currently-selected runtime — otherwise switching the runtime
  // retroactively relabels every historical turn with the wrong model.
  const runtimeById = useMemo(() => {
    const map = new Map<string, RuntimeSummaryDto>();
    for (const rt of runtimes) map.set(rt.id, rt);
    return map;
  }, [runtimes]);
  // Provenance for a message's turn: prefer its stamped runtime; the streaming
  // turn (still generating now) legitimately uses the current runtime. An
  // unknown/unstamped runtime yields no guess (better silent than wrong).
  // A reply records the model it ran with (`runtimeLabel`); older replies
  // fall back to the runtime's current model.
  const chatModel = useChatModel(sessionId);
  const choiceFor = (runtimeId: string) => chatModel.data?.choices?.[runtimeId] ?? null;
  const provenanceFor = useCallback((runtimeId?: string | null, recordedModel?: string | null, liveModel?: string | null) => {
    const rt = (runtimeId && runtimeById.get(runtimeId)) || null;
    if (!rt) return { via: undefined, model: recordedModel?.trim() || undefined, host: "local" as const };
    return {
      via: rt.provider?.trim() || rt.label?.trim() || undefined,
      // "auto" lets the model server pick: not a model name, so until the
      // reply records the one that ran, say none.
      model: recordedModel?.trim() || liveModel?.trim() || (rt.model?.trim().toLowerCase() === "auto" ? undefined : rt.model) || undefined,
      host: (rt.location?.trim().toLowerCase() === "remote" ? "remote" : "local") as
        | "local"
        | "remote",
    };
  }, [runtimeById]);
  // The live/streaming turn uses the current runtime (it's what's generating).
  const liveProvenance = provenanceFor(
    currentRuntimeId,
    null,
    currentRuntime ? effectiveModel(currentRuntime, choiceFor(currentRuntimeId)) : null,
  );
  // The composer's route pill shows where a NEW message will go — the current
  // runtime — so it (unlike historical turns) legitimately labels the current one.
  const runtimeVia = currentRuntime ? runtimeLabelWithModel(currentRuntime, choiceFor(currentRuntimeId)) : undefined;

  // The composer's resolved route (mockup §7.5): the first @mention in the draft
  // routes the turn; with none, it falls back to @primary (the chat's runtime).
  const routeMention = routeMentionFor(input, sendTo, canSendTo);
  // "@ligus" and "@primary" both resolve to the default agent (no roster lookup).
  const routeIsPrimary =
    routeMention === "primary" || routeMention === PRIMARY_HANDLE;
  const routeHit =
    routeMention && !routeIsPrimary
      ? mentionCands.find((c) => c.handle.toLowerCase() === routeMention)
      : undefined;
  const routeHandle = routeHit?.handle ?? "primary";
  const routeAgent = routeHit ? sendableAgents.find((a) => a.name.toLowerCase() === routeHit.handle.toLowerCase()) : undefined;
  const routeVia = routeHit
    ? routeHit.handle === "all"
      ? "broadcast"
      : routeAgent
        ? agentWhere(routeAgent.hostId)
        : routeHit.kind
    : runtimeVia;
  // Streaming/pending turns are authored by the resolved recipient: the
  // @mentioned agent, else the default agent ("Ligus" / @ligus) — matching the
  // persisted turn so the head doesn't change identity when the stream lands.
  // While a turn runs, the agent it went to: the live reply's own name once
  // it exists, else whom the message was sent to.
  function recipientFor(text: string): { name: string; handle: string } {
    const m = routeMentionFor(text, sendTo, canSendTo);
    const hit = m && m !== "primary" && m !== PRIMARY_HANDLE ? mentionCands.find((c) => c.handle.toLowerCase() === m) : undefined;
    return hit && hit.handle !== "all" ? { name: hit.handle, handle: hit.handle } : { name: PRIMARY_NAME, handle: PRIMARY_HANDLE };
  }
  // Who answers this composer's turn: its own streaming reply, never just
  // any reply still streaming (an old one stuck, or a teammate's).
  const liveResponder = busy ? turn.responder ?? undefined : undefined;
  const inFlight = liveResponder ? { name: liveResponder, handle: liveResponder } : busy ? sentTo : null;
  const streamAuthor = inFlight?.name ?? (routeHandle !== "primary" ? routeHandle : PRIMARY_NAME);
  const streamHandle = inFlight?.handle ?? (routeHandle !== "primary" ? routeHandle : PRIMARY_HANDLE);
  // An open question from this chat's agent: it is waiting on a person, not
  // stalled, so no "Still working…" and no "is thinking".
  const waitingOnPerson = busy && (asks.data ?? []).some((a) => a.live);
  // The status line reads the chat's own state, not only this composer's
  // streams (which reset when you switch chats): a turn still running here,
  // and the oldest open question you may answer.
  const liveTurn = useLiveTurns().get(sessionId);
  const lineAsk = (asks.data ?? []).filter((a) => a.live && a.eligible).sort((x, y) => x.atMs - y.atMs)[0];
  const lineReply = busy ? undefined : [...messages].reverse().find((m) => m.isStreaming);
  const lineHandle = busy ? streamHandle : lineReply ? asHandle(lineReply.author) : PRIMARY_HANDLE;
  // Time spent waiting on a person isn't the agent stalling: count from
  // when the question opened or was answered.
  useEffect(() => {
    lastActivityRef.current = Date.now();
    setStalled(false);
  }, [waitingOnPerson]);

  async function selectRuntime(id: string) {
    setRouteOpen(false);
    await setChatRuntime(sessionId, id);
    qc.invalidateQueries({ queryKey: ["chat", sessionId] });
    qc.invalidateQueries({ queryKey: ["chats"] });
    qc.invalidateQueries({ queryKey: ["chat-model", sessionId] });
  }

  // A model from the second step: switch the chat to that runtime when it
  // isn't the current one, then keep the choice (null = Default) here.
  async function pickModel(runtimeId: string, model: string | null) {
    setRouteOpen(false);
    setModelStep(null);
    try {
      if (runtimeId !== currentRuntimeId) await setChatRuntime(sessionId, runtimeId);
      await setChatModel(sessionId, runtimeId, model);
      setModelNotice(null);
    } catch (e) {
      toast.error(`Couldn't change the model: ${errMsg(e)}`);
    } finally {
      qc.invalidateQueries({ queryKey: ["chat", sessionId] });
      qc.invalidateQueries({ queryKey: ["chats"] });
      qc.invalidateQueries({ queryKey: ["chat-model", sessionId] });
      qc.invalidateQueries({ queryKey: ["runtime-models", runtimeId] });
      requestAnimationFrame(() => taRef.current?.focus());
    }
  }

  // "Pick another model": the popover, open on the chat runtime's models.
  function openModelPicker(runtimeId: string) {
    setModelStep(runtimeId);
    setRouteOpen(true);
  }

  // A turn here failed because its model isn't available: one line, not a
  // failed send.
  useEffect(() => {
    const unlisten = onModelUnavailable((e) => {
      if (e.sessionId !== sessionRef.current) return;
      setModelNotice({ runtimeId: e.runtimeId, model: e.model, reason: "unavailable" });
      qc.invalidateQueries({ queryKey: ["runtime-models", e.runtimeId] });
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [qc]);

  useEffect(() => {
    if (!routeOpen) setModelStep(null);
  }, [routeOpen]);

  useEffect(() => {
    if (!routeOpen) return;
    const onDown = (e: MouseEvent) => {
      if (routeRef.current && !routeRef.current.contains(e.target as Node)) setRouteOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Escape steps back from the models to the runtimes, then closes.
      if (modelStep) setModelStep(null);
      else setRouteOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [routeOpen, modelStep]);
  const lastAssistantId = useMemo(
    () => [...messages].reverse().find((m) => m.role === "assistant" || m.role === "agent")?.id,
    [messages],
  );
  // The stored messages drawn in line. A message's persisted copy is hidden
  // while its live `streams` bubble is still shown — not just mid-stream but
  // through the completion handoff (we keep the bubble until the refetch lands,
  // above). The stream bubble is the single source until it retires, so this
  // never renders the turn twice, and the swap is seamless (no anchor jump).
  // …and while its live activity strip stands (tool calls can arrive before the
  // first text token, so a turn is "live" via activity too). Keyed on the live
  // ids, not the stream text, so a token doesn't recompute it.
  const liveIdsKey = [...new Set([...streams.keys(), ...activity.keys()])].sort().join("\n");
  const transcript = useMemo(() => {
    const live = new Set(liveIdsKey ? liveIdsKey.split("\n") : []);
    return messages.filter((m) => !live.has(m.id) && !threaded.has(m.id));
  }, [messages, liveIdsKey, threaded]);
  // An older page went on top: put the view back where it was, counted from
  // the end of the content (live rows below may have moved meanwhile, rows
  // above have certainly grown). Runs after the transcript list's own
  // re-layout, which this overrides.
  useLayoutEffect(() => {
    const gap = prependGap.current;
    if (gap == null) return;
    prependGap.current = null;
    const el = scrollRef.current;
    if (!el || atBottomRef.current) return;
    prepended.current = true;
    el.scrollTop = el.scrollHeight - gap;
    scrollMark.current = el.scrollTop;
  }, [transcript]);
  // Regenerate is offered on the newest reply, once nothing is in flight.
  const canRegenerate = !sending && streams.size === 0;
  // The message context menu reads the current state through a ref, so the
  // handler (a Bubble prop) is the same function on every render.
  const menuState = useRef({ msgCtx, messageById, lastAssistantId, canRegenerate, handleRegenerate });
  menuState.current = { msgCtx, messageById, lastAssistantId, canRegenerate, handleRegenerate };
  const openMessageMenu = useCallback((e: React.MouseEvent, messageId: string) => {
    const st = menuState.current;
    const m = st.messageById.get(messageId);
    if (!m) return;
    const canRegen = m.id === st.lastAssistantId && st.canRegenerate;
    const { text } = splitAttachments(m.body);
    st.msgCtx.open(e, [
      { label: "Copy text", onClick: () => void navigator.clipboard?.writeText(text || m.body) },
      {
        label: "Copy as quote",
        onClick: () =>
          void navigator.clipboard?.writeText(
            (text || m.body).split("\n").map((l) => `> ${l}`).join("\n"),
          ),
      },
      ...(canRegen
        ? ([{ type: "separator" }, { label: "Regenerate", onClick: () => void st.handleRegenerate() }] as const)
        : []),
    ]);
  }, []);
  // What every transcript row reads besides its own message. Stable while a
  // reply streams (none of it changes per token), so finished rows skip
  // re-rendering.
  const rowCtx = useMemo<TranscriptRowCtx>(
    () => ({
      sessionId,
      agentByName,
      selfName,
      selfAvatarUrl,
      provenanceFor,
      asksByTurn,
      routedIds,
      messageById,
      handoffIndex,
      noteIndex,
      lastAssistantId,
      canRegenerate,
      onReact: handleReact,
      onRegenerate: handleRegenerate,
      onMessageMenu: openMessageMenu,
    }),
    [
      sessionId,
      agentByName,
      selfName,
      selfAvatarUrl,
      provenanceFor,
      asksByTurn,
      routedIds,
      messageById,
      handoffIndex,
      noteIndex,
      lastAssistantId,
      canRegenerate,
      handleReact,
      handleRegenerate,
      openMessageMenu,
    ],
  );
  const renderTranscriptRow = useCallback(
    (m: ChatMessageDto, idx: number) => <TranscriptRow m={m} prevCreatedAt={idx > 0 ? transcript[idx - 1]?.createdAt : undefined} ctx={rowCtx} />,
    [transcript, rowCtx],
  );
  // Jump-to-message for turns scrolled out of the window: scroll the list so
  // the turn renders, then the caller finds it in the DOM as before.
  const transcriptList = useRef<VirtualListHandle>(null);
  useEffect(() => {
    if (transcriptHeights.size > TRANSCRIPT_HEIGHTS_MAX) transcriptHeights.clear();
  }, [sessionId]);
  // The jump leaves the end, so unpin first: otherwise measuring the rows it
  // brings in would see the view still pinned and snap it back to the end.
  useEffect(
    () =>
      registerTranscriptRevealer((id) => {
        const list = transcriptList.current;
        if (!list) return false;
        const was = atBottomRef.current;
        atBottomRef.current = false;
        if (!list.scrollToKey(id)) {
          atBottomRef.current = was;
          return false;
        }
        cancelPin.current?.();
        setAtBottom(false);
        return true;
      }),
    [],
  );
  const transcriptLatest = useRef(transcript);
  transcriptLatest.current = transcript;
  useEffect(
    () =>
      registerTranscriptFinder((afterId, author) => {
        const list = transcriptLatest.current;
        const from = afterId ? list.findIndex((m) => m.id === afterId) : -1;
        return list.slice(from + 1).find((m) => m.author === author)?.id ?? null;
      }),
    [],
  );

  return (
    <div className={`flex h-full min-w-0 flex-col ${embedded ? "" : "chat-col"}`}>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="relative flex min-h-0 flex-1 flex-col">
        {!embedded && !hideRepoChip && <ChatRepoChip sessionId={sessionId} />}
        <div ref={scrollRef} onScroll={onScroll} className="chat-scroll flex flex-1 flex-col overflow-y-auto px-1 py-2">
          {chat.isLoading && messages.length === 0 && <SkeletonBubbles count={3} />}
          {chat.isError && messages.length === 0 && (
            <div className="max-w-md">
              <ErrorState
                text="Couldn't load this conversation."
                onRetry={() => void chat.refetch()}
              />
            </div>
          )}
          {!chat.isLoading && !chat.isError && messages.length === 0 && !optimisticUser && (
            <div
              className="max-w-lg rounded-3xl border p-6"
              style={{ borderColor: "var(--ligus-line)", background: "var(--ligus-mist)" }}
            >
              <div
                className="flex h-11 w-11 items-center justify-center rounded-2xl"
                style={{ background: "color-mix(in srgb, var(--ligus-accent-cool) 18%, transparent)", color: "var(--ligus-accent-ink)" }}
                aria-hidden
              >
                <IconMessage size={22} />
              </div>
              <h2 className="ligus-display mt-4">Start a conversation</h2>
              <p className="mt-2 text-base text-ink-soft">
                Ask about your code, or @mention an agent to have it make changes. Try one:
              </p>
              <div className="mt-4 flex flex-col gap-2">
                {STARTER_PROMPTS.map((p) => (
                  <button
                    key={p}
                    onClick={() => {
                      setInput(p);
                      requestAnimationFrame(() => {
                        taRef.current?.focus();
                        autoGrow();
                      });
                    }}
                    className="group/starter flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-left text-sm transition-all hover:border-transparent hover:shadow-sm"
                    style={{ borderColor: "var(--ligus-line)", background: "var(--ligus-panel)" }}
                  >
                    <span className="flex-1">{p}</span>
                    <span
                      className="shrink-0 -rotate-90 opacity-0 transition-opacity group-hover/starter:opacity-60"
                      style={{ color: "var(--ligus-accent-ink)" }}
                      aria-hidden
                    >
                      <IconArrowDown size={14} />
                    </span>
                  </button>
                ))}
              </div>
              <div
                className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 border-t pt-4 text-xs text-ink-soft"
                style={{ borderColor: "var(--ligus-line)" }}
              >
                <span><code>/</code> for commands</span>
                <span><code>@</code> for agents and files</span>
                <button onClick={onOpenTools} className="underline underline-offset-2 hover:opacity-100">
                  Configure agents &amp; tools
                </button>
              </div>
            </div>
          )}
          {/* Anchor a short thread to the bottom (F18): a growing spacer pushes
              the turns down so two turns sit just above the composer, growing
              upward — rather than floating at the top over a dead gap. Only when
              turns exist, so the empty-state card keeps its top placement. */}
          {messages.length > 0 && <div className="flex-1" aria-hidden />}
          {olderCursor && transcript.length > 0 && (
            <button
              type="button"
              className="chat-older"
              data-testid="older-messages"
              disabled={loadingOlder}
              onClick={() => loadOlder(true)}
            >
              {loadingOlder ? "Loading older messages…" : olderFailed === olderCursor ? "Couldn't load older messages · Retry" : "Older messages"}
            </button>
          )}
          {transcript.length > 0 && (
            // Commit times land in the perf probe when it is on (the mock preview).
            <Profiler id="transcript" onRender={onTranscriptRender}>
              <VirtualList
                ref={transcriptList}
                items={transcript}
                itemKey={messageKey}
                renderItem={renderTranscriptRow}
                scrollParent={scrollRef}
                pinned={isPinned}
                windowFrom={TRANSCRIPT_WINDOW_FROM}
                estimateHeight={120}
                overscan={8}
                heightCache={transcriptHeights}
                className="chat-transcript"
              />
            </Profiler>
          )}
          {optimisticUser && <Bubble role="user" author={selfName} body={optimisticUser} avatarUrl={selfAvatarUrl} />}
          {[...new Set([...streams.keys(), ...activity.keys()])].filter((id) => !threaded.has(id)).map((id) => {
            const act = activity.get(id);
            // Each live reply under its own agent's name once the transcript
            // knows it (fan-out stages, a teammate's turn running here).
            const known = messageById.get(id);
            return (
              <Bubble
                key={id}
                role="assistant"
                author={known?.author ?? streamAuthor}
                handle={known?.author ?? streamHandle}
                body={streams.get(id) ?? ""}
                via={liveProvenance.via}
                model={liveProvenance.model}
                host={liveProvenance.host}
                toolCalls={act?.calls}
                toolResults={act?.results}
                thinking={act?.thinking}
                streaming
              />
            );
          })}
          {queued != null && (
            <div className="flex items-start justify-end gap-2 py-1 pr-1 text-sm text-ink-soft" role="status">
              <span aria-hidden style={{ opacity: 0.7 }}>⏳</span>
              <div className="min-w-0 max-w-[70%] whitespace-pre-wrap break-words">
                <span style={{ fontWeight: 600 }}>Queued — sends after this turn: </span>
                {queued}
              </div>
              <button
                type="button"
                onClick={() => void handleStop({ sendQueued: true })}
                data-tip="Stop this turn and send this now"
                className="shrink-0 rounded-md px-1 font-semibold leading-none text-ink hover:underline"
              >
                Send now
              </button>
              <button
                onClick={() => setQueued(null)}
                aria-label="Cancel queued message"
                data-tip="Cancel queued message"
                className="shrink-0 rounded-md px-1 leading-none text-ink-soft hover:text-ink"
              >
                <IconX size={12} />
              </button>
            </div>
          )}
          {(() => {
            // Cards whose turn isn't drawn as a stored message yet (it still
            // streams), whose turn is a fan-out worker's reply (drawn in its
            // coordinator's strip, not in line), or that have no turn (an
            // outside prompt).
            const shownTurns = new Set(transcript.map((m) => m.id));
            return [...asksByTurn.entries()]
              .filter(([turn]) => !shownTurns.has(turn))
              .flatMap(([, list]) => list.filter((a) => a.live))
              .map((a) => <DecisionCard key={a.askId} sessionId={sessionId} ask={a} />);
          })()}
          {/* The status line above the composer says who is working; this row stands in for it only where that line isn't drawn. */}
          {embedded && sending && ownLive === 0 && !turn.streaming && !stalled && !waitingOnPerson && <TypingDots label={`${streamAuthor} is thinking`} />}
          {busy && stalled && !waitingOnPerson && (
            <div className="tt-note" role="status">
              <span aria-hidden className="shrink-0" style={{ flex: "0 0 auto" }}>
                <IconInfo size={14} />
              </span>
              <div className="min-w-0 flex-1">
                <div style={{ fontWeight: 650 }}>Still working…</div>
                <div className="mt-0.5 break-words text-ink-soft">
                  This is taking longer than usual — the runtime may be stalled or waiting to log in.
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  onClick={() => void handleStop()}
                  className="rounded-md px-2 py-0.5 text-xs font-semibold leading-none text-ink-soft transition-colors hover:text-ink"
                  style={{ border: "1px solid var(--ligus-line)" }}
                >
                  Stop &amp; retry
                </button>
                {/* Escape hatch for a chat wedged "responding" (a turn that never
                    released its slot): frees it so new messages send again. */}
                <button
                  onClick={() => {
                    void resetChatDispatch(sessionId)
                      .then(() => {
                        const queued = deltaBatcher.current?.clear() ?? [];
                        setStreams(new Map());
                        for (const id of [...streams.keys(), ...activity.keys(), ...queued]) retiredIdsRef.current.add(id);
                        setActivity(new Map());
                        setSending(false);
                        setOptimisticUser(null);
                        setStalled(false);
                        takeBackQueued();
                        liveTurns.stopped(sessionId);
                        toast.success("Chat reset — you can send again.");
                      })
                      .catch((e) => toast.error(`Couldn't reset: ${errMsg(e)}`));
                  }}
                  className="rounded-md px-2 py-0.5 text-xs font-semibold leading-none text-ink-soft transition-colors hover:text-ink"
                  style={{ border: "1px solid var(--ligus-line)" }}
                  data-tip="Force this chat out of a stuck state"
                >
                  Reset chat
                </button>
              </div>
            </div>
          )}
          <TaskStatePanel sessionId={sessionId} />
          <PeopleTyping presence={presence.data} sessionId={sessionId} />
          {waitingForFounder && (
            <div className="tt-note" role="status" aria-live="polite">
              <span aria-hidden className="shrink-0" style={{ flex: "0 0 auto" }}>
                <IconInfo size={14} />
              </span>
              <div className="min-w-0 flex-1">
                <div style={{ fontWeight: 650 }}>{founderWaitTitle(founder.data?.founderName ?? null)}</div>
                <div className="mt-0.5 break-words text-ink-soft">
                  The invite names who founded this workspace, but their signed founding hasn't reached this device yet.
                  Until it does, nothing you write is sent, so it can't land in a room someone else set up. This clears on
                  its own once they're online and it syncs.
                </div>
              </div>
            </div>
          )}
          {streamError && (
            <div className="tt-note bad" role="alert">
              <span aria-hidden className="shrink-0" style={{ flex: "0 0 auto" }}>
                <IconInfo size={14} />
              </span>
              <div className="min-w-0 flex-1">
                <div style={{ fontWeight: 650 }}>Generation failed or was interrupted</div>
                <div className="mt-0.5 break-words text-ink-soft">{streamError}</div>
              </div>
              <button
                onClick={() => {
                  setStreamError(null);
                  liveTurns.clearFailure(sessionId);
                }}
                className="shrink-0 rounded-md px-1.5 py-0.5 leading-none text-ink-soft transition-colors hover:text-ink"
                data-tip="Dismiss"
                aria-label="Dismiss"
              >
                <IconX size={12} />
              </button>
            </div>
          )}
        </div>
          {msgCtx.menu}
          {/* Scroll-to-newest. Shown whenever the reader is away from the bottom,
              not only when new content arrived — scrolling up to re-read
              something otherwise left no way back but dragging (lib/autoscroll).
              Unread content keeps the loud accent treatment; a plain jump is a
              quiet icon button so it doesn't compete with the transcript. */}
          {(() => {
            const hint = jumpHint({ atBottom, hasNew });
            if (!hint) return null;
            const isNew = hint === "new";
            return (
              <div className="chat-jump">
              <button
                onClick={scrollToBottom}
                data-tip={isNew ? "Jump to new messages" : "Jump to the latest"}
                aria-label={isNew ? "Jump to new messages" : "Jump to the latest"}
                className={`flex items-center gap-1.5 rounded-full shadow-lg transition-transform hover:scale-105 ${
                  isNew ? "px-3.5 py-1.5 text-xs font-semibold" : "p-2"
                }`}
                style={
                  isNew
                    ? { background: "var(--ligus-accent-fill)", color: "var(--ligus-on-accent)" }
                    : {
                        background: "var(--ligus-surface)",
                        color: "var(--ligus-ink-soft)",
                        border: "1px solid var(--ligus-line)",
                      }
                }
              >
                <span aria-hidden><IconArrowDown size={13} /></span>
                {isNew && "New messages"}
              </button>
              </div>
            );
          })()}
        </div>

        {/* The Claude-Code routing note lives in the route-pill popover (below),
            where routing is chosen — a standalone banner here just duplicated it
            and shoved the composer down mid-session (F9). */}
        <div className="px-4 py-3.5">
          {/* Composer — a turn-shaped card; the "next turn" in the transcript
              (spec §7.5). Card lights its accent border on focus / while sending;
              the route pill resolves the recipient, and the @ / popovers stay. */}
          {modelNotice && (
            <div role="alert" data-testid="model-notice" className="mb-2 flex items-center gap-2 text-xs">
              <span aria-hidden style={{ color: "var(--ligus-accent-warm, orange)" }}>
                ●
              </span>
              <span className="min-w-0 truncate">{modelProblemText(modelNotice, runtimeById.get(modelNotice.runtimeId))}</span>
              <button type="button" className="shrink-0 underline" onClick={() => openModelPicker(modelNotice.runtimeId)}>
                Pick another model
              </button>
              <button
                type="button"
                className="ml-auto shrink-0 text-ink-soft hover:text-ink"
                aria-label="Dismiss"
                data-tip="Dismiss"
                onClick={() => setModelNotice(null)}
              >
                <IconX size={11} />
              </button>
            </div>
          )}
          {!embedded && <OldAgentCopyNotice sessionId={sessionId} />}
          {!embedded && (
            <PinnedHostWarning
              sessionId={sessionId}
              routeHandle={routeHandle}
              runHere={runHereOnce !== null}
              onRunHere={setRunHereOnce}
            />
          )}
          {askReply && (
            <div data-testid="ask-reply-chip" className="mb-2 flex items-center gap-1.5 text-xs text-ink-soft">
              <span className="min-w-0 truncate">{`Replying to ${askReply.agentName}'s question`}</span>
              <button
                type="button"
                className="shrink-0 rounded-md px-1 leading-none hover:text-ink"
                aria-label="Cancel the reply"
                data-tip="Cancel the reply"
                onClick={() => cancelAskReply()}
              >
                <IconX size={11} />
              </button>
            </div>
          )}
          {!embedded && (
            <TurnStatusLine
              key={sessionId}
              status={turnStatus({
                busy: busy || Boolean(liveTurn?.live),
                asker: lineAsk ? asHandle(lineAsk.agentName) : null,
                handle: lineHandle,
                host: lineHandle === PRIMARY_HANDLE ? null : hostName(agentWhere(agentByName.get(lineHandle)?.hostId ?? "")),
                interrupted: streamError ? "the reply stopped" : messages.at(-1)?.interrupted ? "nothing more came" : null,
              })}
              startedAt={turnStartedAt(messages, turn.echoId)}
              onAnswer={() => revealAsk(scrollRef.current) || onOpenReview?.()}
              onRetry={() => {
                setStreamError(null);
                liveTurns.clearFailure(sessionId);
                void handleRegenerate();
              }}
            />
          )}
          <div className={`cmp${composerFocused ? " is-focused" : ""}${sending ? " is-sending" : ""}`}>
            <div
              className="cmp-card"
              onDrop={(e) => {
                if (e.dataTransfer.files.length) {
                  e.preventDefault();
                  void addFiles(e.dataTransfer.files);
                }
              }}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes("Files")) e.preventDefault();
              }}
            >
              {attachments.length > 0 && (
                <div className="cmp-chips">
                  {attachments.map((a, i) => (
                    <span key={`${a.path}-${i}`} className="chip" data-tip={a.path}>
                      <span aria-hidden>{a.image ? <IconImage size={12} /> : <IconFile size={12} />}</span>
                      <b>{a.name}</b>
                      <button
                        aria-label={`Remove attachment ${a.name}`}
                        onClick={() => setAttachments((cur) => cur.filter((_, j) => j !== i))}
                      >
                        <IconX size={10} />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className="cmp-in">
                {/* Composer autocomplete rides the shared Popover (R5) — backdrop
                    off so the textarea stays clickable; Escape / input-state dismiss. */}
                {slash && slashItems.length > 0 && (
                  <Popover anchorRef={taRef} backdrop={false} minWidth={300} onDismiss={() => setSlash(null)}>
                    {slashItems.map((c, i) => (
                      <PopoverItem
                        key={c.id}
                        label={c.label}
                        kind={c.hint}
                        active={i === slashActive}
                        onHover={() => setSlashActive(i)}
                        onSelect={() => c.run()}
                      />
                    ))}
                  </Popover>
                )}
                {mentionMenuOpen && (
                  <Popover anchorRef={taRef} backdrop={false} minWidth={280} onDismiss={() => setMention(null)}>
                    {mentionMatches.map((c, i) => (
                      <PopoverItem
                        key={c.handle}
                        label={
                          c.disabledReason ? (
                            <span>
                              <span className="font-medium">@{c.handle}</span>
                              <span className="ml-2 text-[11px]" style={{ color: "var(--ligus-ink-soft)" }}>
                                {c.disabledReason}
                              </span>
                            </span>
                          ) : (
                            <span className="font-medium">@{c.handle}</span>
                          )
                        }
                        kind={c.kind}
                        active={i === mentionActive}
                        disabled={Boolean(c.disabledReason)}
                        title={c.disabledReason}
                        onHover={() => setMentionActive(i)}
                        onSelect={() => acceptMention(c)}
                      />
                    ))}
                    <PopoverItem
                      glyph={<IconFile size={13} />}
                      label={<span className="font-medium">Workspace file…</span>}
                      active={mentionActive === mentionMatches.length}
                      onHover={() => setMentionActive(mentionMatches.length)}
                      onSelect={pickFileFromMention}
                    />
                  </Popover>
                )}
                {emojiSc && emojiMatches.length > 0 && (
                  <Popover anchorRef={taRef} backdrop={false} minWidth={220} onDismiss={() => setEmojiSc(null)}>
                    {emojiMatches.map((c, i) => (
                      <PopoverItem
                        key={c.slug}
                        label={
                          <span>
                            <span className="mr-2 text-lg leading-none">{c.emoji}</span>
                            <span className="text-ink-soft">:{c.slug}:</span>
                          </span>
                        }
                        active={i === emojiScActive}
                        onHover={() => setEmojiScActive(i)}
                        onSelect={() => acceptEmojiShortcode(c.emoji)}
                      />
                    ))}
                  </Popover>
                )}
                <textarea
                  data-composer
                  ref={taRef}
                  value={input}
                  onPaste={(e) => {
                    const files = Array.from(e.clipboardData.files);
                    if (files.length) {
                      e.preventDefault();
                      void addFiles(files);
                    }
                  }}
                  onFocus={() => setComposerFocused(true)}
                  onChange={(e) => {
                    const v = e.target.value;
                    const caret = e.target.selectionStart ?? v.length;
                    // `:shortcode:` → emoji on the closing colon (e.g. `:fire:` → 🔥).
                    const closingWord = closingShortcodeWord(v.slice(0, caret));
                    if (closingWord) {
                      const em = exactEmoji(emojiIndex, closingWord);
                      if (em) {
                        const scStart = caret - closingWord.length - 2;
                        const next = v.slice(0, scStart) + em + v.slice(caret);
                        setInput(next);
                        autoGrow();
                        setEmojiSc(null);
                        setSlash(null);
                        setMention(null);
                        requestAnimationFrame(() => {
                          const ta = taRef.current;
                          if (!ta) return;
                          const pos = scStart + em.length;
                          ta.setSelectionRange(pos, pos);
                        });
                        return;
                      }
                    }
                    setInput(v);
                    autoGrow();
                    const sl = detectSlash(v, caret);
                    setSlash(sl);
                    setSlashActive(0);
                    setMention(sl ? null : detectMention(v, caret));
                    setMentionActive(0);
                    // `:word` (2+ chars, at a word boundary) opens the emoji menu.
                    setEmojiSc(sl ? null : detectShortcode(v.slice(0, caret)));
                    setEmojiScActive(0);
                    if (v.trim()) pingTyping();
                    else clearTyping();
                  }}
                  onBlur={() => {
                    clearTyping();
                    setComposerFocused(false);
                    // Close autocomplete when focus leaves the composer. Picking an
                    // item preventDefaults its mousedown, so it never blurs here.
                    setSlash(null);
                    setMention(null);
                    setEmojiSc(null);
                  }}
                  onKeyDown={(e) => {
                    // While an IME is composing (CJK and other multi-keystroke
                    // input), Enter confirms the candidate — it must not send the
                    // message or drive the composer menus. `keyCode === 229` is the
                    // legacy signal for the same state.
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                    // One shared reducer (↑↓ move · ↩/⇥ accept · esc dismiss) for the
                    // composer menus (R5).
                    if (
                      emojiSc &&
                      emojiMatches.length > 0 &&
                      candidateKey(e, {
                        count: emojiMatches.length,
                        active: emojiScActive,
                        setActive: setEmojiScActive,
                        onAccept: (i) => acceptEmojiShortcode(emojiMatches[i].emoji),
                        onDismiss: () => setEmojiSc(null),
                      })
                    )
                      return;
                    if (
                      slash &&
                      slashItems.length > 0 &&
                      candidateKey(e, {
                        count: slashItems.length,
                        active: slashActive,
                        setActive: setSlashActive,
                        onAccept: (i) => slashItems[i].run(),
                        onDismiss: () => setSlash(null),
                      })
                    )
                      return;
                    if (
                      mentionMenuOpen &&
                      candidateKey(e, {
                        count: mentionMatches.length + 1,
                        active: mentionActive,
                        setActive: setMentionActive,
                        onAccept: (i) => (i === mentionMatches.length ? pickFileFromMention() : acceptMention(mentionMatches[i])),
                        onDismiss: () => setMention(null),
                      })
                    )
                      return;
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      handleSend();
                    }
                  }}
                  rows={1}
                  placeholder="Message the room. @ agents or files, / commands"
                  // Accessible name (the placeholder is not a reliable one) + signal
                  // the state of the @-mention / slash / emoji suggestion menus to
                  // assistive tech so a screen-reader user knows a popup is open.
                  aria-label="Message the room"
                  aria-haspopup="menu"
                  aria-expanded={Boolean(mention || slash || emojiSc)}
                />
              </div>

              <div className="cmp-f">
                {/* Route pill — the resolved recipient (spec §7.5). Shows the
                    draft's first @mention, else @primary + the chat runtime. The
                    popover switches which runtime is primary. */}
                <label className="ib" data-tip="Attach files" aria-label="Attach files">
                  <IconPaperclip size={15} />
                  <input
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files?.length) void addFiles(e.target.files);
                      e.target.value = "";
                    }}
                  />
                </label>
                <span className="sp" />
                <div className="rp-wrap" ref={routeRef}>
                  <button
                    type="button"
                    onClick={() => setRouteOpen((o) => !o)}
                    className={`rp${routeOpen ? " on" : ""}`}
                    title="Runtime backing @ligus — click to switch which model answers untagged messages"
                    aria-expanded={routeOpen}
                  >
                    <span className="rp-ar">to</span>
                    <b>@{routeHandle === "primary" ? PRIMARY_HANDLE : routeHandle}</b>
                    {routeVia && (
                      <>
                        <span className="rp-sep">·</span>
                        <span className="rp-via">{routeVia}</span>
                      </>
                    )}
                    <span aria-hidden style={{ opacity: 0.55 }}>
                      <IconChevronDown size={11} />
                    </span>
                  </button>
                  {routeOpen && (
                    <div className="pop" onKeyDown={modelStep ? undefined : popoverArrowKeys}>
                      {modelStep && runtimeById.get(modelStep) ? (
                        <ModelStep
                          runtime={runtimeById.get(modelStep)!}
                          chosen={choiceFor(modelStep)}
                          appliesHere={chatModel.data?.appliesHere ?? true}
                          onBack={() => setModelStep(null)}
                          onPick={(m) => void pickModel(modelStep, m)}
                        />
                      ) : (
                        <>
                          {sendableAgents.length > 0 && (
                            <>
                              <div className="pop-h">Send to</div>
                              {[{ name: PRIMARY_HANDLE, hostId: "", primary: true }, ...sendableAgents.map((a) => ({ name: a.name, hostId: a.hostId, primary: false }))].map((a) => {
                                const chosen = a.primary ? !routeHit : routeHit?.handle.toLowerCase() === a.name.toLowerCase();
                                const pick = () => {
                                  setSendTo(a.primary ? null : a.name);
                                  setRouteOpen(false);
                                  taRef.current?.focus();
                                };
                                return (
                                  <button
                                    key={a.name}
                                    className={`pop-i${chosen ? " sel" : ""}`}
                                    data-pop-item
                                    onMouseDown={(e) => {
                                      e.preventDefault();
                                      pick();
                                    }}
                                    onClick={(e) => {
                                      if (e.detail === 0) pick();
                                    }}
                                  >
                                    <Avatar name={a.name} kind="agent" size={18} />
                                    <span className="pop-t">
                                      <b>@{a.name}</b>
                                      <span>{a.primary ? runtimeVia ?? "this chat's runtime" : agentWhere(a.hostId)}</span>
                                    </span>
                                    {chosen && <IconCheck size={12} />}
                                  </button>
                                );
                              })}
                              <div className="pop-sep" />
                            </>
                          )}
                          <div className="pop-h">
                            Runtime behind @{PRIMARY_HANDLE}, which answers untagged messages
                          </div>
                          {runtimes.map((rt) => (
                            <div key={rt.id} className="pop-row">
                              <button
                                className={`pop-i${rt.id === currentRuntimeId ? " sel" : ""}`}
                                data-pop-item
                                // onMouseDown preventDefaults to keep the textarea from
                                // blurring on pointer select. That alone is mouse-only —
                                // a keyboard Enter/Space fires `click`, not `mousedown`,
                                // so also handle onClick (guarded so the mouse path, which
                                // already ran on mousedown, doesn't double-fire).
                                onMouseDown={(e) => {
                                  e.preventDefault();
                                  void selectRuntime(rt.id);
                                }}
                                onClick={(e) => {
                                  if (e.detail === 0) void selectRuntime(rt.id);
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === "ArrowRight") {
                                    e.preventDefault();
                                    setModelStep(rt.id);
                                  }
                                }}
                              >
                                <span className="route-glyph"><IconWrench size={11} /></span>
                                <span className="pop-t">
                                  <b>{rt.label || rt.name}</b>
                                  <span>{runtimeLabelWithModel(rt, choiceFor(rt.id))}</span>
                                </span>
                                {rt.id === currentRuntimeId && (
                                  <span
                                    aria-label={`backs @${PRIMARY_HANDLE}`}
                                    style={{ display: "inline-flex", alignItems: "center", gap: 4, color: "var(--ligus-accent-fill)" }}
                                  >
                                    <span style={{ fontSize: 11, fontWeight: 600 }}>@{PRIMARY_HANDLE}</span>
                                    <IconCheck size={12} />
                                  </span>
                                )}
                              </button>
                              <button
                                type="button"
                                className="pop-more"
                                aria-label={`Choose the model for ${rt.label || rt.name}`}
                                title="Choose the model (→)"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => setModelStep(rt.id)}
                              >
                                <IconChevronRight size={12} />
                              </button>
                            </div>
                          ))}
                          {currentRuntime?.provider === "claude-code" && (
                            <div className="pop-n">
                              Claude Code answers with its own tools &amp; permissions, via your Claude
                              subscription.
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* The one Stop: a separate control, not a replacement for Send,
                    so the composer stays usable mid-turn (#101). It also stops a
                    turn of this chat running elsewhere, which the status line
                    shows. */}
                {(busy || Boolean(liveTurn?.live)) && (
                  <button
                    type="button"
                    onClick={() => void handleStop()}
                    className="send"
                    aria-label="Stop generating"
                    data-tip="Stop generating"
                  >
                    <IconStop size={15} />
                  </button>
                )}
                <button
                  onClick={handleSend}
                  disabled={waitingForFounder || (!input.trim() && attachments.length === 0)}
                  className="send"
                  aria-label={waitingForFounder ? "Waiting for the workspace's founder" : busy ? "Queue as next turn" : "Send message"}
                  data-tip={
                    waitingForFounder
                      ? "Waiting for the workspace's founder to sync"
                      : busy
                        ? "Queue as next turn (Enter)"
                        : "Send (Enter)"
                  }
                >
                  <IconSend size={15} />
                </button>
              </div>
            </div>

          </div>
        </div>
      </div>
      {filePicker && (
        <FilePickerModal
          files={filePicker.files}
          onPick={(p) => void insertFileRef(p)}
          onClose={() => setFilePicker(null)}
        />
      )}
    </div>
  );
}

/// From this many turns on, the transcript renders only the turns near the
/// view; a shorter chat renders all of them.
const TRANSCRIPT_WINDOW_FROM = 60;
/// How near the top of the loaded messages (px) the view gets before the page
/// above is asked for: about a screen, so it is usually there before the
/// reader reaches it.
const OLDER_NEAR_TOP_PX = 800;

/// Measured turn heights by message id, kept across chat switches so a chat
/// opened again lays out from real heights. Bounded: dropped when it grows past
/// a few long chats' worth.
const transcriptHeights = new Map<string, number>();
const TRANSCRIPT_HEIGHTS_MAX = 20_000;

function onTranscriptRender(id: string, phase: string, actualMs: number) {
  probeDuration(`${id}:${phase}`, actualMs);
}

function messageKey(m: ChatMessageDto): string {
  return m.id;
}

type TranscriptRowCtx = {
  sessionId: string;
  agentByName: Map<string, WorkspaceAgentDto>;
  selfName: string;
  selfAvatarUrl?: string;
  provenanceFor: (
    runtimeId?: string | null,
    recordedModel?: string | null,
  ) => { via?: string; model?: string; host: "local" | "remote" };
  asksByTurn: Map<string, AskDto[]>;
  routedIds: Set<string>;
  messageById: Map<string, ChatMessageDto>;
  handoffIndex: ReturnType<typeof handoffsByMessage>;
  noteIndex: ReturnType<typeof notesByMessage>;
  lastAssistantId?: string;
  canRegenerate: boolean;
  onReact: (messageId: string, emoji: string) => void;
  onRegenerate: () => void;
  onMessageMenu: (e: React.MouseEvent, messageId: string) => void;
};

/// One stored message in the transcript, with what sits around it: a day
/// divider, decision cards, its route, outcome, hand-offs and notes. Memoized:
/// it re-renders only when its message or the shared context changes.
const TranscriptRow = memo(function TranscriptRow({
  m,
  prevCreatedAt,
  ctx,
}: {
  m: ChatMessageDto;
  prevCreatedAt?: string;
  ctx: TranscriptRowCtx;
}) {
  const { sessionId } = ctx;
  // Day separator when the calendar day changes from the prior turn.
  const showDay = Boolean(m.createdAt) && (prevCreatedAt === undefined || dayKey(m.createdAt) !== dayKey(prevCreatedAt ?? ""));
  const rosterAgent = m.role === "user" || m.role === "system" ? undefined : ctx.agentByName.get(m.author);
  // A workspace-owned agent (empty ownerActorId) is a "shared" turn
  // (neutral tint); a personal agent keeps the cool agent tint and
  // takes its stored avatar colour as the turn accent.
  const shared = Boolean(rosterAgent) && rosterAgent!.ownerActorId.trim() === "";
  const turnColor = safeColorHex(rosterAgent?.avatarColorHex ?? m.authorColorHex) ?? undefined;
  // The mentionable handle for an agent turn: the roster name, else
  // the default agent's "@ligus" (its author is stored as "Ligus").
  const handle =
    m.role === "user" || m.role === "system"
      ? undefined
      : rosterAgent?.name ?? (m.author === PRIMARY_NAME ? PRIMARY_HANDLE : m.author);
  const prov = ctx.provenanceFor(m.runtimeId, m.runtimeLabel);
  // A card the person settled before the reply was posted reads
  // above the reply that reports the answer.
  const turnAsks = placeTurnAsks(ctx.asksByTurn.get(m.id), m);
  return (
    <>
      {showDay && <DaySeparator label={dayLabel(m.createdAt)} />}
      {turnAsks.before.map((a) => <DecisionCard key={a.askId} sessionId={sessionId} ask={a} />)}
      <Bubble
        messageId={m.id}
        sessionId={sessionId}
        role={m.role}
        author={m.author}
        handle={handle}
        responderName={m.role === "assistant" ? m.responderName ?? undefined : undefined}
        responderDevice={m.role === "assistant" ? m.responderDevice ?? undefined : undefined}
        requesterName={m.requesterName ?? undefined}
        requesterIsViewer={m.requesterIsViewer}
        body={m.body}
        createdAt={m.createdAt}
        streaming={m.isStreaming}
        via={prov.via}
        model={m.outcome?.model ?? prov.model}
        host={prov.host}
        shared={shared}
        // Personal agents tint the turn with their own avatar colour;
        // shared/human turns fall back to the theme (warm/muted/cool).
        turnAccent={shared ? undefined : turnColor}
        // Prefer the avatar stamped/resolved on the message; for the local
        // user's own turns, fall back to their freshly-set local avatar so
        // older turns aren't left blank before a re-stamp.
        avatarUrl={m.authorAvatarUrl ?? rosterAgent?.avatarUrl ?? (m.author === ctx.selfName ? ctx.selfAvatarUrl : undefined)}
        colorHex={rosterAgent?.avatarColorHex ?? m.authorColorHex}
        reactions={m.reactions}
        toolCalls={m.toolCalls}
        toolResults={m.toolResults}
        onReact={ctx.onReact}
        onRegenerate={m.id === ctx.lastAssistantId && ctx.canRegenerate ? ctx.onRegenerate : undefined}
        onContextMenu={ctx.onMessageMenu}
      />
      {m.role === "user" && m.route && <TurnRouteRow sessionId={sessionId} messageId={m.id} route={m.route} />}
      {(m.role === "assistant" || m.role === "agent") && <ReplyOutcomeLine outcome={m.outcome} interrupted={m.interrupted} />}
      {ctx.routedIds.has(m.id) && (
        <div role="note" className="py-0.5 pl-11 text-xs text-ink-soft" data-testid="routed-reply">
          Picked automatically · you didn't name anyone
        </div>
      )}
      {m.fanOut ? (
        <WorkerStrip fanOut={m.fanOut} replies={ctx.messageById} />
      ) : (
        ctx.handoffIndex.get(m.id)?.map((card) => <HandoffLine key={card.id} card={card} />)
      )}
      {ctx.noteIndex.get(m.id)?.map((n) => <NoteChatLine key={n.id} mark={n} />)}
      {turnAsks.after.map((a) => <DecisionCard key={a.askId} sessionId={sessionId} ask={a} />)}
    </>
  );
});

/// A centered date divider between turns on different calendar days.
function DaySeparator({ label }: { label: string }) {
  if (!label) return null;
  return (
    <div className="my-2 flex items-center gap-3 px-1 text-ink-soft" aria-label={label}>
      <div className="h-px flex-1" style={{ background: "var(--ligus-line)" }} />
      <span className="text-[11px] font-medium uppercase tracking-wide">{label}</span>
      <div className="h-px flex-1" style={{ background: "var(--ligus-line)" }} />
    </div>
  );
}

/// Does a fenced-code info string look like a workspace-relative file path
/// (as `@file` inserts, e.g. ```` ```src/foo.ts ````) rather than a plain
/// language id (```` ```ts ````)? Heuristic: no spaces, and either a path
/// separator or a `name.ext` shape. This can't tell a real path from a coincidental
/// dotted "language", and it misses extensionless root files (e.g. `Dockerfile`) —
/// acceptable for a click-to-open affordance (a bad path just toasts on open).
function looksLikeFilePath(info: string): boolean {
  const s = info.trim();
  if (!s || /\s/.test(s)) return false;
  return s.includes("/") || /\.[A-Za-z0-9]+$/.test(s);
}

/// Collect file paths referenced as fenced-code info strings in a message body
/// — the `@file` mention shape (and any agent code block labelled with a path).
/// Deduped, order-preserved. A tiny line scanner (not regex) so nested/unclosed
/// fences during streaming don't misparse.
export function extractFileRefs(body: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let fence: string | null = null; // the open fence marker (``` or ~~~ run)
  for (const line of body.split("\n")) {
    const m = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m) continue;
    const marker = m[1][0].repeat(3);
    if (fence) {
      // Inside a fence: a run of the same char closes it; ignore anything else.
      if (m[1][0] === fence[0]) fence = null;
      continue;
    }
    // Opening fence — its info string may name a file.
    fence = marker;
    const info = m[2].trim();
    if (looksLikeFilePath(info) && !seen.has(info)) {
      seen.add(info);
      out.push(info);
    }
  }
  return out;
}

/// Renders a message: markdown text, shared files (issue #118) and device-local
/// path chips. A shared file shows only in the sharer's own signed message,
/// and never fetches or previews anything until asked (`SharedAttachmentCard`).
/// A `[Attached: <path>]` marker becomes a chip only in this person's own
/// messages: a path in someone else's message names a file on their device
/// (or one they'd like this device to open), so it stays text.
function MessageBody({
  body,
  youName,
  youIsMe,
  sessionId,
  messageId,
  streaming = false,
}: {
  body: string;
  youName?: string;
  youIsMe?: boolean;
  sessionId?: string;
  messageId?: string;
  /// Still arriving: the markdown re-parses only its last block per update.
  streaming?: boolean;
}) {
  const { text, paths, attachmentIds } = splitAttachments(body);
  const fileRefs = extractFileRefs(text);
  const attCtx = useContextMenu();
  const files = useQuery({
    queryKey: ["chat", sessionId, "attachments"],
    queryFn: () => listAttachments(sessionId as string),
    enabled: !!sessionId && (paths.length > 0 || attachmentIds.length > 0),
    staleTime: 5_000,
  });
  const ownPaths = new Set(files.data?.ownLocalPaths ?? []);
  const shown = (files.data?.shared ?? []).filter((v) => attachmentIds.includes(v.id) && !!messageId && v.messageIds.includes(messageId));
  const unplaced = attachmentIds.filter((id) => !shown.some((v) => v.id === id));
  const attItems = (path: string): import("@/components/ContextMenu").MenuItemSpec[] => [
    { label: "Open", onClick: () => editorStore.requestOpen(path) },
    { type: "separator" },
    { label: "Copy filename", onClick: () => void navigator.clipboard?.writeText(fileBaseName(path)) },
    { label: "Copy path", onClick: () => void navigator.clipboard?.writeText(path) },
  ];
  const localPaths = paths.filter((p) => ownPaths.has(p));
  const foreignPaths = paths.filter((p) => !ownPaths.has(p));
  return (
    <>
      {text && <Markdown content={text} youName={youName} youIsMe={youIsMe} streaming={streaming} />}
      {fileRefs.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {fileRefs.map((p) => (
            <button
              key={p}
              type="button"
              // Open in Ligus's editor; App's editorStore subscription reveals the
              // code canvas. A path that no longer exists just toasts on open.
              onClick={() => editorStore.requestOpen(p)}
              className="inline-flex items-center gap-1.5 rounded-lg border px-2 py-0.5 font-mono text-xs transition-colors hover:border-[color:var(--ligus-accent-cool)]"
              style={{ borderColor: "var(--ligus-line)", background: "var(--ligus-mist)", color: "var(--ligus-ink)" }}
              data-tip={`Open ${p} in the editor`}
            >
              <span aria-hidden className="text-ink-soft">
                <IconFile size={12} />
              </span>
              <span className="max-w-[16rem] truncate">{p}</span>
            </button>
          ))}
        </div>
      )}
      {(paths.length > 0 || attachmentIds.length > 0) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {localPaths.map((p, i) => (
            <div key={`${p}-${i}`} onContextMenu={(e) => attCtx.open(e, attItems(p))}>
              {isImagePath(p) ? <ImageAttachment path={p} /> : <AttachmentChip path={p} />}
            </div>
          ))}
          {foreignPaths.map((p, i) => (
            <span
              key={`f-${p}-${i}`}
              className="inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs text-ink-soft"
              style={{ borderColor: "var(--ligus-line)" }}
              data-tip="A file on the sender's device; it wasn't shared"
            >
              <IconFile size={13} /> {fileBaseName(p)} (on the sender's device)
            </span>
          ))}
          {sessionId && shown.map((v) => <SharedAttachmentCard key={v.id} sessionId={sessionId} view={v} />)}
          {files.isFetched &&
            unplaced.map((id) => (
              <span key={id} className="inline-flex items-center rounded-lg border px-2 py-1 text-xs text-ink-soft" style={{ borderColor: "var(--ligus-line)" }}>
                An attachment that isn't available
              </span>
            ))}
        </div>
      )}
      {attCtx.menu}
    </>
  );
}

/// A filename chip for a non-image attachment (or an image not available locally).
function AttachmentChip({ path, image }: { path: string; image?: boolean }) {
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs"
      style={{ borderColor: "var(--ligus-line)", background: "var(--ligus-mist)" }}
      data-tip={path}
    >
      <span aria-hidden className="text-ink-soft">
        {image ?? isImagePath(path) ? <IconImage size={13} /> : <IconFile size={13} />}
      </span>
      <span className="max-w-[14rem] truncate">{fileBaseName(path)}</span>
    </span>
  );
}

/// Inline image thumbnail. Loads the local file as a data URL; falls back to a
/// chip if the bytes aren't on this device (e.g. synced from another peer).
function ImageAttachment({ path }: { path: string }) {
  const img = useQuery({
    queryKey: ["image-attachment", path],
    queryFn: () => readImageDataUrl(path),
    staleTime: Infinity,
    retry: false,
  });
  if (img.isError) return <AttachmentChip path={path} image />;
  if (!img.data) {
    return (
      <div
        className="h-32 w-32 animate-pulse rounded-lg border"
        style={{ borderColor: "var(--ligus-line)", background: "var(--ligus-mist)" }}
        data-tip={fileBaseName(path)}
      />
    );
  }
  return (
    <a href={img.data} target="_blank" rel="noreferrer" aria-label={fileBaseName(path)} data-tip={fileBaseName(path)}>
      <img
        src={img.data}
        alt={fileBaseName(path)}
        className="max-h-64 max-w-[min(20rem,100%)] rounded-lg border object-contain"
        style={{ borderColor: "var(--ligus-line)" }}
      />
    </a>
  );
}

function prettyJson(s: string): string {
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
}

/// One turn's tool calls as one quiet line ("Read 3 files, ran 2 commands ·
/// 1 failed") that opens into a row per call; each row opens to its
/// arguments and (matched-by-id) result. `live` while the turn streams: calls
/// without a result are running. Exported for unit testing.
export function ToolCallCards({
  calls,
  results,
  live = false,
}: {
  calls: { id: string; name: string; inputJson: string; serverId: string | null }[];
  results: { callId: string; content: string; isError: boolean }[];
  live?: boolean;
}) {
  const w = summarizeWork(calls, results, live);
  const current = live ? w.steps.filter((s) => s.status === "running").at(-1) : undefined;
  return (
    <details className="work" data-testid="work-summary">
      <summary className="work-h">
        <span className="work-line">
          {w.line}
          {w.failed > 0 && <span className="work-bad"> · {w.failed} failed</span>}
          {current && (
            <span className="work-now">
              {" "}
              · {current.label} {argPreview(current.call.inputJson)}…
            </span>
          )}
        </span>
        <span aria-hidden className="work-chev">
          <IconChevronRight size={11} />
        </span>
      </summary>
      <ol className="work-steps">
        {w.steps.map((s) => {
          const arg = argPreview(s.call.inputJson) || s.call.serverId || "";
          return (
            <li key={s.call.id}>
              <details className="tcall">
                <summary className="tcall-h">
                  <span aria-hidden className={`tcall-st ${s.status}`}>
                    {s.status === "ok" ? "✓" : s.status === "failed" ? "!" : s.status === "running" ? "•" : "·"}
                  </span>
                  <span className="tcall-v">{s.label}</span>
                  {arg && <span className="tcall-a">{arg}</span>}
                  <span className="sr-only">
                    {s.status === "ok" ? "done" : s.status === "failed" ? "failed" : s.status === "running" ? "running" : ""}
                  </span>
                </summary>
                {s.kind !== "other" && <div className="tcall-n">{s.call.name}</div>}
                {s.call.inputJson && <pre className="tcall-o">{prettyJson(s.call.inputJson)}</pre>}
                {s.result && (
                  <pre className={`tcall-o${s.result.isError ? " bad" : ""}`}>
                    {s.result.content.length > 4000 ? `${s.result.content.slice(0, 4000)}…` : s.result.content}
                  </pre>
                )}
              </details>
            </li>
          );
        })}
      </ol>
    </details>
  );
}

const Bubble = memo(function Bubble({
  messageId,
  sessionId,
  role,
  author,
  handle,
  responderName,
  responderDevice,
  requesterName,
  requesterIsViewer = false,
  body,
  createdAt,
  streaming = false,
  via,
  model,
  host,
  shared = false,
  turnAccent,
  avatarUrl,
  colorHex,
  reactions,
  toolCalls,
  toolResults,
  thinking = false,
  onReact,
  onRegenerate,
  onContextMenu,
}: {
  messageId?: string;
  /// The chat, for its shared files.
  sessionId?: string;
  role: string;
  author: string;
  /// The mentionable handle for an agent turn (rendered "@handle"); the human
  /// name (`author`) is shown as-is. Falls back to `author` when absent.
  handle?: string;
  /// For a primary-@ligus turn: whose @ligus answered (shown as "· Alice"), so two
  /// same-named default agents are distinguishable.
  responderName?: string;
  responderDevice?: string;
  /// An agent reply's `@you`: the requester it addresses, shown as
  /// `@<name>`; `requesterIsViewer` marks it as mentioning the viewer.
  requesterName?: string;
  requesterIsViewer?: boolean;
  body: string;
  createdAt?: string;
  streaming?: boolean;
  via?: string;
  model?: string;
  host?: "local" | "remote" | null;
  shared?: boolean;
  turnAccent?: string;
  avatarUrl?: string | null;
  colorHex?: string | null;
  reactions?: { emoji: string; actorId: string; actorDisplayName: string }[];
  toolCalls?: { id: string; name: string; inputJson: string; serverId: string | null }[];
  toolResults?: { callId: string; content: string; isError: boolean }[];
  /// Live-only: the agent is thinking this step (shown as a dim marker while it
  /// streams, before any tool call or text).
  thinking?: boolean;
  onReact?: (messageId: string, emoji: string) => void;
  onRegenerate?: () => void;
  /// Called with this message's id, so one handler serves every bubble.
  onContextMenu?: (e: React.MouseEvent, messageId: string) => void;
}) {
  probeCount(`bubble:${messageId ?? "live"}`);
  // One formatter, one timezone (§F3): relative age in-thread, absolute local
  // time on hover. `relTime`/`absTime` normalize a designator-less timestamp to
  // UTC first, so a stray naive `createdAt` can never render in the wrong zone
  // (which made a reply look ~8h earlier than the message it answered).
  // Show the wall-clock time (e.g. "3:42 PM") as the always-visible timestamp;
  // the full date + relative age are on hover.
  const timeLabel = createdAt ? clockTime(createdAt) : "";
  const timeTitle = createdAt ? `${absTime(createdAt)} (${relTime(createdAt)} ago)` : undefined;
  const isUser = role === "user";
  const isSystem = role === "system";
  const counts = new Map<string, number>();
  for (const r of reactions ?? []) counts.set(r.emoji, (counts.get(r.emoji) ?? 0) + 1);
  const [reactOpen, setReactOpen] = useState(false);
  const reactRef = useRef<HTMLDivElement>(null);
  // Close the emoji picker on outside click or Escape (the trigger button lives
  // inside reactRef, so clicking it still toggles rather than double-firing).
  useEffect(() => {
    if (!reactOpen) return;
    const onDown = (e: MouseEvent) => {
      if (reactRef.current && !reactRef.current.contains(e.target as Node)) setReactOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setReactOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [reactOpen]);

  // The agent's own task list shows as a checklist; its updates aren't work.
  const plan = useMemo(() => latestPlan(toolCalls), [toolCalls]);
  const workCalls = useMemo(() => (toolCalls ?? []).filter((c) => !isPlanCall(c.name)), [toolCalls]);
  const content = streaming ? (
    // Render Markdown progressively while streaming (not raw pre-wrap source), so
    // code fences / lists / headings appear formatted as they arrive instead of
    // popping into shape only when the turn retires. Streaming markdown is split
    // into blocks and only the last (growing) one re-parses per update; partial/
    // unclosed markup (an open ``` fence) renders gracefully. The caret trails.
    <div className="ligus-stream">
      <MessageBody body={body} youName={requesterName} youIsMe={requesterIsViewer} sessionId={sessionId} messageId={messageId} streaming />
      <span className="tt-caret" />
    </div>
  ) : body ? (
    <MessageBody body={body} youName={requesterName} youIsMe={requesterIsViewer} sessionId={sessionId} messageId={messageId} />
  ) : toolCalls && toolCalls.length > 0 ? null : (
    <span className="text-ink-soft">…</span>
  );

  // System messages (summaries, notices) read as centered meta, not a reply.
  if (isSystem) {
    return (
      <div className="tt-system">
        <span className="ln" />
        <span>{body}</span>
        {timeLabel && <span className="text-ink-soft">{timeLabel}</span>}
        <span className="ln" />
      </div>
    );
  }

  // Turn identity is carried by tint + avatar shape, never by side (always
  // left-aligned): warm = human, cool/agent-hue = personal agent, muted =
  // shared workspace agent. A personal agent overrides --turn-accent with its
  // own stored avatar colour; the theme still owns the fill/rail lightness.
  const kindClass = isUser ? "human" : shared ? "shared" : "agent";
  // No `content-visibility` here: a long transcript is windowed (only turns near
  // the view are rendered), and the window measures each turn's real height,
  // which an intrinsic-size placeholder would hide.
  const rowStyle: CSSProperties = {};
  if (!isUser && !shared && turnAccent) {
    (rowStyle as Record<string, string>)["--turn-accent"] = turnAccent;
  }

  return (
    // Left-aligned turn row: a whisper of tint + avatar shape carry identity.
    <div
      className={`group tt ${kindClass}`}
      style={rowStyle}
      onContextMenu={onContextMenu && messageId ? (e) => onContextMenu(e, messageId) : undefined}
      data-message-id={messageId}
      data-author={author}
    >
      <div className="tt-av">
        <Avatar
          name={author}
          url={avatarUrl}
          colorHex={colorHex}
          kind={isUser ? "human" : "agent"}
          host={isUser || host !== "remote" ? undefined : host}
          size={30}
        />
      </div>

      <div className="tt-body">
        <div className="tt-head">
          <span className={isUser ? "tt-name" : "tt-handle"}>
            {isUser ? author : `@${handle ?? author}`}
          </span>
          {(() => {
            // This device is the default: say where only when it's elsewhere.
            const badge = responderDevice === "this" ? null : responderBadge(responderName, responderDevice);
            return badge && (
              <span className="tt-meta" data-tip={badge.title}>
                · {badge.label}
              </span>
            );
          })()}
          {shared && (
            <span className="tt-badge">
              <IconUsers size={10} /> workspace
            </span>
          )}
          {!isUser && (via || model) && (
            <span className="tt-meta" data-tip={via && model ? `${via} · ${model}` : undefined}>
              · {via ?? model}
            </span>
          )}
          {streaming && (
            <span className="tt-tag live" aria-label="generating">
              <i />
              <i />
              <i />
              generating
            </span>
          )}
          {timeLabel && <span className="tt-time" data-tip={timeTitle}>· {timeLabel}</span>}
        </div>

        {workCalls.length > 0 && <ToolCallCards calls={workCalls} results={toolResults ?? []} live={!!streaming} />}
        {plan && <TaskChecklist items={plan} live={!!streaming} />}
        <div className="tt-text">
          {content}
          {thinking && (!toolCalls || toolCalls.length === 0) && !body && (
            <div className="tcall-h" style={{ opacity: 0.6 }} aria-label="thinking">
              <span aria-hidden>💭</span>
              <span className="tcall-n">thinking…</span>
            </div>
          )}
        </div>

        {/* Persisted reactions stay visible; the copy / regenerate / react-picker
            row only appears on hover. */}
        <div className="tt-actions">
          {[...counts.entries()].map(([emoji, n]) => (
            <button key={emoji} onClick={() => onReact?.(messageId!, emoji)} className="react">
              {emoji} <span>{n}</span>
            </button>
          ))}
          <div className="flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
            {!streaming && body && <CopyAction body={body} />}
            {!streaming && onRegenerate && (
              <IconAction title="Regenerate" onClick={() => void onRegenerate()}>
                <IconRegenerate />
              </IconAction>
            )}
            {onReact && messageId && (
              <div className="relative" ref={reactRef}>
                <IconAction title="Add reaction" onClick={() => setReactOpen((o) => !o)}>
                  <IconSmile />
                </IconAction>
                {reactOpen && (
                  <EmojiPicker
                    onPick={(emoji) => {
                      onReact(messageId, emoji);
                      setReactOpen(false);
                    }}
                  />
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

/// Fuzzy-searchable workspace file picker for @file — replaces typing an exact
/// relative path from memory. Substring filter, keyboard-navigable.
function FilePickerModal({
  files,
  onPick,
  onClose,
}: {
  files: string[];
  onPick: (path: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const q = query.trim().toLowerCase();
  const filtered = q ? files.filter((f) => f.toLowerCase().includes(q)).slice(0, 200) : files.slice(0, 200);
  useEffect(() => {
    setActive(0);
  }, [query]);
  return (
    <Modal
      onClose={onClose}
      overlayClassName="z-[900] flex items-start justify-center pt-[12vh]"
      overlayStyle={{ background: "color-mix(in srgb, var(--ligus-ink) 45%, transparent)" }}
      panelClassName="w-full max-w-lg overflow-hidden rounded-2xl border shadow-2xl"
      panelStyle={{ borderColor: "var(--ligus-line)", background: "var(--ligus-panel)", color: "var(--ligus-ink)" }}
    >
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search workspace files…"
        className="w-full border-b bg-transparent px-4 py-3 text-base outline-none"
        style={{ borderColor: "var(--ligus-line)" }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, filtered.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (filtered[active]) onPick(filtered[active]);
          }
        }}
      />
      <div className="max-h-[50vh] overflow-y-auto py-1">
        {filtered.length === 0 && <div className="px-4 py-6 text-center text-sm text-ink-soft">No files match.</div>}
        {filtered.map((f, i) => (
          <button
            key={f}
            onMouseEnter={() => setActive(i)}
            onClick={() => onPick(f)}
            className="block w-full truncate px-4 py-2 text-left font-mono text-sm"
            style={{ background: i === active ? "var(--ligus-mist)" : "transparent" }}
          >
            {f}
          </button>
        ))}
      </div>
    </Modal>
  );
}

/// Copy-message action with transient "copied" feedback (icon flips to a
/// check) — a silent clipboard write left users unsure it worked.
function CopyAction({ body }: { body: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span style={copied ? { color: "var(--ligus-success-ink)" } : undefined}>
      <IconAction
        title={copied ? "Copied" : "Copy"}
        onClick={() => {
          void navigator.clipboard.writeText(body);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <IconCheck /> : <IconCopy />}
      </IconAction>
    </span>
  );
}

/// Compact ghost icon-button for the hover action row under a message.
function IconAction({
  title,
  onClick,
  children,
}: {
  title: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      data-tip={title}
      aria-label={title}
      className="flex h-6 w-6 items-center justify-center rounded-md text-ink-soft transition-all hover:text-ink"
      onMouseEnter={(e) => (e.currentTarget.style.background = "var(--ligus-mist)")}
      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
    >
      {children}
    </button>
  );
}
