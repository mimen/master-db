import type { ChatSummary, Contact, ConversationId, Message, SendTextRequest } from "@shared/types";
import { fromBridgeMessage } from "@shared/imessage";
import { UnknownCommandError } from "./command-results";
import type { RunCommandOptions, runCommand } from "./convex-commands";

/**
 * Convex says why it refused in a ConvexError's data. Read without importing ConvexError: that import alone moves
 * convex/values into the first-visit common chunk.
 */
export function convexReason(error: unknown): string | null {
  if (!(error instanceof Error) || !("data" in error)) return null;
  const { data } = error;
  if (typeof data === "string") return data;
  return data && typeof data === "object" && "message" in data && typeof data.message === "string" ? data.message : null;
}

export function messagingCommandError(error: unknown, fallback: string): string {
  return error instanceof UnknownCommandError
    ? "Not sure this went through. Check the conversation before trying again."
    : convexReason(error) ?? fallback;
}

export function createMessagingApi(run: typeof runCommand) {
  return {
    // Mentions send through here, and only iMessage sends mentions; Slack and Gmail return `{ guid, slack|gmail }` without a BridgeMessage.
    sendText: async (conversationId: ConversationId, body: SendTextRequest, options?: RunCommandOptions): Promise<Message> => {
      const result = await run(conversationId, { kind: "send", ...body }, options);
      if ("message" in result) return fromBridgeMessage(result.message);
      const isSlack = "slack" in result;
      return {
        guid: result.guid,
        platform: isSlack ? "slack" : "gmail",
        ...(options?.clientKey ? { clientKey: options.clientKey } : {}),
        text: body.text,
        dateCreated: isSlack ? Math.round(Number(result.slack.ts) * 1000) : result.gmail.internalDate,
        dateRead: null,
        dateDelivered: null,
        isFromMe: true,
        sender: null,
        attachments: [],
        mentions: body.mentions ? [...body.mentions] : [],
        reactions: [],
        replyToGuid: body.replyToGuid ?? null,
        replyToPreview: null,
        replyToFromMe: null,
        isGroupEvent: false,
        edited: false,
        retracted: false,
      };
    },
    sendContactCard: async (conversationId: ConversationId, contact: Contact, caption?: string) =>
      fromBridgeMessage((await run(conversationId, { kind: "sendContact", name: contact.name, address: contact.address, ...(caption !== undefined ? { caption } : {}) })).message),
    newChat: async (body: { addresses: string[]; text: string; service?: "iMessage" | "SMS" }) =>
      run(null, { kind: "createChat", addresses: body.addresses, text: body.text, ...(body.service !== undefined ? { service: body.service } : {}) }),
    participant: async (conversationId: ConversationId, address: string, action: "add" | "remove") => run(conversationId, { kind: "participant", address, action }),
    leaveGroup: async (conversationId: ConversationId) => run(conversationId, { kind: "leaveGroup" }),
    deleteChat: async (chat: Pick<ChatSummary, "conversationId" | "route">) => {
      if (chat.route.platform !== "imessage") throw new Error("Only an iMessage conversation can be deleted");
      return run(chat.conversationId, { kind: "deleteChat", chatGuid: chat.route.imessage.chatGuid });
    },
    createFaceTimeLink: async (conversationId: ConversationId) => ({ message: fromBridgeMessage((await run(conversationId, { kind: "createFaceTimeLink" })).message) }),
  };
}
