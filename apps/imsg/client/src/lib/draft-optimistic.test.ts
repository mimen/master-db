import { describe, expect, test } from "bun:test";
import { getFunctionName, type FunctionReturnType } from "convex/server";
import type { ConversationId } from "@shared/types";
import type { GenericId } from "convex/values";

import type { commaApi } from "./convex-api";
import { optimisticDraft } from "./draft-optimistic";

type Draft = NonNullable<FunctionReturnType<typeof commaApi.getDraft>>;
type DraftList = FunctionReturnType<typeof commaApi.listDrafts>;

const CONV = "conv-1" as ConversationId;
const OTHER = "conv-2" as ConversationId;
const FILE_A = "storage-a" as GenericId<"_storage">;
const FILE_B = "storage-b" as GenericId<"_storage">;

function makeDraft(overrides: Partial<Draft> = {}): Draft {
  return {
    _id: "draft-1" as Draft["_id"],
    _creationTime: 100,
    conversationId: CONV,
    text: "hello",
    updatedAt: 100,
    source: "user",
    attachments: [
      { storageId: FILE_A, filename: "a.png", mimeType: "image/png", size: 10, url: "https://example.test/a.png" },
      { storageId: FILE_B, filename: "b.png", mimeType: "image/png", size: 20, url: "https://example.test/b.png" },
    ],
    ...overrides,
  };
}

function makeHarness(initialDraft: Draft | null, initialList: DraftList) {
  let committedDraft = initialDraft;
  let committedList = initialList;
  let shownDraft = initialDraft;
  let shownList = initialList;

  type Ref = Parameters<typeof getFunctionName>[0];
  const store = {
    getQuery: (ref: Ref) => {
      const name = getFunctionName(ref);
      if (name === "comma/queries:getDraft") return shownDraft;
      if (name === "comma/queries:listDrafts") return shownList;
      return undefined;
    },
    setQuery: (ref: Ref, _args: unknown, value: unknown) => {
      const name = getFunctionName(ref);
      if (name === "comma/queries:getDraft") shownDraft = value as Draft | null;
      if (name === "comma/queries:listDrafts") shownList = value as DraftList;
    },
  };

  async function run<Args>(update: (s: never, a: Args) => void, args: Args, shouldFail: boolean): Promise<void> {
    let finish!: { resolve: () => void; reject: (err: Error) => void };
    const promise = new Promise<void>((resolve, reject) => { finish = { resolve, reject }; });
    update(store as never, args);
    const pending = promise.then(
      () => { committedDraft = shownDraft; committedList = shownList; },
      (err) => { shownDraft = committedDraft; shownList = committedList; throw err; },
    );
    if (shouldFail) finish.reject(new Error("refused"));
    else finish.resolve();
    await pending;
  }

  return {
    get draft() { return shownDraft; },
    get list() { return shownList; },
    store,
    run,
  };
}

describe("optimisticDraft", () => {
  test("save draws the composer's text over the stored draft, and rolls back on refusal", async () => {
    const typed = makeHarness(makeDraft(), []);
    optimisticDraft.save(typed.store as never, { conversationId: CONV, text: "hello there" });
    expect(typed.draft).toEqual(makeDraft({ text: "hello there" }));

    const refused = makeHarness(makeDraft(), []);
    await expect(refused.run(optimisticDraft.save, { conversationId: CONV, text: "" }, true)).rejects.toThrow("refused");
    expect(refused.draft).toEqual(makeDraft());
  });

  test("saving an empty composer removes the draft, unless files are still attached", () => {
    const text = makeHarness(makeDraft({ attachments: undefined }), []);
    optimisticDraft.save(text.store as never, { conversationId: CONV, text: "" });
    expect(text.draft).toBeNull();

    const files = makeHarness(makeDraft(), []);
    optimisticDraft.save(files.store as never, { conversationId: CONV, text: "" });
    expect(files.draft).toEqual(makeDraft({ text: "" }));

    const none = makeHarness(null, []);
    optimisticDraft.save(none.store as never, { conversationId: CONV, text: "first words" });
    expect(none.draft).toBeNull();
  });

  test("removeAttachment drops the attachment immediately while delayed and rolls back on refusal", async () => {
    const h = makeHarness(makeDraft(), [{ conversationId: CONV, text: "hello", source: "user", updatedAt: 100, attachmentCount: 2 }]);
    optimisticDraft.removeAttachment(h.store as never, { conversationId: CONV, storageId: FILE_A });
    expect(h.draft?.attachments?.map((a) => a.storageId)).toEqual([FILE_B]);

    // Refusal restores the original attachment list.
    const h2 = makeHarness(makeDraft(), [{ conversationId: CONV, text: "hello", source: "user", updatedAt: 100, attachmentCount: 2 }]);
    await expect(h2.run(optimisticDraft.removeAttachment, { conversationId: CONV, storageId: FILE_A }, true)).rejects.toThrow("refused");
    expect(h2.draft?.attachments?.map((a) => a.storageId)).toEqual([FILE_A, FILE_B]);
  });

  test("removeAttachment deletes an attachment-only draft once its last attachment is removed", () => {
    const h = makeHarness(
      makeDraft({ text: "", attachments: [makeDraft().attachments![0]!] }),
      [{ conversationId: CONV, text: "", source: "user", updatedAt: 100, attachmentCount: 1 }],
    );
    optimisticDraft.removeAttachment(h.store as never, { conversationId: CONV, storageId: FILE_A });
    expect(h.draft).toBeNull();
    expect(h.list).toEqual([]);
  });

  test("clear removes the draft from getDraft and listDrafts immediately and rolls back on refusal", async () => {
    const initialList: DraftList = [
      { conversationId: CONV, text: "hello", source: "user", updatedAt: 100, attachmentCount: 2 },
      { conversationId: OTHER, text: "keep", source: "user", updatedAt: 90, attachmentCount: 0 },
    ];
    const h = makeHarness(makeDraft(), initialList);
    optimisticDraft.clear(h.store as never, { conversationId: CONV });
    expect(h.draft).toBeNull();
    expect(h.list.map((d) => d.conversationId)).toEqual([OTHER]);

    const h2 = makeHarness(makeDraft(), initialList);
    await expect(h2.run(optimisticDraft.clear, { conversationId: CONV }, true)).rejects.toThrow("refused");
    expect(h2.draft?.text).toBe("hello");
    expect(h2.list.map((d) => d.conversationId)).toEqual([CONV, OTHER]);
  });
});
