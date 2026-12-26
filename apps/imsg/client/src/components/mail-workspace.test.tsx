import { beforeEach, expect, mock, test } from "bun:test";
import type { ConversationId } from "@shared/types";
import type { ReactNode, Ref } from "react";

import type { TestPlatform } from "@/lib/platform-refs.fixture";

if (process.env.COMMA_MAIL_WORKSPACE_CHILD !== "1") {
  test("Edit and resend takes a failed email away only once its words are in the composer", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_MAIL_WORKSPACE_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  }, 30_000);
} else {
  const { JSDOM } = await import("jsdom");
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { getFunctionName } = await import("convex/server");
  const { useTextInputRef, useViewRef } = await import("@/lib/platform-refs.fixture");
  const dom = new JSDOM("<div id='root'></div>");
  Object.assign(globalThis, { window: dom.window, document: dom.window.document });
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

  let platform: TestPlatform = "ios";
  type Host = { ref?: Ref<HTMLElement>; children?: ReactNode; value?: string; onPress?: () => void; onChangeText?: (text: string) => void; accessibilityLabel?: string };
  let type: (text: string) => void = () => {};
  const host = (tag: string) => function Host({ ref, children, value, onPress, onChangeText, accessibilityLabel }: Host) {
    const view = useViewRef(platform, ref);
    const input = useTextInputRef(platform, ref, value?.length ?? 0);
    if (accessibilityLabel === "Message") type = onChangeText!;
    return createElement(tag, {
      ref: tag === "textarea" ? input : view, onClick: onPress, "aria-label": accessibilityLabel, ...(tag === "textarea" ? { value, readOnly: true } : {}),
    }, tag === "textarea" || typeof children === "function" ? null : children);
  };
  const nothing = () => null;
  const Children = ({ children }: { children?: ReactNode }) => children;
  mock.module("react-native", () => ({
    View: host("div"), Text: host("span"), Pressable: host("button"), ScrollView: host("div"), TextInput: host("textarea"), FlatList: nothing, ActivityIndicator: nothing,
    Platform: { get OS() { return platform; }, select: (options: Record<string, unknown>) => options[platform] ?? options.default },
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1, absoluteFill: {}, flatten: (style: unknown) => style },
  }));
  mock.module("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
  mock.module("expo-router", () => ({ router: {}, useGlobalSearchParams: () => ({}) }));
  mock.module("expo-image", () => ({ Image: nothing }));
  mock.module("@expo/vector-icons/Ionicons", () => ({ default: nothing }));
  mock.module("@hugeicons/react-native", () => ({ HugeiconsIcon: nothing }));
  mock.module("@/hooks/use-theme", () => ({ useTheme: () => new Proxy({}, { get: () => "#000000" }) }));
  mock.module("@/hooks/use-layout-mode", () => ({ useLayoutMode: () => ({ wide: true }) }));
  mock.module("@/hooks/use-agent", () => ({ useAgentEnabled: () => false }));
  mock.module("@/hooks/use-chat-directory", () => ({ useConversation: () => null }));
  mock.module("@/hooks/use-today", () => ({ useToday: () => ({ regularSenders: new Set() }) }));
  mock.module("@/hooks/use-triage-actions", () => ({ onTriageSettling: () => () => {}, toggleSettleChat: async () => undefined }));
  mock.module("@/lib/chat-actions", () => ({ markChatUnread: nothing, readChat: async () => undefined, undoLastAction: nothing }));
  mock.module("@/lib/later", () => ({ openDeferMenu: nothing, skipToday: nothing }));
  mock.module("@/lib/lightbox", () => ({ useLightbox: () => () => {} }));
  mock.module("@/lib/external-link", () => ({ openExternalUrl: async () => undefined }));
  mock.module("@/lib/header-font", () => ({ headerFace: {}, toolbarTitle: {} }));
  mock.module("@/lib/selection", () => ({ conversationRoute: nothing }));
  mock.module("@/lib/api", () => ({ api: {} }));
  mock.module("@/lib/action-sheet", () => ({ useActionSheet: () => () => {}, pressAnchor: () => ({}) }));
  mock.module("@/lib/convex-commands", () => ({ runCommand: async () => ({}) }));
  mock.module("@/components/chat-row", () => ({ ChatRow: nothing }));
  mock.module("@/components/desktop-shell-context", () => ({ useDesktopShellContext: () => ({}), useDesktopShellState: () => ({}) }));
  mock.module("@/components/desktop-split", () => ({ DesktopSplit: nothing }));
  mock.module("@/components/empty-state", () => ({ SelectionEmpty: nothing }));
  mock.module("@/components/mail-health-banner", () => ({ MailHealthBanner: nothing }));
  mock.module("@/components/media", () => ({ FileCard: nothing }));
  mock.module("@/components/message-meta", () => ({ formatFileSize: String }));
  mock.module("@/components/motion/liquid-tabs", () => ({ LiquidTabs: nothing }));
  mock.module("@/components/phone-tab-bar", () => ({ PHONE_TAB_BAR_CLEARANCE: 0 }));
  for (const [file, name] of [["chrome-icon-button", "ChromeIconButton"], ["sidebar-chrome", "SidebarChrome"], ["sidebar-footer", "SidebarFooter"],
    ["sidebar-frame", "SidebarFrame"], ["sidebar-header", "SidebarHeader"], ["sidebar-search-field", "SidebarSearchField"]] as const) {
    mock.module(`@/components/sidebar/${file}`, () => ({ [name]: nothing }));
  }
  const Button = host("button");
  mock.module("@/components/ui/icon-button", () => ({ IconButton: ({ label, onPress }: { label: string; onPress: () => void }) => createElement(Button, { accessibilityLabel: label, onPress }) }));
  mock.module("@/components/schedule-editor", () => ({ ScheduleEditor: nothing }));
  mock.module("@/components/compose-sheet", () => ({ ChipField: nothing, FromChip: nothing, SheetField: nothing, SheetFooter: nothing, WEB_INPUT: {}, ComposeSheet: Children }));
  const toasts: string[] = [];
  mock.module("@/lib/toast", () => ({ showToast: (text: string) => { toasts.push(text); } }));

  const sam = { address: "sam@example.com", name: "Sam Lee" };
  const received = { _id: "1", guid: "m1", isFromMe: false, sender: sam, text: "Load in at 6?", dateCreated: 1, attachments: [], gmail: { from: sam, to: [], cc: [] } };
  const failed = { _id: "2", guid: "temp-lost", isFromMe: true, sender: null, text: "Six works.", dateCreated: 2, attachments: [], replyToGuid: "m1", sendState: "failed", gmail: { from: { address: "me@example.com", name: null }, to: [sam], cc: [] } };
  const discarded: unknown[] = [];
  let unsent: object | null = null;
  /** What the server answers about the failed email: undefined while it loads. */
  let outbox: () => object[] | undefined;
  const failedRow = () => [{ status: "failed", error: "offline", ...(unsent ? { email: unsent } : {}) }];
  mock.module("@/lib/identity", () => ({ convexClient: { mutation: async (_ref: unknown, args: unknown) => { discarded.push(args); } } }));
  const messages = [received, failed];
  mock.module("convex/react", () => ({
    useConvexAuth: () => ({ isAuthenticated: true }),
    usePaginatedQuery: () => ({ results: messages, status: "Exhausted", loadMore: () => {} }),
    useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(ref);
      return name.endsWith(":listAccounts") ? [] : name.endsWith(":outboxStatusFor") ? outbox() : null;
    },
  }));

  const { EmailReader } = await import("./mail-workspace");
  const { clearSavedEmailReply, getSavedEmailReply } = await import("@/lib/email-reply-drafts");
  const thread = "thread" as ConversationId;
  let root: ReturnType<typeof createRoot> | null = null;
  const leave = () => act(async () => { root?.unmount(); root = null; });
  const open = async () => {
    root = createRoot(document.getElementById("root")!);
    await act(async () => { root!.render(createElement(EmailReader, { conversationId: thread, subject: "Load-in" })); });
  };
  const press = (label: string) => act(async () => {
    const button = [...document.querySelectorAll("button")].find((candidate) => (candidate.getAttribute("aria-label") ?? candidate.textContent) === label);
    if (!button) throw new Error(`no ${label}`);
    button.click();
    await Bun.sleep(5);
  });
  const body = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')?.value;
  const reply = async () => {
    await press("Fold the message from You");
    await press("Sam Lee, Load in at 6?, " + folded());
    await press("Reply to the message from Sam Lee");
    await press("You, Six works., " + folded());
  };
  const folded = () => [...document.querySelectorAll("button")].map((button) => button.getAttribute("aria-label") ?? "").find((label) => /^(Sam Lee|You), /.test(label))!.split(", ").slice(2).join(", ");

  beforeEach(async () => {
    await leave();
    clearSavedEmailReply(thread);
    discarded.length = 0;
    toasts.length = 0;
    unsent = null;
    outbox = failedRow;
  });

  for (const os of ["ios", "web"] as const) {
    test(`${os}: with no reply open, the failed email moves into the composer`, async () => {
      platform = os;
      await open();
      await press("Edit and resend");
      expect(body()).toBe("Six works.");
      expect(discarded).toEqual([{ clientKey: "lost" }]);
    });

    test(`${os}: an open reply with nothing in it takes the failed email's words`, async () => {
      platform = os;
      await open();
      await reply();
      expect(body()).toBe("");
      await press("Edit and resend");
      expect(body()).toBe("Six works.");
      expect(discarded).toEqual([{ clientKey: "lost" }]);
    });

    test(`${os}: an open reply with words of its own stays, and so does the failed email`, async () => {
      platform = os;
      await open();
      await reply();
      await act(async () => type("Open reply"));
      await press("Edit and resend");
      expect(body()).toBe("Open reply");
      expect(discarded).toEqual([]);
      expect(toasts).toHaveLength(1);
    });

    test(`${os}: a failed reply all comes back with its Cc, subject and files`, async () => {
      platform = os;
      unsent = { to: ["Sam Lee <sam@example.com>"], cc: ["pat@example.com"], subject: "Load-in, moved", files: [{ storageId: "s1", filename: "plan.pdf", mimeType: "application/pdf", size: 9 }] };
      await open();
      await press("Edit and resend");
      expect(discarded).toEqual([{ clientKey: "lost" }]);
      await leave();
      expect(getSavedEmailReply(thread)).toMatchObject({
        mode: "replyAll", text: "Six works.", subjectText: "Load-in, moved", to: [sam], cc: [{ address: "pat@example.com", name: null }], files: [{ storageId: "s1", on: true }],
      });
    });

    test(`${os}: a failed email can't be edited until its Cc and files are known, and can when the server never got it`, async () => {
      platform = os;
      outbox = () => undefined;
      await open();
      expect(document.body.textContent).toContain("Discard");
      expect(document.body.textContent).not.toContain("Edit and resend");
      await leave();
      outbox = () => [];
      await open();
      await press("Edit and resend");
      expect(body()).toBe("Six works.");
    });

    test(`${os}: a half-written reply kept under a forward comes back instead of being replaced`, async () => {
      platform = os;
      await open();
      await reply();
      await act(async () => type("Half of a long answer"));
      await press("Forward to the message from Sam Lee");
      await press("Edit and resend");
      expect(body()).toBe("Half of a long answer");
      expect(discarded).toEqual([]);
      expect(toasts).toHaveLength(1);
      await leave();
      expect(getSavedEmailReply(thread)).toMatchObject({ text: "Half of a long answer" });
    });

    test(`${os}: reopened words are kept when the thread closes before they are changed`, async () => {
      platform = os;
      await open();
      await press("Edit and resend");
      await leave();
      expect(getSavedEmailReply(thread)).toMatchObject({ text: "Six works." });
      await open();
      expect(body()).toBe("Six works.");
    });
  }
}
