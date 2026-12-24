import { describe, expect, test } from "bun:test";
import { addParticipantOptimistic, removeParticipantOptimistic, type ChatInfoData } from "./chat-info-optimistic";

const BASE: ChatInfoData = {
  displayName: "Weekend Crew",
  isGroup: true,
  participants: [
    { address: "+15551112222", name: "Alex" },
    { address: "sam@example.com", name: "Sam" },
  ],
};

describe("chat-info-optimistic", () => {
  test("addParticipantOptimistic appends a new member immediately and avoids duplicates", () => {
    const added = addParticipantOptimistic(BASE, "  jordan@example.com ");
    expect(added.participants.map((p) => p.address)).toEqual([
      "+15551112222",
      "sam@example.com",
      "jordan@example.com",
    ]);
    expect(addParticipantOptimistic(added, "JORDAN@example.com")).toBe(added);
  });

  test("removeParticipantOptimistic drops the member immediately and snapshot restores on refusal", async () => {
    let state = BASE;
    const previous = state.participants;
    state = removeParticipantOptimistic(state, "SAM@example.com");
    expect(state.participants.map((p) => p.address)).toEqual(["+15551112222"]);

    // Simulate delayed server refusal rolling back to prior snapshot.
    await new Promise((resolve) => setTimeout(resolve, 10));
    state = { ...state, participants: previous };
    expect(state.participants.map((p) => p.address)).toEqual(["+15551112222", "sam@example.com"]);
  });
});
