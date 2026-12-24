import { describe, expect, test } from "bun:test";
import type { ScheduledMessageStatus } from "@shared/types";
import {
  applyPendingScheduledEdits,
  getPendingScheduledEdits,
  pendScheduledEdit,
  resetPendingScheduledEditsForTests,
  retirePendingScheduledEdits,
  type PendingScheduledEdits,
} from "./pending-scheduled-edits";

const row = (id: string, status: ScheduledMessageStatus = "pending", extra: { text?: string; sendAt?: number; error?: string } = {}) =>
  ({ _id: id, status, text: "Before", sendAt: 1_000, ...extra });

describe("pending scheduled edits", () => {
  test("applies edited text and time immediately and clears failed status", () => {
    const rows = [row("a", "failed", { text: "Old", sendAt: 1_000, error: "Network" }), row("b")];
    const edits: PendingScheduledEdits = new Map([["a", { text: "Updated", sendAt: 2_000, confirmed: false }]]);
    const shown = applyPendingScheduledEdits(rows, edits);
    expect(shown[0]).toEqual({ _id: "a", status: "pending", text: "Updated", sendAt: 2_000, error: undefined });
    expect(shown[1]).toBe(rows[1]);
    expect(applyPendingScheduledEdits(rows, new Map())).toBe(rows);
  });

  test("retires confirmed edits only once the mirror reflects the new text and time, and rolls back on refusal", () => {
    resetPendingScheduledEditsForTests();
    const unconfirmed: PendingScheduledEdits = new Map([["a", { text: "New", sendAt: 2_000, confirmed: false }]]);
    expect(retirePendingScheduledEdits(unconfirmed, [row("a", "pending", { text: "New", sendAt: 2_000 })])).toBe(unconfirmed);

    const confirmed: PendingScheduledEdits = new Map([["a", { text: "New", sendAt: 2_000, confirmed: true }]]);
    expect(retirePendingScheduledEdits(confirmed, [row("a", "pending", { text: "Old", sendAt: 1_000 })])).toBe(confirmed);
    expect(retirePendingScheduledEdits(confirmed, [row("a", "pending", { text: "New", sendAt: 2_000 })]).size).toBe(0);
    expect(retirePendingScheduledEdits(confirmed, []).size).toBe(0);

    const handle = pendScheduledEdit("a", { text: "Draft", sendAt: 3_000 });
    handle.rollback();
    expect(applyPendingScheduledEdits([row("a")], getPendingScheduledEdits())).toEqual([row("a")]);
  });

  test("chained edit rollback restores the prior confirmed edit instead of wiping to stale mirror text", () => {
    resetPendingScheduledEditsForTests();
    const mirror = [row("a", "pending", { text: "Doors at 8", sendAt: 1_000 })];

    // First edit confirms before the mirror catches up.
    const first = pendScheduledEdit("a", { text: "Doors at 9", sendAt: 2_000 });
    first.confirm();
    expect(applyPendingScheduledEdits(mirror, getPendingScheduledEdits())[0]?.text).toBe("Doors at 9");

    // Second edit is refused and rolls back -> must restore "Doors at 9", not revert to "Doors at 8".
    const second = pendScheduledEdit("a", { text: "Should roll back", sendAt: 3_000 });
    expect(applyPendingScheduledEdits(mirror, getPendingScheduledEdits())[0]?.text).toBe("Should roll back");
    second.rollback();

    const restored = applyPendingScheduledEdits(mirror, getPendingScheduledEdits())[0];
    expect(restored?.text).toBe("Doors at 9");
    expect(restored?.sendAt).toBe(2_000);
    expect(getPendingScheduledEdits().get("a")?.confirmed).toBe(true);
  });
});
