import { describe, expect, it } from "vitest";

import { beeperSyncAccountError, resolveBeeperUrl } from "./beeper-config";

describe("resolveBeeperUrl", () => {
  it("refuses to run when BEEPER_URL is unset or blank", () => {
    expect(() => resolveBeeperUrl(undefined)).toThrow("Set BEEPER_URL");
    expect(() => resolveBeeperUrl("  ")).toThrow("Set BEEPER_URL");
  });

  it("uses and normalizes a configured BEEPER_URL", () => {
    expect(resolveBeeperUrl(" https://beeper.example/v1/ ")).toBe(
      "https://beeper.example/v1",
    );
  });
});

describe("beeperSyncAccountError", () => {
  it("refuses the iMessage bridge by network", () => {
    expect(beeperSyncAccountError({ accountID: "sh-imessage", network: "iMessage" })).toMatch(
      /refusing to mirror Apple Messages account "sh-imessage"/,
    );
  });

  it("refuses the BlueBubbles bridge whose network is unset", () => {
    expect(beeperSyncAccountError({ accountID: "sh-bluebubbles", network: null })).toMatch(
      /"sh-bluebubbles"/,
    );
  });

  it("allows WhatsApp", () => {
    expect(beeperSyncAccountError({ accountID: "whatsapp", network: "WhatsApp" })).toBeNull();
  });
});
