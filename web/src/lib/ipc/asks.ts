import { invoke } from "@tauri-apps/api/core";

/// Who a decision card is put to.
export type AskAudienceDto = {
  kind: "people" | "room";
  memberIds?: string[];
  /// The named people's roster names, in order.
  names?: string[];
  minRole?: "contributor" | "admin" | "owner" | null;
};

/// What answering a grant card lets the host do (written only by the host).
export type AskEffectDto = {
  kind: "permission" | "secret" | string;
  tool: string;
  /// The agent's own description (unverified; shown as "… describes it as").
  title: string;
  /// The call's own content, verbatim: the command, the files and content.
  detail: string;
  cwd: string;
  hostDeviceId?: string | null;
  hostLabel: string;
  /// An answer needs the person's passkey.
  presenceRequired: boolean;
  standing: boolean;
  /// Too large to review on a card: Deny only.
  tooLarge: boolean;
  /// An access card's grant, in Ligus's words (never the agent's).
  access?: AccessViewDto | null;
};

/// One thing an access card grants, as Ligus words it.
export type AccessItemDto = {
  kind: "host" | "preset" | "web" | "github" | "mcp" | "shell" | "path" | string;
  /// "Reach www.amazon.com (site: amazon.com)".
  line: string;
  /// A host (punycode) and its registrable domain, which the card emphasizes.
  host?: string | null;
  site?: string | null;
  /// The agent found the host itself; the person didn't link it.
  agentFound: boolean;
  risks?: string[];
};

/// What an access card grants.
export type AccessViewDto = {
  items: AccessItemDto[];
  /// "This chat: @coder's turns you start here, on Ana's mbp, for 7 days".
  chatScope: string;
  chatDays: number;
  /// The viewer is an Admin or Owner: the card links to Settings, where
  /// workspace-wide access is set (never on the card itself).
  workspaceLink?: boolean;
};

export type AskOriginDto = { via: "subagent" | "chat" | "outside" | string; label: string; chatId?: string | null; runtime: string };

export type AskVoteDto = { memberId: string; name: string; deviceId?: string | null; atMs: number };

/// An agent's question in a chat, as the decision card draws it (the same
/// card every surface builds: ligus_runtime::ask_view).
export type AskDto = {
  askId: string;
  chatId: string;
  /// The asking turn (its reply message): the card sits there.
  turnId?: string | null;
  agentName: string;
  kind: "question" | "permission" | "secret" | "access";
  /// 2 for a card with the 0.4 rules, 0 for an older ligus_ask_human one.
  v: number;
  /// The agent's words, cleaned, plain text (never Markdown).
  question: string;
  options: string[];
  allowText: boolean;
  audience: AskAudienceDto;
  quorum: number;
  /// This person may answer it.
  eligible: boolean;
  effect?: AskEffectDto | null;
  origin?: AskOriginDto | null;
  tally: number[];
  expiresAtMs: number;
  open: boolean;
  /// Open and not expired: the buttons show.
  live: boolean;
  declined: boolean;
  answer?: string | null;
  answerText?: string | null;
  answeredBy: AskVoteDto[];
  olderAnswerUncounted: boolean;
  /// Posted by someone other than the agent or its host: theirs, never a grant.
  postedBy?: string | null;
  atMs: number;
  /// An access card that was allowed: for this turn or this chat.
  granted?: "turn" | "chat" | null;
  /// Who revoked an access grant, and when.
  revokedBy?: AskVoteDto | null;
};

/// One access grant (Settings → Guards → Access you've given agents).
export type AccessGrantDto = {
  workspaceId: string;
  chatId: string;
  chatTitle: string;
  grantId: string;
  agentName: string;
  scope: "turn" | "chat";
  items: string[];
  grantorId: string;
  grantorName: string;
  hostDeviceId: string;
  givenAtMs: number;
  expiresAtMs: number;
  inForce: boolean;
  ended?: string | null;
  /// This device applies it (it runs the agent).
  heldHere: boolean;
  /// You allowed it.
  mine: boolean;
};

/// Access-card grants you gave, and the ones this device applies.
export const listAccessGrants = (workspaceId?: string | null) => invoke<AccessGrantDto[]>("list_access_grants", { workspaceId: workspaceId ?? null });
/// Take back a grant you gave, everywhere (a signed answer).
export const revokeAccessGrant = (sessionId: string, grantId: string) => invoke<void>("revoke_access_grant", { sessionId, grantId });
/// Stop applying a grant on this device (writes nothing).
export const dropAccessGrant = (workspaceId: string, grantId: string) => invoke<void>("drop_access_grant", { workspaceId, grantId });
/// "Accept access grants from people using my agents" (this device only).
export const getAcceptAccessGrants = () => invoke<boolean>("get_accept_access_grants");
export const setAcceptAccessGrants = (enabled: boolean) => invoke<void>("set_accept_access_grants", { enabled });

/// The agents' questions in a chat, newest first.
export const listAsks = (sessionId: string) => invoke<AskDto[]>("list_asks", { sessionId });

/// What a person picked on a card.
export type AskChoice = { optionIndex?: number | null; text?: string; decline?: boolean };

/// Answer a card: an option, free text where allowed, or Not now. The answer
/// is bound to the signed question this device holds; a grant that needs it
/// asks for your passkey first.
export const answerAsk = (sessionId: string, askId: string, choice: AskChoice) =>
  invoke<void>("answer_ask", {
    sessionId,
    askId,
    optionIndex: choice.optionIndex ?? null,
    text: choice.text ?? null,
    decline: choice.decline ?? null,
  });
