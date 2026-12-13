import { invoke } from "@tauri-apps/api/core";

export const setWorkspaceRoot = (path: string) =>
  invoke<void>("set_workspace_root", { path });

export const addWorkspaceToList = (path: string) =>
  invoke<string[]>("add_workspace_to_list", { path });

export const pickWorkspaceFolder = () =>
  invoke<string | null>("pick_workspace_folder");

/// Read a workspace file (relative to the workspace root) to reference into a
/// chat. Path-safe + size-capped on the backend.
export const readWorkspaceFile = (path: string) =>
  invoke<string>("read_workspace_file", { path });

/// Repo-relative file paths in the workspace (git-tracked + untracked-not-ignored,
/// capped) for the @file picker's fuzzy search.
export const listWorkspaceFiles = () => invoke<string[]>("list_workspace_files");

/// Export a chat transcript to a Markdown file via a save dialog. Resolves to
/// the written path, or null if the user cancelled.
export const exportChat = (sessionId: string) =>
  invoke<string | null>("export_chat", { sessionId });
