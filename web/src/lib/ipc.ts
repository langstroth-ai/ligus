// Typed wrappers around the Tauri IPC commands/events. Each corresponds to a
// `#[tauri::command]` (or emitted event) in `app`, typed with the ts-rs
// bindings generated from `ligus-proto`. This is the single seam the frontend
// uses to reach the Rust backend.
//
// The wrappers live in per-domain modules under ./ipc/; this file re-exports
// them all so `@/lib/ipc` stays the one import path (tests mock it whole).

export type { ChatSummaryDto } from "@/bindings/ChatSummaryDto";
export type { ChannelDto } from "@/bindings/ChannelDto";
export type { ChatSessionDto } from "@/bindings/ChatSessionDto";
export type { ChatMessageDto } from "@/bindings/ChatMessageDto";
export type { GitFileDiffDto } from "@/bindings/GitFileDiffDto";
export type { AppSettingsDto } from "@/bindings/AppSettingsDto";
export type { WorkspaceAgentDto } from "@/bindings/WorkspaceAgentDto";
export type { SkillDto } from "@/bindings/SkillDto";
export type { McpServerDto } from "@/bindings/McpServerDto";
export type { DetectedMcpDto } from "@/bindings/DetectedMcpDto";
export type { ProposalDto } from "@/bindings/ProposalDto";
export type { ApplyRequestDto } from "@/bindings/ApplyRequestDto";
export type { ImplementPreviewDto } from "@/bindings/ImplementPreviewDto";
export type { ReactionDto } from "@/bindings/ReactionDto";
export type { WorkspaceMemberDto } from "@/bindings/WorkspaceMemberDto";
export type { VaultSourceDto } from "@/bindings/VaultSourceDto";
export type { RuntimeSummaryDto } from "@/bindings/RuntimeSummaryDto";
export type { ContextTelemetryDto } from "@/bindings/ContextTelemetryDto";

export * from "./ipc/chats";
export * from "./ipc/linkDevice";
export * from "./ipc/runtimes";
export * from "./ipc/presence";
export * from "./ipc/files";
export * from "./ipc/attachments";
export * from "./ipc/app";
export * from "./ipc/providers";
export * from "./ipc/members";
export * from "./ipc/people";
export * from "./ipc/agents";
export * from "./ipc/proposals";
export * from "./ipc/devices";
export * from "./ipc/workspaces";
export * from "./ipc/approvals";
export * from "./ipc/asks";
export * from "./ipc/workflows";
export * from "./ipc/guards";
export * from "./ipc/editor";
export * from "./ipc/security";
export * from "./ipc/repos";
export * from "./ipc/setup";
