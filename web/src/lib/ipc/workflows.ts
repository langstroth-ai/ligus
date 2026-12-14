import { invoke } from "@tauri-apps/api/core";
import { type UnlistenFn, listen } from "@tauri-apps/api/event";
import type { WorkflowDefinitionDto } from "@/bindings/WorkflowDefinitionDto";
import type { WorkflowRunDto } from "@/bindings/WorkflowRunDto";
import type { WorkflowRunEvent } from "@/bindings/WorkflowRunEvent";

// --- Agentic workflows -------------------------------------------------------

export type { WorkflowDefinitionDto } from "@/bindings/WorkflowDefinitionDto";
export type { WorkflowNodeDto } from "@/bindings/WorkflowNodeDto";
export type { WorkflowRunDto } from "@/bindings/WorkflowRunDto";
export type { WorkflowNodeRunDto } from "@/bindings/WorkflowNodeRunDto";

export const listWorkflows = (sessionId: string) =>
  invoke<WorkflowDefinitionDto[]>("list_workflows", { sessionId });

export const removeWorkflow = (sessionId: string, workflowId: string) =>
  invoke<void>("remove_workflow", { sessionId, workflowId });

/// Pause (`enabled: false`) or resume a workflow. A paused workflow stays
/// listed but can't start a run.
export const setWorkflowEnabled = (sessionId: string, workflowId: string, enabled: boolean) =>
  invoke<void>("set_workflow_enabled", { sessionId, workflowId, enabled });

/// The chat message for "Ask an agent to change this": the request plus the
/// current definition, marked so the agent's answer is filed as a revision.
/// Send it with `sendMessage`.
export const workflowChangeRequest = (sessionId: string, workflowId: string, request: string) =>
  invoke<string>("workflow_change_request", { sessionId, workflowId, request });

export const listWorkflowRuns = (sessionId: string) =>
  invoke<WorkflowRunDto[]>("list_workflow_runs", { sessionId });

/// Start a run; resolves to the run id. Stage turns stream into the chat.
export const startWorkflowRun = (sessionId: string, workflowId: string, input: string) =>
  invoke<string>("start_workflow_run", { sessionId, workflowId, input });

export const cancelWorkflowRun = (sessionId: string, runId: string) =>
  invoke<void>("cancel_workflow_run", { sessionId, runId });

/// Restart an interrupted run (e.g. after an app restart mid-run).
export const resumeWorkflowRun = (sessionId: string, runId: string) =>
  invoke<void>("resume_workflow_run", { sessionId, runId });

/// Hand a run this device drives to another online device (planned handover).
/// Resolves to the successor's device id.
export const handOverWorkflowRun = (sessionId: string, runId: string, successor?: string) =>
  invoke<string>("hand_over_workflow_run", { sessionId, runId, successor: successor ?? null });

/// Fires whenever a workflow run's persisted state changes.
export const onWorkflowRun = (
  cb: (e: WorkflowRunEvent) => void,
): Promise<UnlistenFn> =>
  listen<WorkflowRunEvent>("workflow://run", (evt) => cb(evt.payload));
