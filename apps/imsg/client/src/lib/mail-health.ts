import type { ExecutorStatus } from "./presence-api";

/** Gmail backstop runs every 5 minutes; 30 minutes without a sync heartbeat means sync stalled. */
export const STALE_MAIL_SYNC_MS = 30 * 60_000;

const grantEnded = (reconnectBy: number | undefined, now: number): boolean =>
  reconnectBy !== undefined && reconnectBy <= now;

export interface MailHealthAccount {
  readonly _id: string;
  readonly platform: string;
  readonly label: string;
  readonly connected: boolean;
  readonly health: "ok" | "needsAttention" | "disconnected";
  readonly gmailApp?: "workspace" | "personal";
  readonly reconnectBy?: number;
}

export interface MailHealthIssue {
  readonly accountId: string;
  readonly name: "AUF" | "Personal";
  readonly label: string;
  readonly personal: boolean;
  readonly severity: "error" | "warning";
  readonly status: string;
  readonly canReconnect: boolean;
  readonly gmailApp?: "workspace" | "personal";
}

export function formatSyncSilence(ageMs: number): string {
  const minutes = Math.max(1, Math.floor(ageMs / 60_000));
  if (minutes < 60) return `Last synced ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `Last synced ${hours}h ago`;
  return `Last synced ${Math.floor(hours / 24)}d ago`;
}

/**
 * Evaluates one Gmail account and its optional executor status.
 * Returns null when healthy or when a newly connected mailbox has not posted its first heartbeat yet.
 */
export function mailAccountIssue(
  account: MailHealthAccount | undefined,
  executorStatus: ExecutorStatus | null | undefined,
  now: number,
): MailHealthIssue | null {
  if (!account || account.platform !== "gmail") return null;
  const personal = account.gmailApp === "personal";
  const base = {
    accountId: account._id,
    name: personal ? ("Personal" as const) : ("AUF" as const),
    label: account.label,
    personal,
    ...(account.gmailApp ? { gmailApp: account.gmailApp } : {}),
  };

  if (!account.connected) {
    return { ...base, severity: "error", status: "Disconnected", canReconnect: true };
  }
  if (grantEnded(account.reconnectBy, now)) {
    return { ...base, severity: "error", status: "Reconnect required", canReconnect: true };
  }
  if (account.health !== "ok") {
    return { ...base, severity: "error", status: "Needs reconnect", canReconnect: true };
  }
  if (executorStatus === null || executorStatus === undefined) {
    return null;
  }
  if (!executorStatus.connected) {
    return { ...base, severity: "warning", status: "Sync paused", canReconnect: true };
  }
  const silenceMs = now - executorStatus.lastSeenAt;
  if (silenceMs > STALE_MAIL_SYNC_MS) {
    return { ...base, severity: "warning", status: formatSyncSilence(silenceMs), canReconnect: false };
  }
  return null;
}
