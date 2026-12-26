import { describe, expect, test } from "bun:test";
import { formatSyncSilence, mailAccountIssue, STALE_MAIL_SYNC_MS, type MailHealthAccount } from "./mail-health";

const NOW = Date.UTC(2026, 11, 24, 15, 0);

const auf: MailHealthAccount = {
  _id: "account-gmail",
  platform: "gmail",
  label: "milad@auf.test",
  connected: true,
  health: "ok",
  gmailApp: "workspace",
};

const personal: MailHealthAccount = {
  _id: "account-gmail-personal",
  platform: "gmail",
  label: "milad@personal.test",
  connected: true,
  health: "ok",
  gmailApp: "personal",
};

const fresh = { key: "gmail:account-gmail", connected: true, lastSeenAt: NOW - 5 * 60_000, capabilities: { executor: "gmail" as const } };

describe("mailAccountIssue", () => {
  test("returns null for healthy mailboxes and brand-new mailboxes with no heartbeat yet", () => {
    expect(mailAccountIssue(auf, fresh, NOW)).toBeNull();
    expect(mailAccountIssue(auf, null, NOW)).toBeNull();
    expect(mailAccountIssue(auf, undefined, NOW)).toBeNull();
    expect(mailAccountIssue(undefined, fresh, NOW)).toBeNull();
  });

  test("flags disconnected, needsAttention, and expired personal grant as error with reconnect", () => {
    expect(mailAccountIssue({ ...auf, connected: false }, fresh, NOW)).toMatchObject({
      name: "AUF", severity: "error", status: "Disconnected", canReconnect: true,
    });
    expect(mailAccountIssue({ ...auf, health: "needsAttention" }, fresh, NOW)).toMatchObject({
      name: "AUF", severity: "error", status: "Needs reconnect", canReconnect: true,
    });
    expect(mailAccountIssue({ ...personal, reconnectBy: NOW - 1000 }, fresh, NOW)).toMatchObject({
      name: "Personal", personal: true, severity: "error", status: "Reconnect required", canReconnect: true,
    });
  });

  test("flags silent or paused mailbox as warning without flashing inside the 30-minute window", () => {
    expect(mailAccountIssue(auf, { ...fresh, lastSeenAt: NOW - STALE_MAIL_SYNC_MS }, NOW)).toBeNull();
    expect(mailAccountIssue(auf, { ...fresh, lastSeenAt: NOW - STALE_MAIL_SYNC_MS - 60_000 }, NOW)).toMatchObject({
      name: "AUF", severity: "warning", status: "Last synced 31m ago", canReconnect: false,
    });
    expect(mailAccountIssue(auf, { ...fresh, connected: false }, NOW)).toMatchObject({
      name: "AUF", severity: "warning", status: "Sync paused", canReconnect: true,
    });
  });
});

describe("formatSyncSilence", () => {
  test("formats minutes, hours, and days cleanly", () => {
    expect(formatSyncSilence(45 * 60_000)).toBe("Last synced 45m ago");
    expect(formatSyncSilence(3 * 60 * 60_000)).toBe("Last synced 3h ago");
    expect(formatSyncSilence(4 * 24 * 60 * 60_000)).toBe("Last synced 4d ago");
  });
});
