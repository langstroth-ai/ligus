// Local mode (security off) on the web side: whether the shown workspace is
// in it, and the "Turn on security first" gate for what lets someone or
// something else in. The gate's UI lives in components/SecurityGate.tsx.

import { useQuery } from "@tanstack/react-query";
import { securityStatus } from "@/lib/ipc";

export {
  GATE_ACTION_TEXT,
  GATE_TITLE,
  SecurityGated,
  gateBody,
  inLocalMode,
  useSecurityGate,
  useSecurityOffFallback,
  type GateAction,
} from "@/components/SecurityGate";

/// The query every Security surface shares (Settings → Passkeys & keys too).
export const SECURITY_STATUS_KEY = ["security-status"] as const;

/// Whether the shown workspace is in local mode: one person on this computer,
/// no passkey. Copy that says "asks for your passkey" reads "asks you to
/// confirm" then, and nothing nags about a passkey.
export function useLocalMode(): boolean {
  const q = useQuery({ queryKey: SECURITY_STATUS_KEY, queryFn: securityStatus, staleTime: 30_000, retry: false });
  return q.data?.localMode === true;
}
