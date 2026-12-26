// Forbids screens and hooks from directly reading the legacy Convex message/conversation queries
// outside the explicit bridge hooks and core adapter/API allowlist (GOAL.md rung 5).
const FORBIDDEN_API_PROPS = new Set(["listConversations", "listMessages", "getConversation"]);

const ALLOWED_SUFFIXES = [
  // Bridge hooks that read the device copy and compare side-by-side against Convex:
  "/client/src/hooks/use-chats.ts",
  "/client/src/hooks/use-chat-directory.ts",
  "/client/src/hooks/use-messages.ts",
  "/client/src/hooks/use-message-window.ts",
  // Core API definitions, adapters, and optimistic state updaters:
  "/client/src/lib/convex-adapters.ts",
  "/client/src/lib/convex-api.ts",
  "/client/src/lib/history-api.ts",
  "/client/src/lib/conversation-state.ts",
  // Asks the server whether anything arrived that the copy has not shown, before a read is sent:
  "/client/src/lib/held-reads.ts",
  "/client/src/lib/identity-optimistic.ts",
  "/client/src/lib/mail-send-optimistic.ts",
  // Rung 7 will migrate Mail to the device copy:
  "/client/src/components/mail-workspace.tsx",
];

function isAllowedFile(rawFilename) {
  if (!rawFilename) return false;
  const normalized = String(rawFilename).replaceAll("\\", "/");
  if (/(^|\/)(__tests__\/|e2e\/|client\/src\/device-copy\/)/.test(normalized)) return true;
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(normalized)) return true;
  return ALLOWED_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

const noDirectConvexReads = {
  meta: {
    type: "problem",
    messages: {
      forbiddenRead:
        "Do not read `{{name}}` directly outside the device-copy bridge hooks. Use useChatDirectory, useConversation, useMessages, or useMessageWindow instead.",
    },
  },
  create(context) {
    if (isAllowedFile(context.filename)) return {};
    return {
      MemberExpression(node) {
        if (node.computed || node.property.type !== "Identifier") return;
        if (!FORBIDDEN_API_PROPS.has(node.property.name)) return;
        const target = node.object.type === "Identifier" ? `${node.object.name}.${node.property.name}` : node.property.name;
        context.report({
          node: node.property,
          messageId: "forbiddenRead",
          data: { name: target },
        });
      },
      ImportSpecifier(node) {
        if (node.importKind === "type" || node.parent?.importKind === "type") return;
        const imported = node.imported?.type === "Identifier" ? node.imported.name : null;
        if (imported === "messageWindow") {
          context.report({
            node,
            messageId: "forbiddenRead",
            data: { name: "messageWindow" },
          });
        }
      },
    };
  },
};

export default {
  meta: { name: "device-copy-reads" },
  rules: { "no-direct-convex-reads": noDirectConvexReads },
};
