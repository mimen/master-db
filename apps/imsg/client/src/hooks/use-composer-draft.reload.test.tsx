import { expect, mock, test } from "bun:test";
import type { ConversationId } from "@shared/types";

/**
 * After a reload the stored drafts are opened late: a lazy chunk, the shell's key, then decrypting. A composer is often
 * there first, and so is the sign-in at times. Whatever comes first, each composer has to end with its draft.
 */
const order = process.env.COMMA_DRAFT_RELOAD_ORDER;
if (!order) {
  for (const first of ["drafts", "sign-in"]) {
    test(`a composer opened right after a reload gets its stored draft, with the ${first} ready first`, async () => {
      const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
        cwd: import.meta.dir,
        env: { ...process.env, COMMA_DRAFT_RELOAD_ORDER: first },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exit] = await Promise.all([
        new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited,
      ]);
      expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
    }, 30_000);
  }
} else {
  const { JSDOM } = await import("jsdom");
  const { act, createElement, useCallback, useState } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const dom = new JSDOM("<div id='root'></div>");
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  const stored = {
    synced: { text: "the same on both", confirmed: "the same on both" },
    offline: { text: "written offline" },
    newer: { text: "newer, not sent up yet", confirmed: "older" },
    revised: { text: "before", confirmed: "before" },
    typed: { text: "from before", confirmed: "from before" },
    editing: { text: "kept for later", confirmed: "kept for later" },
  };
  const onConvex: Record<string, string | null> = {
    synced: "the same on both", offline: null, newer: "older", revised: "revised by a bot", typed: "from before", editing: "kept for later",
  };
  let authenticated = false;
  let open = () => {};
  const opening = new Promise<void>((resolve) => { open = resolve; });
  mock.module("@/lib/sealed-items", () => ({
    sealedItems: () => ({ getItem: async () => { await opening; return JSON.stringify(stored); }, setItem: async () => {} }),
  }));
  mock.module("@react-native-async-storage/async-storage", () => ({ default: {} }));
  const remotes = Object.fromEntries(Object.entries(onConvex).map(([conversationId, text]) => [conversationId, text === null ? null : { conversationId, text, updatedAt: 10 }]));
  mock.module("convex/react", () => ({
    useQuery: (_ref: unknown, args: { conversationId: string } | "skip") => args === "skip" ? undefined : remotes[args.conversationId],
  }));
  mock.module("@/lib/convex-auth", () => ({ useConvexAuth: () => ({ isAuthenticated: authenticated }) }));
  mock.module("@/lib/toast", () => ({ showToast: () => {} }));
  mock.module("@/lib/identity", () => ({ convexClient: { mutation: async () => {} } }));
  const { useComposerDraft } = await import("./use-composer-draft");
  const { getDraft, hydrateDrafts, setDraft } = await import("@/lib/drafts");

  const fields: Record<string, string> = {};
  const type: Record<string, (text: string) => void> = {};
  function Composer({ id }: { id: ConversationId }) {
    const [text, setText] = useState(() => getDraft(id));
    useComposerDraft(id, id === "editing", useCallback((next: string) => setText(next), []));
    fields[id] = text;
    type[id] = (next) => { setText(next); setDraft(id, next); };
    return null;
  }

  test("every composer ends with its draft", async () => {
    const root = createRoot(document.getElementById("root")!);
    const render = () => act(async () => { root.render(Object.keys(stored).map((id) => createElement(Composer, { key: id, id: id as ConversationId }))); });
    const signIn = async () => { authenticated = true; await render(); };
    const openDrafts = () => act(async () => { open(); await hydrateDrafts(); });
    void hydrateDrafts();
    await render();
    await act(async () => { type.typed!("typed at once"); });
    if (order === "drafts") { await openDrafts(); await signIn(); } else { await signIn(); await openDrafts(); }
    expect(fields).toEqual({
      synced: "the same on both",
      offline: "written offline",
      newer: "newer, not sent up yet",
      revised: "revised by a bot",
      typed: "typed at once",
      // The field holds the message being edited. The composer reads the draft itself when that ends.
      editing: "",
    });
    expect(getDraft("editing" as ConversationId)).toBe("kept for later");
    await act(async () => { root.unmount(); });
    dom.window.close();
  });
}
