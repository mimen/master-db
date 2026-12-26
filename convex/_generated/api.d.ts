/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type { FunctionReference } from "convex/server";
import type { GenericId as Id } from "convex/values";

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: {
  auth: {
    isAuthenticated: FunctionReference<"query", "public", {}, any>;
    signIn: FunctionReference<
      "action",
      "public",
      {
        calledBy?: string;
        params?: any;
        provider?: string;
        refreshToken?: string;
        verifier?: string;
      },
      any
    >;
    signOut: FunctionReference<"action", "public", {}, any>;
  };
  comma: {
    accounts: {
      listAccounts: FunctionReference<
        "query",
        "public",
        {},
        Array<{
          _id: Id<"comma_accounts">;
          connected: boolean;
          createdAt: number;
          gmailApp?: "workspace" | "personal";
          health: "ok" | "needsAttention";
          label: string;
          platform: "imessage" | "slack" | "gmail";
          reconnectBy?: number;
          selfHandles?: Array<string>;
        }>
      >;
    };
    agent: {
      answer: FunctionReference<
        "mutation",
        "public",
        {
          answers: Record<string, string>;
          chatId: Id<"comma_agent_chats">;
          requestId: string;
        },
        null
      >;
      ask: FunctionReference<
        "mutation",
        "public",
        {
          attachments?: Array<{
            filename: string;
            mimeType: string;
            size: number;
            storageId: Id<"_storage">;
          }>;
          chatId?: Id<"comma_agent_chats">;
          conversationId: Id<"comma_conversations">;
          effort: "low" | "medium" | "high" | "xhigh" | "max";
          key: string;
          model: string;
          steer: boolean;
          text: string;
        },
        Id<"comma_agent_chats">
      >;
      chatsFor: FunctionReference<
        "query",
        "public",
        { conversationId: Id<"comma_conversations"> },
        Array<{
          _id: Id<"comma_agent_chats">;
          awaitingApproval?: boolean;
          conversationId: Id<"comma_conversations">;
          createdAt: number;
          effort: "low" | "medium" | "high" | "xhigh" | "max";
          lastTurnEndedAt?: number;
          model: string;
          preview?: {
            kind:
              | "question"
              | "send"
              | "draft"
              | "reply"
              | "thinking"
              | "error";
            text: string;
          };
          seenAt?: number;
          settledAt?: number;
          state:
            | "idle"
            | "pending"
            | "running"
            | "waiting_input"
            | "interrupted"
            | "failed";
          title: string;
          updatedAt: number;
        }>
      >;
      decideSend: FunctionReference<
        "mutation",
        "public",
        { approve: boolean; itemId: Id<"comma_agent_items"> },
        null
      >;
      listAgentChats: FunctionReference<
        "query",
        "public",
        {},
        Array<{
          _id: Id<"comma_agent_chats">;
          awaitingApproval?: boolean;
          conversationId: Id<"comma_conversations">;
          createdAt: number;
          effort: "low" | "medium" | "high" | "xhigh" | "max";
          lastTurnEndedAt?: number;
          model: string;
          preview?: {
            kind:
              | "question"
              | "send"
              | "draft"
              | "reply"
              | "thinking"
              | "error";
            text: string;
          };
          seenAt?: number;
          settledAt?: number;
          state:
            | "idle"
            | "pending"
            | "running"
            | "waiting_input"
            | "interrupted"
            | "failed";
          title: string;
          updatedAt: number;
        }>
      >;
      listItems: FunctionReference<
        "query",
        "public",
        { chatId: Id<"comma_agent_chats"> },
        Array<{
          _creationTime: number;
          _id: Id<"comma_agent_items">;
          chatId: Id<"comma_agent_chats">;
          createdAt: number;
          entry:
            | {
                attachments?: Array<{
                  filename: string;
                  mimeType: string;
                  size: number;
                }>;
                kind: "user";
                steer: boolean;
                text: string;
              }
            | { kind: "assistant"; streaming: boolean; text: string }
            | { kind: "thinking"; streaming: boolean; text: string }
            | {
                detail?: string;
                endedAt?: number;
                input?: string;
                kind: "tool";
                name: string;
                startedAt?: number;
                status: "running" | "done" | "failed";
                summary: string;
              }
            | {
                answers?: Record<string, string>;
                kind: "question";
                questions: Array<{
                  header?: string;
                  multiSelect: boolean;
                  options: Array<{ description?: string; label: string }>;
                  question: string;
                }>;
                requestId: string;
                status: "pending" | "resolved" | "cancelled";
              }
            | {
                attachments?: Array<{
                  filename: string;
                  mimeType: string;
                  size: number;
                  storageId: Id<"_storage">;
                }>;
                kind: "draft";
                note?: string;
                placed: "composer" | "pane";
                text: string;
                used: boolean;
              }
            | {
                durationMs?: number;
                effort?: "low" | "medium" | "high" | "xhigh" | "max";
                error?: string;
                kind: "turn_end";
                model?: string;
                outcome: "completed" | "interrupted" | "failed";
              }
            | {
                kind: "todos";
                todos: Array<{
                  activeForm?: string;
                  content: string;
                  status: "pending" | "in_progress" | "completed";
                }>;
              }
            | {
                decidedAt?: number;
                kind: "send_request";
                recipient: string;
                status: "pending" | "approved" | "rejected";
                text: string;
              };
          key: string;
          ordinal: number;
          updatedAt: number;
        }>
      >;
      markSeen: FunctionReference<
        "mutation",
        "public",
        { chatId: Id<"comma_agent_chats"> },
        null
      >;
      pendingAgentCommands: FunctionReference<
        "query",
        "public",
        { bridgeKey: string },
        Array<{
          _id: Id<"comma_agent_commands">;
          chat: {
            conversationId: Id<"comma_conversations">;
            effort: "low" | "medium" | "high" | "xhigh" | "max";
            model: string;
            seenThroughMessageAt?: number;
            sessionId?: string;
            state:
              | "idle"
              | "pending"
              | "running"
              | "waiting_input"
              | "interrupted"
              | "failed";
            title?: string;
          };
          chatId: Id<"comma_agent_chats">;
          command:
            | {
                attachments?: Array<{
                  filename: string;
                  mimeType: string;
                  size: number;
                  url: string | null;
                }>;
                effort?: "low" | "medium" | "high" | "xhigh" | "max";
                kind: "message";
                model?: string;
                steer: boolean;
                text: string;
              }
            | {
                answers: Record<string, string>;
                kind: "answer";
                requestId: string;
              }
            | { kind: "stop" }
            | { kind: "close" };
          createdAt: number;
        }>
      >;
      reopen: FunctionReference<
        "mutation",
        "public",
        { chatId: Id<"comma_agent_chats"> },
        null
      >;
      reopenConversationAgents: FunctionReference<
        "mutation",
        "public",
        { conversationId: Id<"comma_conversations"> },
        null
      >;
      settle: FunctionReference<
        "mutation",
        "public",
        { chatId: Id<"comma_agent_chats"> },
        null
      >;
      settleConversationAgents: FunctionReference<
        "mutation",
        "public",
        { conversationId: Id<"comma_conversations"> },
        null
      >;
      stop: FunctionReference<
        "mutation",
        "public",
        { chatId: Id<"comma_agent_chats"> },
        null
      >;
      useDraft: FunctionReference<
        "mutation",
        "public",
        { itemId: Id<"comma_agent_items"> },
        null
      >;
    };
    bridgeState: {
      bridgeState: FunctionReference<
        "query",
        "public",
        {},
        {
          emojiReactions?: boolean;
          key: "mini";
          lastSeenAt: number;
          privateApi: boolean;
          reactionSuggestions: boolean;
          suggestions: boolean;
          whisperAvailable: boolean;
          whisperDetail?: string;
        } | null
      >;
      routeExecutorStatus: FunctionReference<
        "query",
        "public",
        {
          accountId: Id<"comma_accounts"> | null;
          platform: "imessage" | "slack" | "gmail";
        },
        {
          capabilities:
            | {
                emojiReactions: boolean;
                executor: "imessage";
                privateApi: boolean;
              }
            | { executor: "slack" }
            | { executor: "gmail" }
            | {
                executor: "ai";
                suggestions: boolean;
                whisperAvailable: boolean;
                whisperDetail?: string;
              };
          connected: boolean;
          detail?: string;
          key: string;
          lastSeenAt: number;
        } | null
      >;
    };
    conversationInfo: {
      chatInfo: FunctionReference<
        "query",
        "public",
        { chatGuid?: string; conversationId?: Id<"comma_conversations"> },
        null | {
          displayName: string | null;
          guid: string;
          isGroup: boolean;
          participants: Array<{
            address: string;
            is_favorite?: boolean;
            name: string;
          }>;
        }
      >;
      findChat: FunctionReference<
        "query",
        "public",
        { address: string; service?: "iMessage" | "SMS" },
        null | {
          chatGuid: string;
          conversationId: Id<"comma_conversations">;
          isGroup: false;
          participants: Array<string>;
          service: "iMessage" | "SMS";
        }
      >;
    };
    copy: {
      fill: FunctionReference<
        "query",
        "public",
        {
          cursor: string | null;
          table:
            | "comma_accounts"
            | "comma_conversations"
            | "comma_conversation_state"
            | "comma_chat_aliases"
            | "people"
            | "identities"
            | "tags"
            | "chat_crm"
            | "comma_messages"
            | "comma_reactions"
            | "comma_attachments";
        },
        {
          cursor: string;
          done: boolean;
          rows: Array<any>;
          urls: Record<string, string>;
        }
      >;
      follow: FunctionReference<
        "query",
        "public",
        { after?: Array<number>; within?: { rows: number; shard: number } },
        {
          more: boolean;
          place: Array<number>;
          refill: boolean;
          rows: Array<{
            id: string;
            row: any | null;
            table:
              | "comma_accounts"
              | "comma_conversations"
              | "comma_conversation_state"
              | "comma_chat_aliases"
              | "people"
              | "identities"
              | "tags"
              | "chat_crm"
              | "comma_messages"
              | "comma_reactions"
              | "comma_attachments";
          }>;
          urls: Record<string, string>;
          version: number;
          within?: { rows: number; shard: number };
        }
      >;
      terms: FunctionReference<
        "query",
        "public",
        {},
        { version: number; views: string }
      >;
    };
    drafts: {
      clearDraft: FunctionReference<
        "mutation",
        "public",
        { conversationId: Id<"comma_conversations"> },
        null
      >;
      removeDraftAttachment: FunctionReference<
        "mutation",
        "public",
        {
          conversationId: Id<"comma_conversations">;
          storageId: Id<"_storage">;
        },
        null
      >;
      setDraft: FunctionReference<
        "mutation",
        "public",
        { conversationId: Id<"comma_conversations">; text: string },
        null
      >;
    };
    googleAuth: {
      disconnectGmail: FunctionReference<
        "action",
        "public",
        { accountId: Id<"comma_accounts"> },
        null
      >;
      startGmailConnect: FunctionReference<
        "action",
        "public",
        { app?: "workspace" | "personal" },
        string
      >;
    };
    history: {
      messageWindow: FunctionReference<
        "query",
        "public",
        {
          after?: number;
          around?: number;
          before?: number;
          conversationId: string;
        },
        Array<{
          _creationTime: number;
          _id: Id<"comma_messages">;
          accountId?: Id<"comma_accounts">;
          attachmentGuids: Array<string>;
          attachments: Array<{
            _creationTime: number;
            _id: Id<"comma_attachments">;
            accountId?: Id<"comma_accounts">;
            conversationId: Id<"comma_conversations">;
            filename?: string;
            gmail?: { contentId?: string; inline: boolean; partId: string };
            guid: string;
            height?: number;
            hideAttachment: boolean;
            imessage?: {
              isOnDisk: boolean;
              isSticker: boolean;
              transferName?: string;
              transferState?: number;
              uti?: string;
            };
            isOnDisk?: boolean;
            isSticker?: boolean;
            messageGuid: string;
            mimeType?: string;
            originalStorageId?: Id<"_storage">;
            originalUrl: string | null;
            platform?: "imessage" | "slack" | "gmail";
            sourceVersion: number;
            thumbStorageId?: Id<"_storage">;
            thumbUrl: string | null;
            totalBytes?: number;
            transcript?: string;
            transcriptDetail?: string;
            transcriptError?: string;
            transcriptState?:
              | "not-requested"
              | "working"
              | "ready"
              | "unavailable"
              | "failed";
            transferName?: string;
            transferState?: number;
            uti?: string;
            width?: number;
          }>;
          chatGuid?: string;
          clientKey?: string;
          conversationId: Id<"comma_conversations">;
          dateCreated: number;
          dateDelivered?: number;
          dateEdited?: number;
          dateRead?: number;
          dateRetracted?: number;
          edited: boolean;
          error?: number;
          gmail?: {
            blockedImages?: number;
            bulk: boolean;
            cc: Array<{ address: string; name: string | null }>;
            from: { address: string; name: string | null };
            replyTo?: Array<{ address: string; name: string | null }>;
            html?: string;
            to: Array<{ address: string; name: string | null }>;
          };
          guid: string;
          imessage?: {
            chatGuid: string;
            error: number;
            isAssociatedMessage: boolean;
            isSpam?: boolean;
            sendEffect?: string;
            service: "iMessage" | "SMS";
            special?:
              | { kind: "contact"; name: string | null }
              | { kind: "location" }
              | { kind: "apple-cash" }
              | { kind: "poll" }
              | { kind: "unknown"; label: string };
          };
          isFromMe: boolean;
          isGroupEvent: boolean;
          isSpam?: boolean;
          isTapback?: boolean;
          mentions: Array<{ address: string; length: number; start: number }>;
          mentionsMe?: boolean;
          modelText?: string;
          platform?: "imessage" | "slack" | "gmail";
          reactions: Array<{
            emoji?: string;
            isFromMe: boolean;
            key: string;
            senderAddress: string | null;
            senderName: string | null;
            type?: string;
          }>;
          replyCount?: number;
          replyToFromMe?: boolean;
          replyToGuid?: string;
          replyToPreview?: string;
          retracted: boolean;
          sendEffect?: string;
          sendState?: "queued" | "sending" | "notSent" | "failed";
          sender?: { address: string; name: string | null };
          service?: "iMessage" | "SMS";
          sourceVersion: number;
          special?:
            | { kind: "contact"; name: string | null }
            | { kind: "location" }
            | { kind: "apple-cash" }
            | { kind: "poll" }
            | { kind: "unknown"; label: string };
          subject?: string;
          tapback?: {
            emoji?: string;
            reaction: string;
            remove: boolean;
            targetGuid: string;
          };
          tapbackTargetGuid?: string;
          text: string;
          thread?: {
            conversationId: Id<"comma_conversations">;
            replyCount: number;
          };
          threadRef?: string;
        }>
      >;
    };
    later: {
      clearFollowUp: FunctionReference<
        "mutation",
        "public",
        { conversationId: Id<"comma_conversations"> },
        null
      >;
      listSnoozed: FunctionReference<
        "query",
        "public",
        {},
        Array<{
          _id: Id<"comma_conversations">;
          accountId?: Id<"comma_accounts">;
          contactsAvailable?: false;
          crm?: {
            is_favorite?: boolean;
            priority?: number;
            tags?: Array<string>;
          };
          displayName: string;
          flags?: {
            mutedUnresponded?: true;
            pinned?: true;
            unread?: true;
            unresponded?: true;
            waiting?: true;
          };
          gmail?: {
            archiveError?: string;
            bulk: boolean;
            historyId?: string;
            inInbox: boolean;
            subject: string;
            threadId: string;
            unread?: number;
          };
          groupPhotoUrl?: string;
          hasGroupPhoto?: true;
          isGroup?: true;
          isSpam?: true;
          kind?: "group" | "channel" | "thread" | "emailThread";
          known?: false;
          lastMessage?: {
            dateCreated: number;
            guid: string;
            hasAttachments?: true;
            isFromMe?: true;
            mentionsMe?: true;
            sendState?: "queued" | "sending" | "notSent" | "failed";
            senderName?: string;
            text: string;
          };
          later?: {
            followUp?: { at: number; due: boolean; since: number };
            returned?: {
              at: number;
              reason: "time" | "message";
              until: number;
            };
            snoozedUntil?: number;
          };
          participants: Array<{
            address: string;
            name?: string;
            photoUrl?: string;
          }>;
          platform?: "slack" | "gmail";
          primaryChatGuid?: string;
          searchNames?: Array<string>;
          slack?: {
            channel: string;
            following?: boolean;
            inChannel?: boolean;
            threadTs?: string;
          };
          thread?: { parentId?: Id<"comma_conversations">; replyCount: number };
          unread?: { count: number; firstAt: number };
          unreadCount?: number;
        }>
      >;
      setFollowUp: FunctionReference<
        "mutation",
        "public",
        { at: number; conversationId: Id<"comma_conversations"> },
        null
      >;
      snooze: FunctionReference<
        "mutation",
        "public",
        { conversationId: Id<"comma_conversations">; until: number },
        null
      >;
      unsnooze: FunctionReference<
        "mutation",
        "public",
        { conversationId: Id<"comma_conversations"> },
        null
      >;
    };
    linkPreview: {
      fetchLinkPreview: FunctionReference<
        "action",
        "public",
        { url: string },
        null | {
          description: string | null;
          image: string | null;
          siteName: string | null;
          title: string | null;
          url: string;
        }
      >;
    };
    media: {
      attachmentChatGuid: FunctionReference<
        "query",
        "public",
        { guid: string },
        string | null
      >;
      attachmentMedia: FunctionReference<
        "query",
        "public",
        { guid: string },
        {
          guid: string;
          originalUrl: string | null;
          thumbUrl: string | null;
        } | null
      >;
      gallery: FunctionReference<
        "query",
        "public",
        { conversationId: Id<"comma_conversations">; limit?: number },
        Array<{
          dateCreated: number;
          filename: string | null;
          guid: string;
          isImage: boolean;
          isVideo: boolean;
          mimeType: string | null;
          originalUrl: string | null;
          thumbUrl: string | null;
        }>
      >;
      transcriptState: FunctionReference<
        "query",
        "public",
        { attachmentGuid: string },
        | { state: "not-requested" }
        | { state: "working" }
        | { state: "ready"; text: string }
        | { detail: string; state: "unavailable" }
        | { error: string; state: "failed" }
      >;
    };
    outbox: {
      enqueue: FunctionReference<
        "mutation",
        "public",
        {
          clientKey: string;
          clientSentAt?: number;
          conversationId?: Id<"comma_conversations">;
          payload:
            | {
                email?: {
                  attachments?: Array<{
                    filename: string;
                    mimeType: string;
                    storageId: Id<"_storage">;
                  }>;
                  cc: Array<string>;
                  subject: string;
                  to: Array<string>;
                };
                kind: "send";
                mentions?: Array<{
                  address: string;
                  length: number;
                  start: number;
                }>;
                replyToGuid?: string;
                replyToPart?: number;
                text: string;
              }
            | {
                kind: "react";
                messageGuid: string;
                partIndex?: number;
                reaction: string;
                remove: boolean;
                suggested?: boolean;
              }
            | {
                kind: "edit";
                messageGuid: string;
                partIndex?: number;
                text: string;
              }
            | { kind: "unsend"; messageGuid: string; partIndex?: number }
            | { kind: "delete"; messageGuid: string; partIndex?: number }
            | { kind: "markRead"; messageGuid?: string }
            | { kind: "rename"; name: string }
            | { kind: "schedule"; sendAt: number; text: string }
            | {
                addresses: Array<string>;
                kind: "createChat";
                service?: "iMessage" | "SMS";
                text: string;
              }
            | {
                caption?: string;
                extraFiles?: Array<{
                  filename: string;
                  mimeType: string;
                  storageId: Id<"_storage">;
                }>;
                filename: string;
                isAudioMessage: boolean;
                kind: "sendAttachment";
                mimeType: string;
                storageId: Id<"_storage">;
              }
            | { active: boolean; expiresAt: number; kind: "typing" }
            | {
                bbId: number;
                kind: "editScheduled";
                sendAt: number;
                text: string;
              }
            | { bbId: number; kind: "cancelScheduled" }
            | { bbId: number; kind: "sendScheduledNow" }
            | {
                address: string;
                caption?: string;
                kind: "sendContact";
                name: string;
              }
            | { action: "add" | "remove"; address: string; kind: "participant" }
            | { kind: "leaveGroup" }
            | { chatGuid: string; kind: "deleteChat" }
            | { kind: "createFaceTimeLink" }
            | { anchor?: string; kind: "archive" }
            | { kind: "unarchive" }
            | {
                accountId: Id<"comma_accounts">;
                email: {
                  attachments?: Array<{
                    filename: string;
                    mimeType: string;
                    storageId: Id<"_storage">;
                  }>;
                  cc: Array<string>;
                  subject: string;
                  to: Array<string>;
                };
                kind: "sendEmail";
                text: string;
              }
            | {
                kind: "suggestions";
                model: "opus" | "terra";
                precompute?: boolean;
                refresh: boolean;
              }
            | {
                feedback: {
                  finalText: string;
                  recipeVersion: number;
                  selectedAt: number;
                  selectedModel: "opus" | "terra";
                  servedModel: "opus" | "terra";
                  suggestion: {
                    id: string;
                    kind: "text" | "reaction";
                    reaction: string | null;
                    strategy:
                      | "answer"
                      | "clarify"
                      | "advance"
                      | "defer"
                      | "decline"
                      | "close"
                      | "react";
                    targetMessageGuid: string | null;
                    targetMessagePreview: string | null;
                    targetPartIndex: number | null;
                    text: string;
                    vibe:
                      | "curious"
                      | "affirmative"
                      | "cautious"
                      | "boundary"
                      | "playful";
                  };
                };
                kind: "suggestionFeedback";
              }
            | { kind: "clearSuggestionLearning" }
            | { kind: "identify" }
            | { attachmentGuid: string; kind: "transcribe" }
            | { kind: "personSummary"; personId: Id<"people"> }
            | { kind: "markUnread"; messageGuid?: string }
            | { kind: "settle"; messageGuid?: string }
            | { kind: "unsettle"; messageGuid?: string }
            | { kind: "pin"; value: boolean }
            | { kind: "mute"; value: boolean };
        },
        Id<"comma_outbox">
      >;
      getCommand: FunctionReference<
        "query",
        "public",
        { commandId: Id<"comma_outbox"> },
        {
          clientKey: string;
          commandId: Id<"comma_outbox">;
          error?: string;
          result?:
            | {
                kind: "send";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                guid: string;
                kind: "send";
                slack: {
                  clientKey?: string;
                  editedTs?: string;
                  files?: Array<{
                    height?: number;
                    id: string;
                    mimeType?: string;
                    name?: string;
                    size?: number;
                    thumbUrl?: string;
                    url?: string;
                    width?: number;
                  }>;
                  text: string;
                  threadTs?: string;
                  ts: string;
                  user: string;
                };
              }
            | {
                gmail: {
                  attachments?: Array<{
                    contentId?: string;
                    filename: string;
                    inline: boolean;
                    mimeType: string;
                    partId: string;
                    size: number;
                    storageId?: Id<"_storage">;
                  }>;
                  blockedImages?: number;
                  bulk: boolean;
                  cc: Array<{ address: string; name: string | null }>;
                  from: { address: string; name: string | null };
                  replyTo?: Array<{ address: string; name: string | null }>;
                  html?: string;
                  id: string;
                  internalDate: number;
                  labelIds: Array<string>;
                  model: {
                    modelText?: string;
                    subject?: string;
                    threadRef?: string;
                  };
                  snippet: string;
                  subject: string;
                  text: string;
                  threadId: string;
                  to: Array<{ address: string; name: string | null }>;
                };
                guid: string;
                kind: "send";
              }
            | {
                gmail: {
                  attachments?: Array<{
                    contentId?: string;
                    filename: string;
                    inline: boolean;
                    mimeType: string;
                    partId: string;
                    size: number;
                    storageId?: Id<"_storage">;
                  }>;
                  blockedImages?: number;
                  bulk: boolean;
                  cc: Array<{ address: string; name: string | null }>;
                  from: { address: string; name: string | null };
                  replyTo?: Array<{ address: string; name: string | null }>;
                  html?: string;
                  id: string;
                  internalDate: number;
                  labelIds: Array<string>;
                  model: {
                    modelText?: string;
                    subject?: string;
                    threadRef?: string;
                  };
                  snippet: string;
                  subject: string;
                  text: string;
                  threadId: string;
                  to: Array<{ address: string; name: string | null }>;
                };
                guid: string;
                kind: "sendEmail";
              }
            | {
                kind: "sendContact";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                kind: "sendAttachment";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                guid?: string;
                kind: "sendAttachment";
                ok: true;
                slack?: {
                  clientKey?: string;
                  editedTs?: string;
                  files?: Array<{
                    height?: number;
                    id: string;
                    mimeType?: string;
                    name?: string;
                    size?: number;
                    thumbUrl?: string;
                    url?: string;
                    width?: number;
                  }>;
                  text: string;
                  threadTs?: string;
                  ts: string;
                  user: string;
                };
              }
            | {
                kind: "createFaceTimeLink";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                chatGuid: string;
                conversationId?: Id<"comma_conversations">;
                isGroup: boolean;
                kind: "createChat";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
                participants: Array<string>;
                service: "iMessage" | "SMS";
              }
            | {
                kind: "schedule";
                scheduled: {
                  chatGuid: string;
                  chatName: string;
                  error: string | null;
                  id: number;
                  sendAt: number;
                  sentAt: number | null;
                  status:
                    | "pending"
                    | "in-progress"
                    | "complete"
                    | "failed"
                    | "interrupted"
                    | "expired";
                  text: string;
                };
              }
            | {
                kind: "editScheduled";
                scheduled: {
                  chatGuid: string;
                  chatName: string;
                  error: string | null;
                  id: number;
                  sendAt: number;
                  sentAt: number | null;
                  status:
                    | "pending"
                    | "in-progress"
                    | "complete"
                    | "failed"
                    | "interrupted"
                    | "expired";
                  text: string;
                };
              }
            | {
                kind: "transcribe";
                transcript:
                  | { state: "not-requested" }
                  | { state: "working" }
                  | { state: "ready"; text: string }
                  | { detail: string; state: "unavailable" }
                  | { error: string; state: "failed" };
              }
            | {
                kind: "suggestions";
                suggestions: {
                  basedOnMessageGuid: string | null;
                  event: {
                    durationMinutes: number;
                    inviteEmails: Array<string>;
                    location: string | null;
                    start: string;
                    title: string;
                  } | null;
                  fallback: boolean;
                  generatedAt: number;
                  noReply: boolean;
                  recipeVersion: number;
                  selectedModel: "opus" | "terra";
                  servedModel: "opus" | "terra";
                  stale: boolean;
                  suggestions: Array<{
                    id: string;
                    kind: "text" | "reaction";
                    reaction: string | null;
                    strategy:
                      | "answer"
                      | "clarify"
                      | "advance"
                      | "defer"
                      | "decline"
                      | "close"
                      | "react";
                    targetMessageGuid: string | null;
                    targetMessagePreview: string | null;
                    targetPartIndex: number | null;
                    text: string;
                    vibe:
                      | "curious"
                      | "affirmative"
                      | "cautious"
                      | "boundary"
                      | "playful";
                  }>;
                };
              }
            | {
                contact: {
                  confidence: "high" | "medium" | "low";
                  name: string | null;
                  reasoning: string;
                };
                kind: "identify";
              }
            | { kind: "react"; ok: true }
            | { kind: "edit"; ok: true }
            | { kind: "unsend"; ok: true }
            | { kind: "delete"; ok: true }
            | { kind: "markRead"; ok: true }
            | { kind: "markUnread"; ok: true }
            | { kind: "settle"; ok: true }
            | { kind: "unsettle"; ok: true }
            | { kind: "pin"; ok: true }
            | { kind: "mute"; ok: true }
            | { kind: "rename"; ok: true }
            | { kind: "cancelScheduled"; ok: true }
            | { kind: "participant"; ok: true }
            | { kind: "leaveGroup"; ok: true }
            | { kind: "deleteChat"; ok: true }
            | { kind: "sendScheduledNow"; ok: true }
            | { kind: "typing"; ok: true }
            | { kind: "suggestionFeedback"; ok: true }
            | { kind: "clearSuggestionLearning"; ok: true }
            | { kind: "archive"; ok: true }
            | { kind: "unarchive"; ok: true }
            | { kind: "personSummary"; ok: true };
          status: "pending" | "claimed" | "sent" | "failed" | "unknown";
          updatedAt: number;
        } | null
      >;
      outboxStatusFor: FunctionReference<
        "query",
        "public",
        { clientKeys: Array<string> },
        Array<{
          clientKey: string;
          email?: {
            cc: Array<string>;
            files: Array<{
              filename: string;
              mimeType: string;
              size: number;
              storageId: Id<"_storage">;
            }>;
            subject: string;
            to: Array<string>;
          };
          error?: string;
          status: "pending" | "claimed" | "sent" | "failed" | "unknown";
        }>
      >;
      pendingOutbox: FunctionReference<
        "query",
        "public",
        {
          bridgeKey: string;
          lane: "imessage" | "slack" | "gmail" | "ai" | "aiBackground";
        },
        Array<{
          _creationTime: number;
          _id: Id<"comma_outbox">;
          attempts: number;
          claimToken?: string;
          clientKey: string;
          conversationId?: Id<"comma_conversations">;
          createdAt: number;
          error?: string;
          lane?: "imessage" | "slack" | "gmail" | "ai" | "aiBackground";
          leaseUntil?: number;
          payload:
            | {
                email?: {
                  attachments?: Array<{
                    filename: string;
                    mimeType: string;
                    storageId: Id<"_storage">;
                  }>;
                  cc: Array<string>;
                  subject: string;
                  to: Array<string>;
                };
                kind: "send";
                mentions?: Array<{
                  address: string;
                  length: number;
                  start: number;
                }>;
                replyToGuid?: string;
                replyToPart?: number;
                text: string;
              }
            | {
                kind: "react";
                messageGuid: string;
                partIndex?: number;
                reaction: string;
                remove: boolean;
                suggested?: boolean;
              }
            | {
                kind: "edit";
                messageGuid: string;
                partIndex?: number;
                text: string;
              }
            | { kind: "unsend"; messageGuid: string; partIndex?: number }
            | { kind: "delete"; messageGuid: string; partIndex?: number }
            | { kind: "markRead"; messageGuid?: string }
            | { kind: "rename"; name: string }
            | { kind: "schedule"; sendAt: number; text: string }
            | {
                addresses: Array<string>;
                kind: "createChat";
                service?: "iMessage" | "SMS";
                text: string;
              }
            | {
                caption?: string;
                extraFiles?: Array<{
                  filename: string;
                  mimeType: string;
                  storageId: Id<"_storage">;
                }>;
                filename: string;
                isAudioMessage: boolean;
                kind: "sendAttachment";
                mimeType: string;
                storageId: Id<"_storage">;
              }
            | { active: boolean; expiresAt: number; kind: "typing" }
            | {
                bbId: number;
                kind: "editScheduled";
                sendAt: number;
                text: string;
              }
            | { bbId: number; kind: "cancelScheduled" }
            | { bbId: number; kind: "sendScheduledNow" }
            | {
                address: string;
                caption?: string;
                kind: "sendContact";
                name: string;
              }
            | { action: "add" | "remove"; address: string; kind: "participant" }
            | { kind: "leaveGroup" }
            | { chatGuid: string; kind: "deleteChat" }
            | { kind: "createFaceTimeLink" }
            | { anchor?: string; kind: "archive" }
            | { kind: "unarchive" }
            | {
                accountId: Id<"comma_accounts">;
                email: {
                  attachments?: Array<{
                    filename: string;
                    mimeType: string;
                    storageId: Id<"_storage">;
                  }>;
                  cc: Array<string>;
                  subject: string;
                  to: Array<string>;
                };
                kind: "sendEmail";
                text: string;
              }
            | {
                kind: "suggestions";
                model: "opus" | "terra";
                precompute?: boolean;
                refresh: boolean;
              }
            | {
                feedback: {
                  finalText: string;
                  recipeVersion: number;
                  selectedAt: number;
                  selectedModel: "opus" | "terra";
                  servedModel: "opus" | "terra";
                  suggestion: {
                    id: string;
                    kind: "text" | "reaction";
                    reaction: string | null;
                    strategy:
                      | "answer"
                      | "clarify"
                      | "advance"
                      | "defer"
                      | "decline"
                      | "close"
                      | "react";
                    targetMessageGuid: string | null;
                    targetMessagePreview: string | null;
                    targetPartIndex: number | null;
                    text: string;
                    vibe:
                      | "curious"
                      | "affirmative"
                      | "cautious"
                      | "boundary"
                      | "playful";
                  };
                };
                kind: "suggestionFeedback";
              }
            | { kind: "clearSuggestionLearning" }
            | { kind: "identify" }
            | { attachmentGuid: string; kind: "transcribe" }
            | { kind: "personSummary"; personId: Id<"people"> }
            | { kind: "markUnread"; messageGuid?: string }
            | { kind: "settle"; messageGuid?: string }
            | { kind: "unsettle"; messageGuid?: string }
            | { kind: "pin"; value: boolean }
            | { kind: "mute"; value: boolean };
          result?:
            | {
                kind: "send";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                guid: string;
                kind: "send";
                slack: {
                  clientKey?: string;
                  editedTs?: string;
                  files?: Array<{
                    height?: number;
                    id: string;
                    mimeType?: string;
                    name?: string;
                    size?: number;
                    thumbUrl?: string;
                    url?: string;
                    width?: number;
                  }>;
                  text: string;
                  threadTs?: string;
                  ts: string;
                  user: string;
                };
              }
            | {
                gmail: {
                  attachments?: Array<{
                    contentId?: string;
                    filename: string;
                    inline: boolean;
                    mimeType: string;
                    partId: string;
                    size: number;
                    storageId?: Id<"_storage">;
                  }>;
                  blockedImages?: number;
                  bulk: boolean;
                  cc: Array<{ address: string; name: string | null }>;
                  from: { address: string; name: string | null };
                  replyTo?: Array<{ address: string; name: string | null }>;
                  html?: string;
                  id: string;
                  internalDate: number;
                  labelIds: Array<string>;
                  model: {
                    modelText?: string;
                    subject?: string;
                    threadRef?: string;
                  };
                  snippet: string;
                  subject: string;
                  text: string;
                  threadId: string;
                  to: Array<{ address: string; name: string | null }>;
                };
                guid: string;
                kind: "send";
              }
            | {
                gmail: {
                  attachments?: Array<{
                    contentId?: string;
                    filename: string;
                    inline: boolean;
                    mimeType: string;
                    partId: string;
                    size: number;
                    storageId?: Id<"_storage">;
                  }>;
                  blockedImages?: number;
                  bulk: boolean;
                  cc: Array<{ address: string; name: string | null }>;
                  from: { address: string; name: string | null };
                  replyTo?: Array<{ address: string; name: string | null }>;
                  html?: string;
                  id: string;
                  internalDate: number;
                  labelIds: Array<string>;
                  model: {
                    modelText?: string;
                    subject?: string;
                    threadRef?: string;
                  };
                  snippet: string;
                  subject: string;
                  text: string;
                  threadId: string;
                  to: Array<{ address: string; name: string | null }>;
                };
                guid: string;
                kind: "sendEmail";
              }
            | {
                kind: "sendContact";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                kind: "sendAttachment";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                guid?: string;
                kind: "sendAttachment";
                ok: true;
                slack?: {
                  clientKey?: string;
                  editedTs?: string;
                  files?: Array<{
                    height?: number;
                    id: string;
                    mimeType?: string;
                    name?: string;
                    size?: number;
                    thumbUrl?: string;
                    url?: string;
                    width?: number;
                  }>;
                  text: string;
                  threadTs?: string;
                  ts: string;
                  user: string;
                };
              }
            | {
                kind: "createFaceTimeLink";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                chatGuid: string;
                conversationId?: Id<"comma_conversations">;
                isGroup: boolean;
                kind: "createChat";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
                participants: Array<string>;
                service: "iMessage" | "SMS";
              }
            | {
                kind: "schedule";
                scheduled: {
                  chatGuid: string;
                  chatName: string;
                  error: string | null;
                  id: number;
                  sendAt: number;
                  sentAt: number | null;
                  status:
                    | "pending"
                    | "in-progress"
                    | "complete"
                    | "failed"
                    | "interrupted"
                    | "expired";
                  text: string;
                };
              }
            | {
                kind: "editScheduled";
                scheduled: {
                  chatGuid: string;
                  chatName: string;
                  error: string | null;
                  id: number;
                  sendAt: number;
                  sentAt: number | null;
                  status:
                    | "pending"
                    | "in-progress"
                    | "complete"
                    | "failed"
                    | "interrupted"
                    | "expired";
                  text: string;
                };
              }
            | {
                kind: "transcribe";
                transcript:
                  | { state: "not-requested" }
                  | { state: "working" }
                  | { state: "ready"; text: string }
                  | { detail: string; state: "unavailable" }
                  | { error: string; state: "failed" };
              }
            | {
                kind: "suggestions";
                suggestions: {
                  basedOnMessageGuid: string | null;
                  event: {
                    durationMinutes: number;
                    inviteEmails: Array<string>;
                    location: string | null;
                    start: string;
                    title: string;
                  } | null;
                  fallback: boolean;
                  generatedAt: number;
                  noReply: boolean;
                  recipeVersion: number;
                  selectedModel: "opus" | "terra";
                  servedModel: "opus" | "terra";
                  stale: boolean;
                  suggestions: Array<{
                    id: string;
                    kind: "text" | "reaction";
                    reaction: string | null;
                    strategy:
                      | "answer"
                      | "clarify"
                      | "advance"
                      | "defer"
                      | "decline"
                      | "close"
                      | "react";
                    targetMessageGuid: string | null;
                    targetMessagePreview: string | null;
                    targetPartIndex: number | null;
                    text: string;
                    vibe:
                      | "curious"
                      | "affirmative"
                      | "cautious"
                      | "boundary"
                      | "playful";
                  }>;
                };
              }
            | {
                contact: {
                  confidence: "high" | "medium" | "low";
                  name: string | null;
                  reasoning: string;
                };
                kind: "identify";
              }
            | { kind: "react"; ok: true }
            | { kind: "edit"; ok: true }
            | { kind: "unsend"; ok: true }
            | { kind: "delete"; ok: true }
            | { kind: "markRead"; ok: true }
            | { kind: "markUnread"; ok: true }
            | { kind: "settle"; ok: true }
            | { kind: "unsettle"; ok: true }
            | { kind: "pin"; ok: true }
            | { kind: "mute"; ok: true }
            | { kind: "rename"; ok: true }
            | { kind: "cancelScheduled"; ok: true }
            | { kind: "participant"; ok: true }
            | { kind: "leaveGroup"; ok: true }
            | { kind: "deleteChat"; ok: true }
            | { kind: "sendScheduledNow"; ok: true }
            | { kind: "typing"; ok: true }
            | { kind: "suggestionFeedback"; ok: true }
            | { kind: "clearSuggestionLearning"; ok: true }
            | { kind: "archive"; ok: true }
            | { kind: "unarchive"; ok: true }
            | { kind: "personSummary"; ok: true };
          resultGuid?: string;
          route?:
            | {
                accountId?: Id<"comma_accounts">;
                chatGuid: string;
                platform: "imessage";
              }
            | {
                accountId: Id<"comma_accounts">;
                channel: string;
                platform: "slack";
                threadTs?: string;
              }
            | {
                accountId: Id<"comma_accounts">;
                platform: "gmail";
                threadId: string;
              };
          status: "pending" | "claimed" | "sent" | "failed" | "unknown";
          updatedAt: number;
        }>
      >;
    };
    pendingSends: {
      cancelSend: FunctionReference<
        "mutation",
        "public",
        { clientKey: string },
        boolean
      >;
      retrySend: FunctionReference<
        "mutation",
        "public",
        { clientKey: string; clientSentAt?: number; retryKey: string },
        Id<"comma_outbox">
      >;
    };
    personSummaries: {
      get: FunctionReference<
        "query",
        "public",
        { conversationId: Id<"comma_conversations"> },
        {
          name: string;
          personId: Id<"people">;
          platforms: Array<"imessage" | "slack" | "gmail">;
          summary: {
            basedOnAt: number;
            generatedAt: number;
            model: string;
            points: Array<string>;
            text: string;
          } | null;
          threads: Array<{
            conversationId: Id<"comma_conversations">;
            kind: "dm" | "group" | "channel" | "thread" | "emailThread";
            lastMessageAt: number;
            platform: "imessage" | "slack" | "gmail";
            state: "needsYou" | "waiting";
            title: string;
          }>;
        } | null
      >;
    };
    presence: {
      presence: FunctionReference<
        "query",
        "public",
        { conversationId: Id<"comma_conversations"> },
        { expiresAt: number; peerTyping: boolean; updatedAt: number } | null
      >;
    };
    queries: {
      getConversation: FunctionReference<
        "query",
        "public",
        { conversationId: string },
        {
          _id: Id<"comma_conversations">;
          accountId?: Id<"comma_accounts">;
          contactsAvailable?: false;
          crm?: {
            is_favorite?: boolean;
            priority?: number;
            tags?: Array<string>;
          };
          displayName: string;
          flags?: {
            mutedUnresponded?: true;
            pinned?: true;
            unread?: true;
            unresponded?: true;
            waiting?: true;
          };
          gmail?: {
            archiveError?: string;
            bulk: boolean;
            historyId?: string;
            inInbox: boolean;
            subject: string;
            threadId: string;
            unread?: number;
          };
          groupPhotoUrl?: string;
          hasGroupPhoto?: true;
          isGroup?: true;
          isSpam?: true;
          kind?: "group" | "channel" | "thread" | "emailThread";
          known?: false;
          lastMessage?: {
            dateCreated: number;
            guid: string;
            hasAttachments?: true;
            isFromMe?: true;
            mentionsMe?: true;
            sendState?: "queued" | "sending" | "notSent" | "failed";
            senderName?: string;
            text: string;
          };
          later?: {
            followUp?: { at: number; due: boolean; since: number };
            returned?: {
              at: number;
              reason: "time" | "message";
              until: number;
            };
            snoozedUntil?: number;
          };
          participants: Array<{
            address: string;
            name?: string;
            photoUrl?: string;
          }>;
          platform?: "slack" | "gmail";
          primaryChatGuid?: string;
          searchNames?: Array<string>;
          slack?: {
            channel: string;
            following?: boolean;
            inChannel?: boolean;
            threadTs?: string;
          };
          thread?: { parentId?: Id<"comma_conversations">; replyCount: number };
          unread?: { count: number; firstAt: number };
          unreadCount?: number;
        } | null
      >;
      getDraft: FunctionReference<
        "query",
        "public",
        { conversationId: Id<"comma_conversations"> },
        {
          _creationTime: number;
          _id: Id<"comma_drafts">;
          agentChatId?: Id<"comma_agent_chats">;
          attachments?: Array<{
            filename: string;
            mimeType: string;
            size: number;
            storageId: Id<"_storage">;
            url: string | null;
          }>;
          conversationId: Id<"comma_conversations">;
          note?: string;
          source?: "user" | "agent";
          text: string;
          updatedAt: number;
        } | null
      >;
      getSuggestions: FunctionReference<
        "query",
        "public",
        { conversationId: Id<"comma_conversations"> },
        {
          _creationTime: number;
          _id: Id<"comma_suggestions">;
          anchorGuid: string;
          conversationId: Id<"comma_conversations">;
          createdAt: number;
          model?: "opus" | "terra";
          payload: {
            event: {
              durationMinutes: number;
              inviteEmails: Array<string>;
              location: string | null;
              start: string;
              title: string;
            } | null;
            fallback: boolean;
            noReply: boolean;
            recipeVersion: number;
            selectedModel: "opus" | "terra";
            servedModel: "opus" | "terra";
            suggestions: Array<{
              id: string;
              kind: "text" | "reaction";
              reaction: string | null;
              strategy: string;
              targetMessageGuid: string | null;
              targetMessagePreview: string | null;
              targetPartIndex: number | null;
              text: string;
              vibe: string;
            }>;
          };
        } | null
      >;
      listConversations: FunctionReference<
        "query",
        "public",
        {
          paginationOpts: {
            cursor: string | null;
            endCursor?: string | null;
            id?: number;
            maximumBytesRead?: number;
            maximumRowsRead?: number;
            numItems: number;
          };
        },
        {
          continueCursor: string;
          isDone: boolean;
          page: Array<{
            _id: Id<"comma_conversations">;
            accountId?: Id<"comma_accounts">;
            contactsAvailable?: false;
            crm?: {
              is_favorite?: boolean;
              priority?: number;
              tags?: Array<string>;
            };
            displayName: string;
            flags?: {
              mutedUnresponded?: true;
              pinned?: true;
              unread?: true;
              unresponded?: true;
              waiting?: true;
            };
            gmail?: {
              archiveError?: string;
              bulk: boolean;
              historyId?: string;
              inInbox: boolean;
              subject: string;
              threadId: string;
              unread?: number;
            };
            groupPhotoUrl?: string;
            hasGroupPhoto?: true;
            isGroup?: true;
            isSpam?: true;
            kind?: "group" | "channel" | "thread" | "emailThread";
            known?: false;
            lastMessage?: {
              dateCreated: number;
              guid: string;
              hasAttachments?: true;
              isFromMe?: true;
              mentionsMe?: true;
              sendState?: "queued" | "sending" | "notSent" | "failed";
              senderName?: string;
              text: string;
            };
            later?: {
              followUp?: { at: number; due: boolean; since: number };
              returned?: {
                at: number;
                reason: "time" | "message";
                until: number;
              };
              snoozedUntil?: number;
            };
            participants: Array<{
              address: string;
              name?: string;
              photoUrl?: string;
            }>;
            platform?: "slack" | "gmail";
            primaryChatGuid?: string;
            searchNames?: Array<string>;
            slack?: {
              channel: string;
              following?: boolean;
              inChannel?: boolean;
              threadTs?: string;
            };
            thread?: {
              parentId?: Id<"comma_conversations">;
              replyCount: number;
            };
            unread?: { count: number; firstAt: number };
            unreadCount?: number;
          }>;
          pageStatus?: "SplitRecommended" | "SplitRequired" | null;
          splitCursor?: string | null;
        }
      >;
      listDrafts: FunctionReference<
        "query",
        "public",
        {},
        Array<{
          attachmentCount: number;
          conversationId: Id<"comma_conversations">;
          note?: string;
          source: "user" | "agent";
          text: string;
          updatedAt: number;
        }>
      >;
      listEmailThreads: FunctionReference<
        "query",
        "public",
        {
          paginationOpts: {
            cursor: string | null;
            endCursor?: string | null;
            id?: number;
            maximumBytesRead?: number;
            maximumRowsRead?: number;
            numItems: number;
          };
        },
        {
          continueCursor: string;
          isDone: boolean;
          page: Array<{
            _id: Id<"comma_conversations">;
            accountId?: Id<"comma_accounts">;
            contactsAvailable?: false;
            crm?: {
              is_favorite?: boolean;
              priority?: number;
              tags?: Array<string>;
            };
            displayName: string;
            flags?: {
              mutedUnresponded?: true;
              pinned?: true;
              unread?: true;
              unresponded?: true;
              waiting?: true;
            };
            gmail?: {
              archiveError?: string;
              bulk: boolean;
              historyId?: string;
              inInbox: boolean;
              subject: string;
              threadId: string;
              unread?: number;
            };
            groupPhotoUrl?: string;
            hasGroupPhoto?: true;
            isGroup?: true;
            isSpam?: true;
            kind?: "group" | "channel" | "thread" | "emailThread";
            known?: false;
            lastMessage?: {
              dateCreated: number;
              guid: string;
              hasAttachments?: true;
              isFromMe?: true;
              mentionsMe?: true;
              sendState?: "queued" | "sending" | "notSent" | "failed";
              senderName?: string;
              text: string;
            };
            later?: {
              followUp?: { at: number; due: boolean; since: number };
              returned?: {
                at: number;
                reason: "time" | "message";
                until: number;
              };
              snoozedUntil?: number;
            };
            participants: Array<{
              address: string;
              name?: string;
              photoUrl?: string;
            }>;
            platform?: "slack" | "gmail";
            primaryChatGuid?: string;
            searchNames?: Array<string>;
            slack?: {
              channel: string;
              following?: boolean;
              inChannel?: boolean;
              threadTs?: string;
            };
            thread?: {
              parentId?: Id<"comma_conversations">;
              replyCount: number;
            };
            unread?: { count: number; firstAt: number };
            unreadCount?: number;
          }>;
          pageStatus?: "SplitRecommended" | "SplitRequired" | null;
          splitCursor?: string | null;
        }
      >;
      listMessages: FunctionReference<
        "query",
        "public",
        {
          conversationId: string;
          paginationOpts: {
            cursor: string | null;
            endCursor?: string | null;
            id?: number;
            maximumBytesRead?: number;
            maximumRowsRead?: number;
            numItems: number;
          };
        },
        {
          continueCursor: string;
          isDone: boolean;
          page: Array<{
            _creationTime: number;
            _id: Id<"comma_messages">;
            accountId?: Id<"comma_accounts">;
            attachmentGuids: Array<string>;
            attachments: Array<{
              _creationTime: number;
              _id: Id<"comma_attachments">;
              accountId?: Id<"comma_accounts">;
              conversationId: Id<"comma_conversations">;
              filename?: string;
              gmail?: { contentId?: string; inline: boolean; partId: string };
              guid: string;
              height?: number;
              hideAttachment: boolean;
              imessage?: {
                isOnDisk: boolean;
                isSticker: boolean;
                transferName?: string;
                transferState?: number;
                uti?: string;
              };
              isOnDisk?: boolean;
              isSticker?: boolean;
              messageGuid: string;
              mimeType?: string;
              originalStorageId?: Id<"_storage">;
              originalUrl: string | null;
              platform?: "imessage" | "slack" | "gmail";
              sourceVersion: number;
              thumbStorageId?: Id<"_storage">;
              thumbUrl: string | null;
              totalBytes?: number;
              transcript?: string;
              transcriptDetail?: string;
              transcriptError?: string;
              transcriptState?:
                | "not-requested"
                | "working"
                | "ready"
                | "unavailable"
                | "failed";
              transferName?: string;
              transferState?: number;
              uti?: string;
              width?: number;
            }>;
            chatGuid?: string;
            clientKey?: string;
            conversationId: Id<"comma_conversations">;
            dateCreated: number;
            dateDelivered?: number;
            dateEdited?: number;
            dateRead?: number;
            dateRetracted?: number;
            edited: boolean;
            error?: number;
            gmail?: {
              blockedImages?: number;
              bulk: boolean;
              cc: Array<{ address: string; name: string | null }>;
              from: { address: string; name: string | null };
              replyTo?: Array<{ address: string; name: string | null }>;
              html?: string;
              to: Array<{ address: string; name: string | null }>;
            };
            guid: string;
            imessage?: {
              chatGuid: string;
              error: number;
              isAssociatedMessage: boolean;
              isSpam?: boolean;
              sendEffect?: string;
              service: "iMessage" | "SMS";
              special?:
                | { kind: "contact"; name: string | null }
                | { kind: "location" }
                | { kind: "apple-cash" }
                | { kind: "poll" }
                | { kind: "unknown"; label: string };
            };
            isFromMe: boolean;
            isGroupEvent: boolean;
            isSpam?: boolean;
            isTapback?: boolean;
            mentions: Array<{ address: string; length: number; start: number }>;
            mentionsMe?: boolean;
            modelText?: string;
            platform?: "imessage" | "slack" | "gmail";
            reactions: Array<{
              emoji?: string;
              isFromMe: boolean;
              key: string;
              senderAddress: string | null;
              senderName: string | null;
              type?: string;
            }>;
            replyCount?: number;
            replyToFromMe?: boolean;
            replyToGuid?: string;
            replyToPreview?: string;
            retracted: boolean;
            sendEffect?: string;
            sendState?: "queued" | "sending" | "notSent" | "failed";
            sender?: { address: string; name: string | null };
            service?: "iMessage" | "SMS";
            sourceVersion: number;
            special?:
              | { kind: "contact"; name: string | null }
              | { kind: "location" }
              | { kind: "apple-cash" }
              | { kind: "poll" }
              | { kind: "unknown"; label: string };
            subject?: string;
            tapback?: {
              emoji?: string;
              reaction: string;
              remove: boolean;
              targetGuid: string;
            };
            tapbackTargetGuid?: string;
            text: string;
            thread?: {
              conversationId: Id<"comma_conversations">;
              replyCount: number;
            };
            threadRef?: string;
          }>;
          pageStatus?: "SplitRecommended" | "SplitRequired" | null;
          splitCursor?: string | null;
        }
      >;
      listScheduled: FunctionReference<
        "query",
        "public",
        {},
        Array<{
          _creationTime: number;
          _id: Id<"comma_scheduled">;
          accountId?: Id<"comma_accounts">;
          bbId?: number;
          chatGuid?: string;
          conversationId?: Id<"comma_conversations">;
          error?: string;
          payload?: {
            email?: {
              attachments?: Array<{
                filename: string;
                mimeType: string;
                storageId: Id<"_storage">;
              }>;
              cc: Array<string>;
              subject: string;
              to: Array<string>;
            };
            kind: "send";
            mentions?: Array<{
              address: string;
              length: number;
              start: number;
            }>;
            replyToGuid?: string;
            replyToPart?: number;
            text: string;
          };
          platform?: "imessage" | "slack" | "gmail";
          sendAt: number;
          sentAt?: number;
          status:
            | "pending"
            | "in-progress"
            | "complete"
            | "failed"
            | "interrupted"
            | "expired";
          text: string;
          updatedAt: number;
        }>
      >;
      resolveChat: FunctionReference<
        "query",
        "public",
        { chatGuid: string },
        {
          _id: Id<"comma_conversations">;
          accountId?: Id<"comma_accounts">;
          contactsAvailable?: false;
          crm?: {
            is_favorite?: boolean;
            priority?: number;
            tags?: Array<string>;
          };
          displayName: string;
          flags?: {
            mutedUnresponded?: true;
            pinned?: true;
            unread?: true;
            unresponded?: true;
            waiting?: true;
          };
          gmail?: {
            archiveError?: string;
            bulk: boolean;
            historyId?: string;
            inInbox: boolean;
            subject: string;
            threadId: string;
            unread?: number;
          };
          groupPhotoUrl?: string;
          hasGroupPhoto?: true;
          isGroup?: true;
          isSpam?: true;
          kind?: "group" | "channel" | "thread" | "emailThread";
          known?: false;
          lastMessage?: {
            dateCreated: number;
            guid: string;
            hasAttachments?: true;
            isFromMe?: true;
            mentionsMe?: true;
            sendState?: "queued" | "sending" | "notSent" | "failed";
            senderName?: string;
            text: string;
          };
          later?: {
            followUp?: { at: number; due: boolean; since: number };
            returned?: {
              at: number;
              reason: "time" | "message";
              until: number;
            };
            snoozedUntil?: number;
          };
          participants: Array<{
            address: string;
            name?: string;
            photoUrl?: string;
          }>;
          platform?: "slack" | "gmail";
          primaryChatGuid?: string;
          searchNames?: Array<string>;
          slack?: {
            channel: string;
            following?: boolean;
            inChannel?: boolean;
            threadTs?: string;
          };
          thread?: { parentId?: Id<"comma_conversations">; replyCount: number };
          unread?: { count: number; firstAt: number };
          unreadCount?: number;
        } | null
      >;
      searchMessages: FunctionReference<
        "query",
        "public",
        {
          conversationId?: Id<"comma_conversations">;
          exceptPlatform?: "imessage" | "slack" | "gmail";
          from?: "me" | "them";
          platform?: "imessage" | "slack" | "gmail";
          query: string;
        },
        Array<{
          _creationTime: number;
          _id: Id<"comma_messages">;
          accountId?: Id<"comma_accounts">;
          attachmentGuids: Array<string>;
          chatGuid?: string;
          clientKey?: string;
          conversationId: Id<"comma_conversations">;
          dateCreated: number;
          dateDelivered?: number;
          dateEdited?: number;
          dateRead?: number;
          dateRetracted?: number;
          edited: boolean;
          error?: number;
          gmail?: {
            blockedImages?: number;
            bulk: boolean;
            cc: Array<{ address: string; name: string | null }>;
            from: { address: string; name: string | null };
            replyTo?: Array<{ address: string; name: string | null }>;
            html?: string;
            to: Array<{ address: string; name: string | null }>;
          };
          guid: string;
          imessage?: {
            chatGuid: string;
            error: number;
            isAssociatedMessage: boolean;
            isSpam?: boolean;
            sendEffect?: string;
            service: "iMessage" | "SMS";
            special?:
              | { kind: "contact"; name: string | null }
              | { kind: "location" }
              | { kind: "apple-cash" }
              | { kind: "poll" }
              | { kind: "unknown"; label: string };
          };
          isFromMe: boolean;
          isGroupEvent: boolean;
          isSpam?: boolean;
          isTapback?: boolean;
          mentions: Array<{ address: string; length: number; start: number }>;
          mentionsMe?: boolean;
          modelText?: string;
          platform?: "imessage" | "slack" | "gmail";
          reactions: Array<{
            emoji?: string;
            isFromMe: boolean;
            key: string;
            senderAddress: string | null;
            senderName: string | null;
            type?: string;
          }>;
          replyCount?: number;
          replyToFromMe?: boolean;
          replyToGuid?: string;
          replyToPreview?: string;
          retracted: boolean;
          sendEffect?: string;
          sendState?: "queued" | "sending" | "notSent" | "failed";
          sender?: { address: string; name: string | null };
          service?: "iMessage" | "SMS";
          sourceVersion: number;
          special?:
            | { kind: "contact"; name: string | null }
            | { kind: "location" }
            | { kind: "apple-cash" }
            | { kind: "poll" }
            | { kind: "unknown"; label: string };
          subject?: string;
          tapback?: {
            emoji?: string;
            reaction: string;
            remove: boolean;
            targetGuid: string;
          };
          tapbackTargetGuid?: string;
          text: string;
          threadRef?: string;
        }>
      >;
      syncStatus: FunctionReference<
        "query",
        "public",
        {},
        Array<{
          _creationTime: number;
          _id: Id<"comma_sync_state">;
          accountId?: Id<"comma_accounts">;
          counts?: Record<string, number>;
          cursor?: string;
          key: string;
          lastEventAt?: number;
          lastReconcileAt?: number;
          updatedAt: number;
        }>
      >;
    };
    scheduledSends: {
      cancel: FunctionReference<
        "mutation",
        "public",
        { scheduledId: Id<"comma_scheduled"> },
        null
      >;
      edit: FunctionReference<
        "mutation",
        "public",
        { scheduledId: Id<"comma_scheduled">; sendAt: number; text: string },
        null
      >;
      schedule: FunctionReference<
        "mutation",
        "public",
        {
          conversationId: Id<"comma_conversations">;
          payload: {
            email?: {
              attachments?: Array<{
                filename: string;
                mimeType: string;
                storageId: Id<"_storage">;
              }>;
              cc: Array<string>;
              subject: string;
              to: Array<string>;
            };
            kind: "send";
            mentions?: Array<{
              address: string;
              length: number;
              start: number;
            }>;
            replyToGuid?: string;
            replyToPart?: number;
            text: string;
          };
          sendAt: number;
        },
        Id<"comma_scheduled">
      >;
      sendNow: FunctionReference<
        "mutation",
        "public",
        { scheduledId: Id<"comma_scheduled"> },
        null
      >;
    };
    slackAuth: {
      disconnectSlack: FunctionReference<
        "action",
        "public",
        { accountId: Id<"comma_accounts"> },
        null
      >;
      startSlackConnect: FunctionReference<"action", "public", {}, string>;
    };
    slackChannels: {
      listSlackChannels: FunctionReference<
        "action",
        "public",
        { accountId: Id<"comma_accounts"> },
        Array<{
          following: boolean;
          id: string;
          isPrivate: boolean;
          name: string;
        }>
      >;
      setSlackChannel: FunctionReference<
        "mutation",
        "public",
        {
          accountId: Id<"comma_accounts">;
          channel: string;
          following: boolean;
          name: string;
        },
        null
      >;
    };
    suggestions: {
      aiStatus: FunctionReference<
        "query",
        "public",
        {},
        {
          agentHeartbeatAt: number | null;
          reactionSuggestions: boolean;
          suggestions: boolean;
        }
      >;
      getSuggestions: FunctionReference<
        "query",
        "public",
        {
          chatGuid?: string;
          conversationId?: Id<"comma_conversations">;
          model: "opus" | "terra";
        },
        {
          _creationTime: number;
          _id: Id<"comma_suggestions">;
          anchorGuid: string;
          conversationId: Id<"comma_conversations">;
          createdAt: number;
          model?: "opus" | "terra";
          payload: {
            event: {
              durationMinutes: number;
              inviteEmails: Array<string>;
              location: string | null;
              start: string;
              title: string;
            } | null;
            fallback: boolean;
            noReply: boolean;
            recipeVersion: number;
            selectedModel: "opus" | "terra";
            servedModel: "opus" | "terra";
            suggestions: Array<{
              id: string;
              kind: "text" | "reaction";
              reaction: string | null;
              strategy: string;
              targetMessageGuid: string | null;
              targetMessagePreview: string | null;
              targetPartIndex: number | null;
              text: string;
              vibe: string;
            }>;
          };
        } | null
      >;
    };
    talkItems: {
      forConversation: FunctionReference<
        "query",
        "public",
        { conversationId: Id<"comma_conversations"> },
        {
          hasAgentDraft: boolean;
          items: Array<{
            _id: Id<"comma_talk_items">;
            bot: string;
            due?: string;
            itemId: string;
            points?: Array<string>;
            why: string;
          }>;
        }
      >;
      listOpen: FunctionReference<
        "query",
        "public",
        {},
        Array<{
          bots: Array<string>;
          conversationId: Id<"comma_conversations">;
          count: number;
          due?: string;
          why: string;
        }>
      >;
      listOpenPeople: FunctionReference<
        "query",
        "public",
        {},
        Array<{
          bots: Array<string>;
          count: number;
          displayName: string;
          due?: string;
          email?: string;
          items: Array<{
            _id: Id<"comma_talk_items">;
            bot: string;
            due?: string;
            itemId: string;
            points?: Array<string>;
            why: string;
          }>;
          personId: Id<"people">;
          phone?: string;
          why: string;
        }>
      >;
      markDone: FunctionReference<
        "mutation",
        "public",
        { ids: Array<Id<"comma_talk_items">> },
        null
      >;
    };
    today: {
      get: FunctionReference<
        "query",
        "public",
        { day: string },
        {
          cleared: Array<{
            at: number;
            conversationId: Id<"comma_conversations">;
          }>;
          day: string;
          dayStart: number;
          queue: {
            brief: string;
            candidateCount?: number;
            groups: Array<{ context: string; id: string; title: string }>;
            items: Array<{
              anchor?: string;
              conversationId: Id<"comma_conversations">;
              group: string;
              rank: number;
              reason: string;
            }>;
            model: string;
            openAtSnapshot: Array<Id<"comma_conversations">>;
            readCount: number;
            session?: { id: string; startedAt: number; updates: number };
            snapshotAt: number;
          } | null;
          run:
            | {
                attempt: number;
                mode?: "update" | "fresh";
                requestedAt: number;
                source: "schedule" | "user";
                status: "requested";
              }
            | {
                attempt: number;
                claimId: string;
                mode?: "update" | "fresh";
                requestedAt: number;
                source: "schedule" | "user";
                startedAt: number;
                status: "building";
              }
            | {
                attempt: number;
                finishedAt: number;
                mode?: "update" | "fresh";
                source: "schedule" | "user";
                status: "done";
              }
            | {
                attempt: number;
                error: string;
                failedAt: number;
                mode?: "update" | "fresh";
                source: "schedule" | "user";
                status: "failed";
              };
        } | null
      >;
      pendingBuild: FunctionReference<
        "query",
        "public",
        { bridgeKey: string },
        { attempt: number; day: string } | null
      >;
      requestBuild: FunctionReference<
        "mutation",
        "public",
        { day: string; dayStart: number; mode?: "update" | "fresh" },
        | {
            attempt: number;
            mode?: "update" | "fresh";
            requestedAt: number;
            source: "schedule" | "user";
            status: "requested";
          }
        | {
            attempt: number;
            claimId: string;
            mode?: "update" | "fresh";
            requestedAt: number;
            source: "schedule" | "user";
            startedAt: number;
            status: "building";
          }
        | {
            attempt: number;
            finishedAt: number;
            mode?: "update" | "fresh";
            source: "schedule" | "user";
            status: "done";
          }
        | {
            attempt: number;
            error: string;
            failedAt: number;
            mode?: "update" | "fresh";
            source: "schedule" | "user";
            status: "failed";
          }
      >;
    };
    triage: {
      markRead: FunctionReference<
        "mutation",
        "public",
        { at: number; conversationId: Id<"comma_conversations"> },
        Id<"comma_outbox">
      >;
      markUnread: FunctionReference<
        "mutation",
        "public",
        { conversationId: Id<"comma_conversations"> },
        null
      >;
      setMuted: FunctionReference<
        "mutation",
        "public",
        { conversationId: Id<"comma_conversations">; muted: boolean },
        null
      >;
      setPinned: FunctionReference<
        "mutation",
        "public",
        { conversationId: Id<"comma_conversations">; pinned: boolean },
        null
      >;
      settle: FunctionReference<
        "mutation",
        "public",
        { anchor?: string; conversationId: Id<"comma_conversations"> },
        Id<"comma_outbox"> | null
      >;
      unsettle: FunctionReference<
        "mutation",
        "public",
        { conversationId: Id<"comma_conversations"> },
        null
      >;
    };
    uploads: {
      finalizeUpload: FunctionReference<
        "mutation",
        "public",
        { filename: string; mimeType: string; storageId: Id<"_storage"> },
        Id<"comma_uploads">
      >;
      generateAttachmentUploadUrl: FunctionReference<
        "mutation",
        "public",
        {},
        string
      >;
    };
  };
  dashboard: {
    queries: {
      getDashboardStats: {
        getDashboardStats: FunctionReference<
          "query",
          "public",
          { now?: number; timezoneOffsetMinutes?: number },
          any
        >;
      };
    };
  };
  identity: {
    airtableSearch: {
      searchAirtableHumans: FunctionReference<
        "action",
        "public",
        { key?: string; query: string },
        any
      >;
    };
    crm: {
      addChatTag: FunctionReference<
        "mutation",
        "public",
        {
          chatGuid?: string;
          conversationId?: Id<"comma_conversations">;
          key?: string;
          tag: string;
        },
        any
      >;
      addTag: FunctionReference<
        "mutation",
        "public",
        { key?: string; personId: Id<"people">; tag: string },
        any
      >;
      removeChatTag: FunctionReference<
        "mutation",
        "public",
        {
          chatGuid?: string;
          conversationId?: Id<"comma_conversations">;
          key?: string;
          tag: string;
        },
        any
      >;
      removeTag: FunctionReference<
        "mutation",
        "public",
        { key?: string; personId: Id<"people">; tag: string },
        any
      >;
      setChatFavorite: FunctionReference<
        "mutation",
        "public",
        {
          chatGuid?: string;
          conversationId?: Id<"comma_conversations">;
          is_favorite: boolean;
          key?: string;
        },
        any
      >;
      setChatPriority: FunctionReference<
        "mutation",
        "public",
        {
          chatGuid?: string;
          conversationId?: Id<"comma_conversations">;
          key?: string;
          priority?: number | null;
        },
        any
      >;
      setFavorite: FunctionReference<
        "mutation",
        "public",
        { is_favorite: boolean; key?: string; personId: Id<"people"> },
        any
      >;
      setNotes: FunctionReference<
        "mutation",
        "public",
        { key?: string; notes: string; personId: Id<"people"> },
        any
      >;
      setPriority: FunctionReference<
        "mutation",
        "public",
        { key?: string; personId: Id<"people">; priority?: number | null },
        any
      >;
    };
    events: {
      linkEvent: FunctionReference<
        "mutation",
        "public",
        {
          airtable_event_id: string;
          chatGuid?: string;
          conversationId?: Id<"comma_conversations">;
          event_name: string;
          key?: string;
          personId?: Id<"people">;
          start_date?: string;
        },
        any
      >;
      searchEvents: FunctionReference<
        "action",
        "public",
        { key?: string; query: string },
        any
      >;
      unlinkEvent: FunctionReference<
        "mutation",
        "public",
        { key?: string; linkId: Id<"event_links"> },
        any
      >;
    };
    guestList: {
      addToGuestList: FunctionReference<
        "action",
        "public",
        {
          email: string;
          eventId: string;
          firstName: string;
          key?: string;
          lastName: string;
        },
        any
      >;
      upcomingGuestLists: FunctionReference<
        "action",
        "public",
        { key?: string },
        any
      >;
    };
    mutations: {
      addHandle: FunctionReference<
        "mutation",
        "public",
        { handle: string; key?: string; personId: Id<"people"> },
        any
      >;
      addPersonFromAirtable: FunctionReference<
        "mutation",
        "public",
        {
          display_name?: string;
          email?: string;
          emails?: Array<string>;
          first_name?: string;
          key?: string;
          last_name?: string;
          phone?: string;
          phones?: Array<string>;
          record_id: string;
        },
        any
      >;
      createPerson: FunctionReference<
        "mutation",
        "public",
        {
          display_name?: string;
          first_name?: string;
          handle: string;
          key?: string;
          last_name?: string;
          nickname?: string;
          organization?: string;
        },
        any
      >;
      markNotDuplicate: FunctionReference<
        "mutation",
        "public",
        { key?: string; otherId: Id<"people">; personId: Id<"people"> },
        any
      >;
      mergePeople: FunctionReference<
        "mutation",
        "public",
        { keepId: Id<"people">; key?: string; mergeId: Id<"people"> },
        any
      >;
      renamePerson: FunctionReference<
        "mutation",
        "public",
        {
          display_name?: string;
          first_name?: string;
          key?: string;
          last_name?: string;
          nickname?: string;
          organization?: string;
          personId: Id<"people">;
        },
        any
      >;
      setPrimaryHandle: FunctionReference<
        "mutation",
        "public",
        { handle: string; key?: string; personId: Id<"people"> },
        any
      >;
    };
    queries: {
      chatCrm: FunctionReference<
        "query",
        "public",
        {
          chatGuids?: Array<string>;
          conversationIds?: Array<Id<"comma_conversations">>;
          key?: string;
        },
        any
      >;
      listPeople: FunctionReference<"query", "public", { key?: string }, any>;
      listTags: FunctionReference<"query", "public", { key?: string }, any>;
      nameDirectory: FunctionReference<
        "query",
        "public",
        { key?: string },
        any
      >;
      searchContacts: FunctionReference<
        "query",
        "public",
        { key?: string; limit?: number; q: string },
        Array<{ address: string; is_favorite?: boolean; name: string }>
      >;
      searchPeople: FunctionReference<
        "query",
        "public",
        { key?: string; limit?: number; name: string },
        any
      >;
      topLinkedPeople: FunctionReference<
        "query",
        "public",
        { key?: string; limit?: number },
        any
      >;
      whoIs: FunctionReference<
        "query",
        "public",
        { handle: string; key?: string },
        any
      >;
    };
  };
  routines: {
    actions: {
      clearAllPendingRoutineTasks: {
        clearAllPendingRoutineTasks: FunctionReference<
          "action",
          "public",
          any,
          any
        >;
      };
      skipRoutineTask: {
        skipRoutineTask: FunctionReference<
          "action",
          "public",
          { routineTaskId: Id<"routineTasks"> },
          any
        >;
      };
    };
    queries: {
      getPendingRoutineTasks: {
        getPendingRoutineTasks: FunctionReference<"query", "public", any, any>;
      };
      getRoutineGenerationStatus: {
        getRoutineGenerationStatus: FunctionReference<
          "query",
          "public",
          { now?: number },
          any
        >;
      };
      getRoutinesByProject: {
        getRoutinesByProject: FunctionReference<
          "query",
          "public",
          { includeDeferred?: boolean; projectId: string },
          any
        >;
      };
      getRoutinesByView: {
        getRoutinesByView: FunctionReference<
          "query",
          "public",
          { list: { type: "routines"; view: string } },
          any
        >;
      };
      getRoutineStats: {
        getRoutineStats: FunctionReference<
          "query",
          "public",
          { now?: number; routineId: Id<"routines"> },
          any
        >;
      };
      getRoutineTaskByTodoistId: {
        getRoutineTaskByTodoistIdPublic: FunctionReference<
          "query",
          "public",
          { todoistTaskId: string },
          any
        >;
      };
    };
  };
  saved: {
    public: {
      list: FunctionReference<
        "query",
        "public",
        {
          paginationOpts: {
            cursor: string | null;
            endCursor?: string | null;
            id?: number;
            maximumBytesRead?: number;
            maximumRowsRead?: number;
            numItems: number;
          };
          status?: "new" | "kept" | "done" | "dropped";
          tag?: string;
        },
        {
          continueCursor: string;
          isDone: boolean;
          page: Array<{
            _creationTime: number;
            _id: Id<"saved_items">;
            author?: string;
            collections: Array<string>;
            links: Array<string>;
            media: Array<{
              height?: number;
              src: string;
              storage_id?: Id<"_storage">;
              type: "image" | "video";
              url: string;
              width?: number;
            }>;
            notes?: string;
            platform: "x" | "instagram";
            platform_id: string;
            posted_at?: string;
            processed_at?: string;
            saved_at: string;
            status: "new" | "kept" | "done" | "dropped";
            suggestion?:
              | "read later"
              | "try this tool"
              | "add to a project"
              | "drop";
            summary?: string;
            tags: Array<string>;
            text?: string;
            triaged_at?: string;
            url: string;
          }>;
          pageStatus?: "SplitRecommended" | "SplitRequired" | null;
          splitCursor?: string | null;
        }
      >;
      listByTag: FunctionReference<
        "query",
        "public",
        {
          limit?: number;
          status?: "new" | "kept" | "done" | "dropped";
          tag: string;
        },
        {
          hasMore: boolean;
          items: Array<{
            _creationTime: number;
            _id: Id<"saved_items">;
            author?: string;
            collections: Array<string>;
            links: Array<string>;
            media: Array<{
              height?: number;
              src: string;
              storage_id?: Id<"_storage">;
              type: "image" | "video";
              url: string;
              width?: number;
            }>;
            notes?: string;
            platform: "x" | "instagram";
            platform_id: string;
            posted_at?: string;
            processed_at?: string;
            saved_at: string;
            status: "new" | "kept" | "done" | "dropped";
            suggestion?:
              | "read later"
              | "try this tool"
              | "add to a project"
              | "drop";
            summary?: string;
            tags: Array<string>;
            text?: string;
            triaged_at?: string;
            url: string;
          }>;
        }
      >;
      setNotes: FunctionReference<
        "mutation",
        "public",
        { id: Id<"saved_items">; notes: string },
        any
      >;
      setStatus: FunctionReference<
        "mutation",
        "public",
        { id: Id<"saved_items">; status: "new" | "kept" | "done" | "dropped" },
        any
      >;
      tagCounts: FunctionReference<
        "query",
        "public",
        { status?: "new" | "kept" | "done" | "dropped" },
        Array<{ count: number; tag: string }>
      >;
    };
  };
  todoist: {
    actions: {
      archiveProject: {
        archiveProject: FunctionReference<
          "action",
          "public",
          { projectId: string },
          any
        >;
      };
      clearAllData: {
        clearAllData: FunctionReference<"action", "public", {}, any>;
      };
      completeTask: {
        completeTask: FunctionReference<
          "action",
          "public",
          { todoistId: string },
          any
        >;
      };
      createProject: {
        createProject: FunctionReference<
          "action",
          "public",
          {
            color?: string;
            isFavorite?: boolean;
            name: string;
            parentId?: string;
            viewStyle?: "list" | "board" | "calendar";
          },
          any
        >;
      };
      createTask: {
        createTask: FunctionReference<
          "action",
          "public",
          {
            content: string;
            deadlineDate?: string;
            deadlineLang?: string;
            description?: string;
            due?: {
              date: string;
              datetime?: string;
              string?: string;
              timezone?: string;
            };
            labels?: Array<string>;
            priority?: number;
            projectId?: string;
            sectionId?: string;
          },
          any
        >;
      };
      deleteTask: {
        deleteTask: FunctionReference<
          "action",
          "public",
          { taskId: string },
          any
        >;
      };
      ensureProjectMetadataTask: {
        ensureProjectMetadataTask: FunctionReference<
          "action",
          "public",
          { projectId: string },
          any
        >;
      };
      moveProject: {
        moveProject: FunctionReference<
          "action",
          "public",
          { childOrder: number; parentId?: string | null; projectId: string },
          any
        >;
      };
      moveTask: {
        moveTask: FunctionReference<
          "action",
          "public",
          {
            parentId?: string;
            projectId?: string;
            sectionId?: string;
            todoistId: string;
          },
          any
        >;
      };
      performIncrementalSync: {
        performIncrementalSync: FunctionReference<"action", "public", any, any>;
      };
      refreshProjectMetadata: {
        refreshProjectMetadata: FunctionReference<
          "action",
          "public",
          { projectId?: string },
          any
        >;
      };
      unarchiveProject: {
        unarchiveProject: FunctionReference<
          "action",
          "public",
          { projectId: string },
          any
        >;
      };
      updateProject: {
        updateProject: FunctionReference<
          "action",
          "public",
          {
            color?: string;
            isFavorite?: boolean;
            name?: string;
            projectId: string;
            viewStyle?: "list" | "board" | "calendar";
          },
          any
        >;
      };
      updateProjectMetadata: {
        batchUpdateProjectMetadata: FunctionReference<
          "action",
          "public",
          {
            updates: Array<{
              description?: string;
              priority?: 1 | 2 | 3 | 4;
              projectId: string;
              projectType?: "area-of-responsibility" | "project-type";
              scheduledDate?: string;
            }>;
          },
          any
        >;
        resetProjectMetadata: FunctionReference<
          "action",
          "public",
          { projectId: string },
          any
        >;
        updateProjectMetadata: FunctionReference<
          "action",
          "public",
          {
            description?: string;
            priority?: 1 | 2 | 3 | 4;
            projectId: string;
            projectType?: "area-of-responsibility" | "project-type";
            scheduledDate?: string;
          },
          any
        >;
      };
      updateProjectMetadataDescription: {
        updateProjectMetadataDescription: FunctionReference<
          "action",
          "public",
          { description: string; projectId: string },
          any
        >;
      };
      updateProjectMetadataPriority: {
        updateProjectMetadataPriority: FunctionReference<
          "action",
          "public",
          { priority: 1 | 2 | 3 | 4; projectId: string },
          any
        >;
      };
      updateProjectName: {
        updateProjectName: FunctionReference<
          "action",
          "public",
          { name: string; projectId: string },
          any
        >;
      };
      updateProjectType: {
        updateProjectType: FunctionReference<
          "action",
          "public",
          {
            projectId: string;
            projectType: "area-of-responsibility" | "project-type" | null;
          },
          any
        >;
      };
      updateTask: {
        updateTask: FunctionReference<
          "action",
          "public",
          {
            content?: string;
            deadlineDate?: string | null;
            deadlineLang?: string | null;
            description?: string;
            dueDate?: string;
            dueDatetime?: string;
            dueString?: string;
            labels?: Array<string>;
            priority?: number;
            todoistId: string;
          },
          any
        >;
      };
    };
    computed: {
      queries: {
        getAllListCounts: {
          getAllListCounts: FunctionReference<
            "query",
            "public",
            { now?: number; timezoneOffsetMinutes?: number },
            any
          >;
        };
        getProjectsByPriority: {
          getProjectsByPriority: FunctionReference<
            "query",
            "public",
            { includeStats?: boolean; priority: number },
            any
          >;
        };
        getProjectsWithMetadata: {
          getProjectsWithMetadata: FunctionReference<
            "query",
            "public",
            { includeDeleted?: boolean },
            any
          >;
        };
      };
    };
    debug: {
      getCompletedItems: FunctionReference<"query", "public", any, any>;
      getDeletedItems: FunctionReference<"query", "public", any, any>;
      getDeletedLabels: FunctionReference<"query", "public", any, any>;
      getItemByTodoistId: FunctionReference<
        "query",
        "public",
        { todoistId: string },
        any
      >;
      getItemStats: FunctionReference<"query", "public", any, any>;
      getLabelByName: FunctionReference<
        "query",
        "public",
        { name: string },
        any
      >;
      getProjectByName: FunctionReference<
        "query",
        "public",
        { name: string },
        any
      >;
      getRawSyncData: FunctionReference<"query", "public", any, any>;
      getRecentlyModifiedItems: FunctionReference<"query", "public", any, any>;
      getSectionByName: FunctionReference<
        "query",
        "public",
        { name: string },
        any
      >;
      searchItemByContent: FunctionReference<
        "query",
        "public",
        { searchTerm: string },
        any
      >;
    };
    queries: {
      getActiveItems: {
        getActiveItems: FunctionReference<
          "query",
          "public",
          {
            assigneeFilter?:
              | "all"
              | "unassigned"
              | "assigned-to-me"
              | "assigned-to-others"
              | "not-assigned-to-others";
            combineDueAndDeadline?: boolean;
            includeDeadlines?: boolean;
            limit?: number;
            now?: number;
            projectId?: string;
            timeFilter?:
              | "overdue"
              | "today"
              | "tomorrow"
              | "next7days"
              | "future"
              | "none"
              | "all";
          },
          any
        >;
      };
      getAllProjects: {
        getAllProjects: FunctionReference<
          "query",
          "public",
          { limit?: number },
          any
        >;
      };
      getDueNext7DaysItems: {
        getDueNext7DaysItems: FunctionReference<
          "query",
          "public",
          {
            assigneeFilter?:
              | "all"
              | "unassigned"
              | "assigned-to-me"
              | "assigned-to-others"
              | "not-assigned-to-others";
            limit?: number;
            now?: number;
            projectId?: string;
            timezoneOffsetMinutes?: number;
          },
          any
        >;
      };
      getDueTodayItems: {
        getDueTodayItems: FunctionReference<
          "query",
          "public",
          {
            assigneeFilter?:
              | "all"
              | "unassigned"
              | "assigned-to-me"
              | "assigned-to-others"
              | "not-assigned-to-others";
            limit?: number;
            now?: number;
            projectId?: string;
            timezoneOffsetMinutes?: number;
          },
          any
        >;
      };
      getItemsByView: {
        getItemsByView: FunctionReference<
          "query",
          "public",
          {
            list:
              | {
                  inboxProjectId?: string;
                  timezoneOffsetMinutes?: number;
                  type: "inbox";
                  view: string;
                }
              | {
                  range: "overdue" | "today" | "upcoming" | "no-date";
                  timezoneOffsetMinutes?: number;
                  type: "time";
                  view: string;
                }
              | {
                  projectId: string;
                  timezoneOffsetMinutes?: number;
                  type: "project";
                  view: string;
                }
              | {
                  priority: 1 | 2 | 3 | 4;
                  timezoneOffsetMinutes?: number;
                  type: "priority";
                  view: string;
                }
              | {
                  label: string;
                  timezoneOffsetMinutes?: number;
                  type: "label";
                  view: string;
                };
            now?: number;
          },
          any
        >;
      };
      getItemsByViewWithProjects: {
        getItemsByViewWithProjects: FunctionReference<
          "query",
          "public",
          {
            list:
              | {
                  inboxProjectId?: string;
                  timezoneOffsetMinutes?: number;
                  type: "inbox";
                  view: string;
                }
              | {
                  range: "overdue" | "today" | "upcoming" | "no-date";
                  timezoneOffsetMinutes?: number;
                  type: "time";
                  view: string;
                }
              | {
                  projectId: string;
                  timezoneOffsetMinutes?: number;
                  type: "project";
                  view: string;
                }
              | {
                  priority: 1 | 2 | 3 | 4;
                  timezoneOffsetMinutes?: number;
                  type: "priority";
                  view: string;
                }
              | {
                  label: string;
                  timezoneOffsetMinutes?: number;
                  type: "label";
                  view: string;
                }
              | {
                  filter:
                    | "overdue"
                    | "morning"
                    | "night"
                    | "todays"
                    | "get-ahead";
                  timezoneOffsetMinutes?: number;
                  type: "routine-tasks";
                  view: string;
                };
            now?: number;
          },
          any
        >;
      };
      getLabelFilterCounts: {
        getLabelFilterCounts: FunctionReference<"query", "public", {}, any>;
      };
      getLabels: {
        getLabels: FunctionReference<"query", "public", any, any>;
      };
      getNoDueDateItems: {
        getNoDueDateItems: FunctionReference<
          "query",
          "public",
          {
            assigneeFilter?:
              | "all"
              | "unassigned"
              | "assigned-to-me"
              | "assigned-to-others"
              | "not-assigned-to-others";
            limit?: number;
            projectId?: string;
          },
          any
        >;
      };
      getOverdueItems: {
        getOverdueItems: FunctionReference<
          "query",
          "public",
          {
            assigneeFilter?:
              | "all"
              | "unassigned"
              | "assigned-to-me"
              | "assigned-to-others"
              | "not-assigned-to-others";
            limit?: number;
            now?: number;
            projectId?: string;
            timezoneOffsetMinutes?: number;
          },
          any
        >;
      };
      getPriorityFilterCounts: {
        getPriorityFilterCounts: FunctionReference<"query", "public", {}, any>;
      };
      getProject: {
        getProject: FunctionReference<
          "query",
          "public",
          { projectId: string },
          any
        >;
      };
      getProjectMetadata: {
        getProjectMetadata: FunctionReference<
          "query",
          "public",
          { projectId: string },
          any
        >;
      };
      getProjects: {
        getProjectByTodoistId: FunctionReference<
          "query",
          "public",
          { todoistId: string },
          any
        >;
        getProjects: FunctionReference<"query", "public", any, any>;
      };
      getProjectsByPriority: {
        getProjectsByPriority: FunctionReference<
          "query",
          "public",
          { priorityLevel: number },
          any
        >;
      };
      getSyncStatus: {
        getSyncStatus: FunctionReference<"query", "public", any, any>;
      };
      getTimeFilterCounts: {
        getTimeFilterCounts: FunctionReference<
          "query",
          "public",
          { now?: number; timezoneOffsetMinutes?: number },
          any
        >;
      };
    };
  };
};

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: {
  _lib: {
    reap37Drop: {
      dropCommaTriageOpenBatch: FunctionReference<
        "mutation",
        "internal",
        { limit?: number },
        { deleted: number; remaining: boolean }
      >;
    };
  };
  auth: {
    _getUserEmail: FunctionReference<
      "query",
      "internal",
      { userId: Id<"users"> },
      any
    >;
    store: FunctionReference<
      "mutation",
      "internal",
      {
        args:
          | {
              generateTokens: boolean;
              sessionId?: Id<"authSessions">;
              type: "signIn";
              userId: Id<"users">;
            }
          | { type: "signOut" }
          | { refreshToken: string; type: "refreshSession" }
          | {
              accountId?: Id<"authAccounts">;
              allowExtraProviders: boolean;
              generateTokens: boolean;
              params: any;
              provider?: string;
              type: "verifyCodeAndSignIn";
              verifier?: string;
            }
          | { type: "verifier" }
          | { signature: string; type: "verifierSignature"; verifier: string }
          | {
              profile: any;
              provider: string;
              providerAccountId: string;
              signature: string;
              type: "userOAuth";
            }
          | {
              accountId?: Id<"authAccounts">;
              allowExtraProviders: boolean;
              code: string;
              email?: string;
              expirationTime: number;
              phone?: string;
              provider: string;
              type: "createVerificationCode";
            }
          | {
              account: { id: string; secret?: string };
              profile: any;
              provider: string;
              shouldLinkViaEmail?: boolean;
              shouldLinkViaPhone?: boolean;
              type: "createAccountFromCredentials";
            }
          | {
              account: { id: string; secret?: string };
              provider: string;
              type: "retrieveAccountWithCredentials";
            }
          | {
              account: { id: string; secret: string };
              provider: string;
              type: "modifyAccount";
            }
          | {
              except?: Array<Id<"authSessions">>;
              type: "invalidateSessions";
              userId: Id<"users">;
            };
      },
      any
    >;
  };
  beeper: {
    internalMutations: {
      generateUploadUrl: {
        generateUploadUrl: FunctionReference<"mutation", "internal", any, any>;
      };
      markAccountSynced: {
        markAccountSynced: FunctionReference<
          "mutation",
          "internal",
          { account_id: string; sync_type: "full" | "incremental" },
          any
        >;
      };
      recordAttachment: {
        recordAttachment: FunctionReference<
          "mutation",
          "internal",
          {
            convex_storage_id: string;
            duration_ms?: number;
            file_name?: string;
            file_size?: number;
            height?: number;
            mime_type?: string;
            mxc_id: string;
            network: string;
            width?: number;
          },
          any
        >;
      };
      upsertAccount: {
        upsertAccount: FunctionReference<
          "mutation",
          "internal",
          {
            account: {
              account_id: string;
              display_name?: string;
              is_active?: boolean;
              network: string;
              phone_number?: string;
              raw?: string;
            };
            mark_full_sync_started?: boolean;
          },
          any
        >;
      };
      upsertChat: {
        upsertChat: FunctionReference<
          "mutation",
          "internal",
          {
            chat: {
              account_id: string;
              chat_id: string;
              description?: string;
              img_url?: string;
              is_archived?: boolean;
              is_muted?: boolean;
              is_pinned?: boolean;
              is_read_only?: boolean;
              last_activity?: string;
              local_chat_id?: string;
              network: string;
              participants: Array<{
                full_name?: string;
                id: string;
                img_url?: string;
                is_admin?: boolean;
                is_self?: boolean;
                phone_number?: string;
              }>;
              raw?: string;
              title?: string;
              type: string;
              unread_count?: number;
            };
          },
          any
        >;
      };
      upsertMessages: {
        upsertMessages: FunctionReference<
          "mutation",
          "internal",
          {
            chat_id: string;
            messages: Array<{
              account_id: string;
              attachments?: Array<{
                beeper_src_url?: string;
                convex_storage_id?: string;
                duration_ms?: number;
                file_name?: string;
                file_size?: number;
                height?: number;
                is_gif?: boolean;
                is_sticker?: boolean;
                mime_type?: string;
                mxc_id: string;
                type?: string;
                width?: number;
              }>;
              chat_id: string;
              is_deleted?: boolean;
              is_hidden?: boolean;
              is_sender?: boolean;
              message_id: string;
              network: string;
              raw?: string;
              reactions?: Array<{
                emoji_or_key: string;
                participant_id: string;
              }>;
              reply_to_message_id?: string;
              sender_id?: string;
              sender_name?: string;
              sort_key?: string;
              text?: string;
              timestamp?: string;
              type?: string;
            }>;
          },
          any
        >;
      };
    };
    queries: {
      discoverAttachments: {
        discoverAttachments: FunctionReference<
          "query",
          "internal",
          { mxc_ids: Array<string> },
          any
        >;
      };
      getAttachmentUrl: {
        getAttachmentUrl: FunctionReference<
          "query",
          "internal",
          { mxc_id: string },
          any
        >;
      };
      getMessagesByChat: {
        getMessagesByChat: FunctionReference<
          "query",
          "internal",
          {
            chat_id: string;
            paginationOpts: {
              cursor: string | null;
              endCursor?: string | null;
              id?: number;
              maximumBytesRead?: number;
              maximumRowsRead?: number;
              numItems: number;
            };
          },
          any
        >;
      };
      getRecentChats: {
        getRecentChats: FunctionReference<
          "query",
          "internal",
          { limit?: number; network?: string },
          any
        >;
      };
      getSyncStatus: {
        getSyncStatus: FunctionReference<"query", "internal", any, any>;
      };
      searchMessages: {
        searchMessages: FunctionReference<
          "query",
          "internal",
          {
            chat_id?: string;
            limit?: number;
            network?: string;
            query: string;
            sender_id?: string;
          },
          any
        >;
      };
    };
  };
  clear: {
    all: FunctionReference<"mutation", "internal", any, any>;
    items: FunctionReference<"mutation", "internal", any, any>;
    projects: FunctionReference<"mutation", "internal", any, any>;
    syncState: FunctionReference<"mutation", "internal", any, any>;
  };
  comma: {
    accounts: {
      ensure: FunctionReference<
        "mutation",
        "internal",
        {
          externalId: string;
          label: string;
          platform: "imessage" | "slack" | "gmail";
          selfHandles?: Array<string>;
        },
        Id<"comma_accounts">
      >;
    };
    agent: {
      agentChat: FunctionReference<
        "mutation",
        "internal",
        {
          chatId: Id<"comma_agent_chats">;
          seenThroughMessageAt?: number;
          sessionId?: string;
          state?:
            | "idle"
            | "pending"
            | "running"
            | "waiting_input"
            | "interrupted"
            | "failed";
          title?: string;
        },
        null
      >;
      agentClaim: FunctionReference<
        "mutation",
        "internal",
        { ids: Array<Id<"comma_agent_commands">> },
        Array<{
          _id: Id<"comma_agent_commands">;
          chat: {
            conversationId: Id<"comma_conversations">;
            effort: "low" | "medium" | "high" | "xhigh" | "max";
            model: string;
            seenThroughMessageAt?: number;
            sessionId?: string;
            state:
              | "idle"
              | "pending"
              | "running"
              | "waiting_input"
              | "interrupted"
              | "failed";
            title?: string;
          };
          chatId: Id<"comma_agent_chats">;
          command:
            | {
                attachments?: Array<{
                  filename: string;
                  mimeType: string;
                  size: number;
                  url: string | null;
                }>;
                effort?: "low" | "medium" | "high" | "xhigh" | "max";
                kind: "message";
                model?: string;
                steer: boolean;
                text: string;
              }
            | {
                answers: Record<string, string>;
                kind: "answer";
                requestId: string;
              }
            | { kind: "stop" }
            | { kind: "close" };
          createdAt: number;
        }>
      >;
      agentDraft: FunctionReference<
        "mutation",
        "internal",
        {
          attachments?: Array<Id<"_storage">>;
          chatId: Id<"comma_agent_chats">;
          conversationId: Id<"comma_conversations">;
          itemKey: string;
          note?: string;
          text: string;
        },
        { placed: "composer" | "pane" }
      >;
      agentHeartbeat: FunctionReference<
        "mutation",
        "internal",
        { now: number },
        null
      >;
      agentItems: FunctionReference<
        "mutation",
        "internal",
        {
          chatId: Id<"comma_agent_chats">;
          items: Array<{
            entry:
              | {
                  attachments?: Array<{
                    filename: string;
                    mimeType: string;
                    size: number;
                  }>;
                  kind: "user";
                  steer: boolean;
                  text: string;
                }
              | { kind: "assistant"; streaming: boolean; text: string }
              | { kind: "thinking"; streaming: boolean; text: string }
              | {
                  detail?: string;
                  endedAt?: number;
                  input?: string;
                  kind: "tool";
                  name: string;
                  startedAt?: number;
                  status: "running" | "done" | "failed";
                  summary: string;
                }
              | {
                  answers?: Record<string, string>;
                  kind: "question";
                  questions: Array<{
                    header?: string;
                    multiSelect: boolean;
                    options: Array<{ description?: string; label: string }>;
                    question: string;
                  }>;
                  requestId: string;
                  status: "pending" | "resolved" | "cancelled";
                }
              | {
                  attachments?: Array<{
                    filename: string;
                    mimeType: string;
                    size: number;
                    storageId: Id<"_storage">;
                  }>;
                  kind: "draft";
                  note?: string;
                  placed: "composer" | "pane";
                  text: string;
                  used: boolean;
                }
              | {
                  durationMs?: number;
                  effort?: "low" | "medium" | "high" | "xhigh" | "max";
                  error?: string;
                  kind: "turn_end";
                  model?: string;
                  outcome: "completed" | "interrupted" | "failed";
                }
              | {
                  kind: "todos";
                  todos: Array<{
                    activeForm?: string;
                    content: string;
                    status: "pending" | "in_progress" | "completed";
                  }>;
                }
              | {
                  decidedAt?: number;
                  kind: "send_request";
                  recipient: string;
                  status: "pending" | "approved" | "rejected";
                  text: string;
                };
            key: string;
          }>;
        },
        null
      >;
      agentRecover: FunctionReference<
        "mutation",
        "internal",
        { now: number },
        { chatIds: Array<Id<"comma_agent_chats">> }
      >;
      agentRequestSend: FunctionReference<
        "mutation",
        "internal",
        {
          chatId: Id<"comma_agent_chats">;
          conversationId: Id<"comma_conversations">;
          itemKey: string;
          text: string;
        },
        null
      >;
    };
    agentContext: {
      agentAttachment: FunctionReference<
        "mutation",
        "internal",
        { conversationId: Id<"comma_conversations">; guid: string },
        null | { mime: string | null; name: string | null; url: string | null }
      >;
      agentContext: FunctionReference<
        "mutation",
        "internal",
        {
          beforeMessageAt?: number;
          conversationId: Id<"comma_conversations">;
          limit: number;
          sinceMessageAt?: number;
        },
        {
          messages: Array<{
            at: number;
            attachments: Array<{
              guid: string;
              mime: string | null;
              name: string | null;
            }>;
            fromMe: boolean;
            guid: string;
            modelText?: string;
            placeholder?: string;
            reactions: Array<{
              fromMe: boolean;
              reaction: string;
              sender: string;
            }>;
            replyTo?: string;
            sender: string;
            subject?: string;
            text: string;
            threadRef?: string;
          }>;
          participants: Array<{ handles: Array<string>; name: string }>;
          title: string;
        }
      >;
      agentPeople: FunctionReference<
        "mutation",
        "internal",
        { conversationId: Id<"comma_conversations"> },
        Array<{
          address: string;
          events: Array<{
            airtable_event_id: string;
            event_name: string;
            start_date?: string;
          }>;
          handles: Array<string>;
          is_favorite?: boolean;
          name: string;
          notes?: string;
          organization?: string;
          personId?: Id<"people">;
          priority?: number;
          summary?: string;
          tags: Array<string>;
        }>
      >;
      agentPersonContext: FunctionReference<
        "mutation",
        "internal",
        {
          address?: string;
          beforeAt?: number;
          conversationId: Id<"comma_conversations">;
          limit: number;
          maxChars: number;
          personId?: Id<"people">;
          sinceAt?: number;
        },
        {
          lines: Array<{
            at: number;
            conversation: string;
            conversationId: Id<"comma_conversations">;
            fromMe: boolean;
            kind: "dm" | "group";
            platform: "imessage" | "slack" | "gmail";
            sender: string;
            text: string;
          }>;
          more: boolean;
          name: string;
          summary?: string;
        } | null
      >;
      agentSearch: FunctionReference<
        "mutation",
        "internal",
        { conversationId: Id<"comma_conversations">; query: string },
        Array<{
          at: number;
          attachments: Array<{
            guid: string;
            mime: string | null;
            name: string | null;
          }>;
          fromMe: boolean;
          guid: string;
          modelText?: string;
          placeholder?: string;
          reactions: Array<{
            fromMe: boolean;
            reaction: string;
            sender: string;
          }>;
          replyTo?: string;
          sender: string;
          subject?: string;
          text: string;
          threadRef?: string;
        }>
      >;
      aiSentText: FunctionReference<
        "mutation",
        "internal",
        {
          accountId?: Id<"comma_accounts">;
          platform: "imessage" | "slack" | "gmail";
        },
        Array<string>
      >;
      aiThread: FunctionReference<
        "mutation",
        "internal",
        { conversationId: Id<"comma_conversations"> },
        {
          bridge: { emojiReactions: boolean; privateApi: boolean };
          isGroup: boolean;
          messages: Array<{
            attachments: Array<{
              filename: string | null;
              guid: string;
              height: number | null;
              mimeType: string | null;
              originalUrl?: string | null;
              thumbUrl?: string | null;
              totalBytes: number | null;
              width: number | null;
            }>;
            chatGuid: string;
            clientKey?: string;
            dateCreated: number;
            dateDelivered: number | null;
            dateRead: number | null;
            edited: boolean;
            error: number;
            failed?: boolean;
            guid: string;
            isAssociatedMessage?: boolean;
            isFromMe: boolean;
            isGroupEvent: boolean;
            isSpam?: boolean;
            mentions?: Array<{
              address: string;
              length: number;
              start: number;
            }>;
            modelText?: string;
            pending?: boolean;
            reactions: Array<{
              emoji?: string;
              isFromMe: boolean;
              key: string;
              senderAddress: string | null;
              senderName: string | null;
              type?: string;
            }>;
            replyToFromMe: boolean | null;
            replyToGuid: string | null;
            replyToPreview: string | null;
            retracted: boolean;
            sendEffect: string | null;
            sender: { address: string; name: string | null } | null;
            service: "iMessage" | "SMS";
            special:
              | { kind: "contact"; name: string | null }
              | { kind: "location" }
              | { kind: "apple-cash" }
              | { kind: "poll" }
              | { kind: "unknown"; label: string }
              | null;
            subject?: string;
            text: string;
            threadRef?: string;
          }>;
          participants: Array<{
            address: string;
            emails: Array<string>;
            name: string | null;
          }>;
          route:
            | {
                accountId?: Id<"comma_accounts">;
                chatGuid: string;
                platform: "imessage";
              }
            | {
                accountId: Id<"comma_accounts">;
                channel: string;
                platform: "slack";
                threadTs?: string;
              }
            | {
                accountId: Id<"comma_accounts">;
                platform: "gmail";
                threadId: string;
              };
          title: string;
        }
      >;
    };
    copy: {
      health: FunctionReference<
        "query",
        "internal",
        {},
        {
          lines: number;
          shards: Array<{ floor: number; seq: number; shard: number }>;
          version: number;
        }
      >;
      raiseVersion: FunctionReference<"mutation", "internal", {}, number>;
      trim: FunctionReference<"mutation", "internal", { shard: number }, null>;
    };
    deletions: {
      deleteChat: FunctionReference<
        "mutation",
        "internal",
        {
          chatGuid: string;
          cursor?: string;
          phase?:
            | "messages"
            | "reactions"
            | "attachments"
            | "scheduled"
            | "suggestions"
            | "events"
            | "state"
            | "drafts"
            | "presence"
            | "agentChats"
            | "talkItems"
            | "chatCrm"
            | "tags"
            | "eventLinks"
            | "finalize";
        },
        {
          cursor?: string;
          done: boolean;
          phase?:
            | "messages"
            | "reactions"
            | "attachments"
            | "scheduled"
            | "suggestions"
            | "events"
            | "state"
            | "drafts"
            | "presence"
            | "agentChats"
            | "talkItems"
            | "chatCrm"
            | "tags"
            | "eventLinks"
            | "finalize";
        }
      >;
    };
    drafts: {
      deleteAgentDraft: FunctionReference<
        "mutation",
        "internal",
        { conversationId: Id<"comma_conversations"> },
        boolean
      >;
      generateUploadUrl: FunctionReference<"mutation", "internal", {}, string>;
      listAgentDrafts: FunctionReference<
        "query",
        "internal",
        {},
        Array<{
          attachmentCount: number;
          conversationId: Id<"comma_conversations">;
          note?: string;
          source: "user" | "agent";
          text: string;
          updatedAt: number;
        }>
      >;
      prepareDraft: FunctionReference<
        "mutation",
        "internal",
        {
          address?: string;
          attachments?: Array<Id<"_storage">>;
          chatGuid?: string;
          conversationId?: Id<"comma_conversations">;
          force?: boolean;
          note?: string;
          text: string;
        },
        {
          conversationId: Id<"comma_conversations">;
          draftId: Id<"comma_drafts">;
          replaced: boolean;
        }
      >;
      recordUpload: FunctionReference<
        "mutation",
        "internal",
        { filename: string; mimeType: string; storageId: Id<"_storage"> },
        { size: number; storageId: Id<"_storage"> }
      >;
      resolveDraftTarget: FunctionReference<
        "query",
        "internal",
        {
          address?: string;
          chatGuid?: string;
          conversationId?: Id<"comma_conversations">;
        },
        Id<"comma_conversations">
      >;
      storeAttachment: FunctionReference<
        "action",
        "internal",
        { base64: string; filename: string; mimeType: string },
        { size: number; storageId: Id<"_storage"> }
      >;
    };
    gmailFileDownload: {
      downloadFiles: FunctionReference<
        "action",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          attempt?: number;
          messageId: string;
          parts: Array<{
            attachmentId: Id<"comma_attachments">;
            mimeType: string;
            partId: string;
          }>;
          rateLimits?: number;
        },
        null
      >;
    };
    gmailFiles: {
      getAccessToken: FunctionReference<
        "action",
        "internal",
        { accountId: Id<"comma_accounts"> },
        string | null
      >;
    };
    gmailLane: {
      findSend: FunctionReference<
        "action",
        "internal",
        { clientKey: string; last: boolean },
        null
      >;
      landFoundSend: FunctionReference<
        "mutation",
        "internal",
        {
          candidates: Array<{
            attachments?: Array<{
              contentId?: string;
              filename: string;
              inline: boolean;
              mimeType: string;
              partId: string;
              size: number;
              storageId?: Id<"_storage">;
            }>;
            blockedImages?: number;
            bulk: boolean;
            cc: Array<{ address: string; name: string | null }>;
            from: { address: string; name: string | null };
            replyTo?: Array<{ address: string; name: string | null }>;
            html?: string;
            id: string;
            internalDate: number;
            labelIds: Array<string>;
            model: { modelText?: string; subject?: string; threadRef?: string };
            snippet: string;
            subject: string;
            text: string;
            threadId: string;
            to: Array<{ address: string; name: string | null }>;
          }>;
          clientKey: string;
        },
        boolean
      >;
    };
    gmailPush: {
      receivePush: FunctionReference<
        "mutation",
        "internal",
        { emailAddress: string },
        null
      >;
    };
    gmailSync: {
      beginSync: FunctionReference<
        "mutation",
        "internal",
        { accountId: Id<"comma_accounts"> },
        string | null
      >;
      endSync: FunctionReference<
        "mutation",
        "internal",
        { accountId: Id<"comma_accounts">; id: string; more: boolean },
        null
      >;
      heldThreadHistory: FunctionReference<
        "query",
        "internal",
        { accountId: Id<"comma_accounts">; threadIds: Array<string> },
        Record<string, string>
      >;
      backfill: FunctionReference<
        "action",
        "internal",
        { accountId: Id<"comma_accounts">; run: string },
        null
      >;
      backfillState: FunctionReference<
        "query",
        "internal",
        { accountId: Id<"comma_accounts"> },
        string | null
      >;
      backstop: FunctionReference<"action", "internal", {}, null>;
      beginBackfill: FunctionReference<
        "mutation",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          historyId: string;
          steps: Array<"inbox" | "recent" | "left">;
        },
        null
      >;
      dueUnreadable: FunctionReference<
        "query",
        "internal",
        { accountId: Id<"comma_accounts">; now: number },
        Array<string>
      >;
      filesBackfill: FunctionReference<
        "action",
        "internal",
        { accountId: Id<"comma_accounts">; cursor: string | null; rateLimits?: number },
        null
      >;
      forgetThread: FunctionReference<
        "mutation",
        "internal",
        { accountId: Id<"comma_accounts">; threadId: string },
        null
      >;
      heldThreads: FunctionReference<
        "query",
        "internal",
        { accountId: Id<"comma_accounts">; cursor: string | null },
        { cursor: string; done: boolean; threadIds: Array<string> }
      >;
      historyCursor: FunctionReference<
        "query",
        "internal",
        { accountId: Id<"comma_accounts"> },
        string | null
      >;
      inboxThreads: FunctionReference<
        "query",
        "internal",
        { accountId: Id<"comma_accounts">; cursor: string | null },
        { cursor: string; done: boolean; threadIds: Array<string> }
      >;
      ingestThread: FunctionReference<
        "mutation",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          headersOnly?: boolean;
          historyId?: string;
          messages: Array<{
            attachments?: Array<{
              contentId?: string;
              filename: string;
              inline: boolean;
              mimeType: string;
              partId: string;
              size: number;
              storageId?: Id<"_storage">;
            }>;
            blockedImages?: number;
            bulk: boolean;
            cc: Array<{ address: string; name: string | null }>;
            from: { address: string; name: string | null };
            replyTo?: Array<{ address: string; name: string | null }>;
            html?: string;
            id: string;
            internalDate: number;
            labelIds: Array<string>;
            model: { modelText?: string; subject?: string; threadRef?: string };
            snippet: string;
            subject: string;
            text: string;
            threadId: string;
            to: Array<{ address: string; name: string | null }>;
          }>;
          quiet: boolean;
          threadId: string;
        },
        { needsBodies?: boolean; skipped: number; written: number }
      >;
      mailboxes: FunctionReference<
        "query",
        "internal",
        {},
        Array<Id<"comma_accounts">>
      >;
      renewWatches: FunctionReference<"action", "internal", {}, null>;
      saveBackfill: FunctionReference<
        "mutation",
        "internal",
        { accountId: Id<"comma_accounts">; run: string; state: string },
        boolean
      >;
      saveHistory: FunctionReference<
        "mutation",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          failed: Array<{ error: string; threadId: string }>;
          historyId: string;
          read: Array<string>;
        },
        string
      >;
      saveUnreadable: FunctionReference<
        "mutation",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          failed: Array<{ error: string; threadId: string }>;
          read: Array<string>;
        },
        null
      >;
      saveWatch: FunctionReference<
        "mutation",
        "internal",
        { accountId: Id<"comma_accounts">; expiration: string },
        null
      >;
      selfHandles: FunctionReference<
        "query",
        "internal",
        { accountId: Id<"comma_accounts"> },
        Array<string>
      >;
      startBackfill: FunctionReference<
        "action",
        "internal",
        { accountId: Id<"comma_accounts">; resync: boolean; tries?: number },
        null
      >;
      startFilesBackfill: FunctionReference<"action", "internal", {}, null>;
      sync: FunctionReference<
        "action",
        "internal",
        { accountId: Id<"comma_accounts"> },
        null
      >;
      watch: FunctionReference<
        "action",
        "internal",
        { accountId: Id<"comma_accounts"> },
        null
      >;
      worthKeeping: FunctionReference<
        "query",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          addresses: Array<string>;
          fromMe: boolean;
          inInbox: boolean;
          threadId: string;
        },
        boolean
      >;
    };
    googleAuth: {
      accountCredentials: FunctionReference<
        "query",
        "internal",
        { accountId: Id<"comma_accounts"> },
        {
          app: "workspace" | "personal";
          credentials?: { ciphertext: string; iv: string; keyVersion: number };
          externalId: string;
        } | null
      >;
      connect: FunctionReference<
        "mutation",
        "internal",
        {
          app: "workspace" | "personal";
          credentials: { ciphertext: string; iv: string; keyVersion: number };
          email: string;
          selfHandles: Array<string>;
        },
        Id<"comma_accounts">
      >;
      disconnect: FunctionReference<
        "mutation",
        "internal",
        { accountId: Id<"comma_accounts"> },
        null
      >;
      needsReconnect: FunctionReference<
        "mutation",
        "internal",
        { accountId: Id<"comma_accounts">; code: string; expectedIv: string },
        null
      >;
      saveCredentials: FunctionReference<
        "mutation",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          credentials: { ciphertext: string; iv: string; keyVersion: number };
          expectedIv: string;
        },
        null
      >;
    };
    groupPhotos: {
      setGroupPhoto: FunctionReference<
        "mutation",
        "internal",
        { chatGuid: string; guid: string | null; storageId?: Id<"_storage"> },
        boolean
      >;
    };
    ingest: {
      generateUploadUrl: FunctionReference<"mutation", "internal", {}, any>;
    };
    internal: {
      markSyncState: FunctionReference<
        "mutation",
        "internal",
        {
          accountId?: Id<"comma_accounts">;
          counts?: Record<string, number>;
          cursor?: string;
          key: string;
          lastEventAt?: number;
          lastReconcileAt?: number;
          platform?: "imessage" | "slack" | "gmail";
        },
        null
      >;
      mediaBacklog: FunctionReference<
        "mutation",
        "internal",
        { cursor: string | null; limit: number },
        {
          cursor: string;
          isDone: boolean;
          items: Array<{
            createdAt: number;
            filename?: string;
            guid: string;
            mimeType?: string;
            needsOriginal: boolean;
            needsThumb: boolean;
          }>;
        }
      >;
      mergeDuplicateConversations: FunctionReference<
        "mutation",
        "internal",
        { dryRun: boolean },
        Array<{
          kept: Id<"comma_conversations">;
          key: string;
          removed: Id<"comma_conversations">;
        }>
      >;
      replaceScheduled: FunctionReference<
        "mutation",
        "internal",
        {
          accountId?: Id<"comma_accounts">;
          items: Array<{
            bbId: number;
            chatGuid: string;
            error?: string;
            sendAt: number;
            sentAt?: number;
            status:
              | "pending"
              | "in-progress"
              | "complete"
              | "failed"
              | "interrupted"
              | "expired";
            text: string;
          }>;
          platform?: "imessage" | "slack" | "gmail";
        },
        { deleted: number; upserted: number }
      >;
      replaceUnread: FunctionReference<
        "mutation",
        "internal",
        {
          accountId?: Id<"comma_accounts">;
          chats: Array<{ chatGuid: string; count: number; firstAt: number }>;
          platform?: "imessage" | "slack" | "gmail";
        },
        { changed: number; unresolved: number }
      >;
      setAttachmentStorage: FunctionReference<
        "mutation",
        "internal",
        {
          guid: string;
          originalStorageId?: Id<"_storage">;
          thumbStorageId?: Id<"_storage">;
        },
        boolean
      >;
      setSuggestions: FunctionReference<
        "mutation",
        "internal",
        {
          anchorGuid: string;
          conversationId: Id<"comma_conversations">;
          payload: {
            event: {
              durationMinutes: number;
              inviteEmails: Array<string>;
              location: string | null;
              start: string;
              title: string;
            } | null;
            fallback: boolean;
            noReply: boolean;
            recipeVersion: number;
            selectedModel: "opus" | "terra";
            servedModel: "opus" | "terra";
            suggestions: Array<{
              id: string;
              kind: "text" | "reaction";
              reaction: string | null;
              strategy: string;
              targetMessageGuid: string | null;
              targetMessagePreview: string | null;
              targetPartIndex: number | null;
              text: string;
              vibe: string;
            }>;
          };
        },
        null
      >;
      setTranscript: FunctionReference<
        "mutation",
        "internal",
        { attachmentGuid: string; transcript: string },
        boolean
      >;
      upsertAttachments: FunctionReference<
        "mutation",
        "internal",
        {
          accountId?: Id<"comma_accounts">;
          attachments: Array<
            | {
                conversationId: Id<"comma_conversations">;
                filename?: string;
                guid: string;
                height?: number;
                hideAttachment: boolean;
                imessage: {
                  isOnDisk: boolean;
                  isSticker: boolean;
                  transferName?: string;
                  transferState?: number;
                  uti?: string;
                };
                messageGuid: string;
                mimeType?: string;
                originalStorageId?: Id<"_storage">;
                sourceVersion: number;
                thumbStorageId?: Id<"_storage">;
                totalBytes?: number;
                transcript?: string;
                transcriptDetail?: string;
                transcriptError?: string;
                transcriptState?:
                  | "not-requested"
                  | "working"
                  | "ready"
                  | "unavailable"
                  | "failed";
                width?: number;
              }
            | {
                accountId?: Id<"comma_accounts">;
                conversationId: Id<"comma_conversations">;
                filename?: string;
                guid: string;
                height?: number;
                hideAttachment: boolean;
                isOnDisk: boolean;
                isSticker: boolean;
                messageGuid: string;
                mimeType?: string;
                originalStorageId?: Id<"_storage">;
                platform?: "imessage" | "slack" | "gmail";
                sourceVersion: number;
                thumbStorageId?: Id<"_storage">;
                totalBytes?: number;
                transcript?: string;
                transcriptDetail?: string;
                transcriptError?: string;
                transcriptState?:
                  | "not-requested"
                  | "working"
                  | "ready"
                  | "unavailable"
                  | "failed";
                transferName?: string;
                transferState?: number;
                uti?: string;
                width?: number;
              }
          >;
          platform?: "imessage" | "slack" | "gmail";
        },
        { skipped: number; written: number }
      >;
      upsertConversations: FunctionReference<
        "mutation",
        "internal",
        {
          accountId?: Id<"comma_accounts">;
          conversations: Array<{
            chats: Array<{ chatGuid: string; lastMessageAt: number }>;
            conversationKey: string;
            displayName: string;
            hasGroupPhoto: boolean;
            isGroup: boolean;
            isSpam: boolean;
            lastMessage?: {
              dateCreated: number;
              guid: string;
              hasAttachments: boolean;
              isFromMe: boolean;
              mentionsMe?: boolean;
              sendState?: "queued" | "sending" | "notSent" | "failed";
              senderName: string | null;
              text: string;
            };
            lastMessageAt: number;
            participants: Array<{ address: string; name: string | null }>;
            rawDisplayName?: string;
          }>;
          platform?: "imessage" | "slack" | "gmail";
        },
        Record<string, Id<"comma_conversations">>
      >;
      upsertMessages: FunctionReference<
        "mutation",
        "internal",
        {
          accountId?: Id<"comma_accounts">;
          messages: Array<
            | {
                attachmentGuids: Array<string>;
                clientKey?: string;
                conversationId: Id<"comma_conversations">;
                dateCreated: number;
                dateDelivered?: number;
                dateEdited?: number;
                dateRead?: number;
                dateRetracted?: number;
                edited: boolean;
                guid: string;
                imessage: {
                  chatGuid: string;
                  error: number;
                  isAssociatedMessage: boolean;
                  isSpam?: boolean;
                  sendEffect?: string;
                  service: "iMessage" | "SMS";
                  special?:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string };
                  tapback?: {
                    emoji?: string;
                    reaction: string;
                    remove: boolean;
                    targetGuid: string;
                  };
                };
                isFromMe: boolean;
                isGroupEvent: boolean;
                mentions: Array<{
                  address: string;
                  length: number;
                  start: number;
                }>;
                modelText?: string;
                replyCount?: number;
                replyToFromMe?: boolean;
                replyToGuid?: string;
                replyToPreview?: string;
                retracted: boolean;
                sender?: { address: string; name: string | null };
                sourceVersion: number;
                subject?: string;
                text: string;
                threadRef?: string;
              }
            | {
                accountId?: Id<"comma_accounts">;
                attachmentGuids: Array<string>;
                chatGuid: string;
                clientKey?: string;
                conversationId: Id<"comma_conversations">;
                dateCreated: number;
                dateDelivered?: number;
                dateEdited?: number;
                dateRead?: number;
                dateRetracted?: number;
                edited: boolean;
                error: number;
                guid: string;
                isFromMe: boolean;
                isGroupEvent: boolean;
                isSpam?: boolean;
                isTapback: boolean;
                mentions: Array<{
                  address: string;
                  length: number;
                  start: number;
                }>;
                modelText?: string;
                platform?: "imessage" | "slack" | "gmail";
                reactions?: Array<{
                  emoji?: string;
                  isFromMe: boolean;
                  senderAddress: string | null;
                  senderName: string | null;
                  type: string;
                }>;
                replyCount?: number;
                replyToFromMe?: boolean;
                replyToGuid?: string;
                replyToPreview?: string;
                retracted: boolean;
                sendEffect?: string;
                sender?: { address: string; name: string | null };
                service: "iMessage" | "SMS";
                sourceVersion: number;
                special?:
                  | { kind: "contact"; name: string | null }
                  | { kind: "location" }
                  | { kind: "apple-cash" }
                  | { kind: "poll" }
                  | { kind: "unknown"; label: string };
                subject?: string;
                tapback?: {
                  emoji?: string;
                  reaction: string;
                  remove: boolean;
                  targetGuid: string;
                };
                tapbackTargetGuid?: string;
                text: string;
                threadRef?: string;
              }
          >;
          platform?: "imessage" | "slack" | "gmail";
        },
        { skipped: number; written: number }
      >;
    };
    lanes: {
      drive: FunctionReference<
        "action",
        "internal",
        { lane: "imessage" | "slack" | "gmail" | "ai" | "aiBackground" },
        null
      >;
    };
    later: {
      followUpDue: FunctionReference<
        "mutation",
        "internal",
        { at: number; conversationId: Id<"comma_conversations"> },
        null
      >;
      wake: FunctionReference<
        "mutation",
        "internal",
        { conversationId: Id<"comma_conversations">; until: number },
        null
      >;
    };
    media: {
      bridgeMedia: FunctionReference<
        "mutation",
        "internal",
        {
          request:
            | {
                commandId: Id<"comma_outbox">;
                kind: "upload";
                storageId: Id<"_storage">;
              }
            | {
                attachmentGuid: string;
                conversationId?: Id<"comma_conversations">;
                kind: "transcript";
                transcript:
                  | { state: "not-requested" }
                  | { state: "working" }
                  | { state: "ready"; text: string }
                  | { detail: string; state: "unavailable" }
                  | { error: string; state: "failed" };
              };
        },
        string | boolean
      >;
    };
    migrations: {
      backfillAccountsPage: FunctionReference<
        "mutation",
        "internal",
        {
          cursor: string | null;
          dryRun: boolean;
          limit?: number;
          table:
            | "comma_conversations"
            | "comma_chat_aliases"
            | "comma_messages"
            | "comma_attachments"
            | "comma_scheduled";
        },
        any
      >;
      backfillGroupEventPreviewsPage: FunctionReference<
        "mutation",
        "internal",
        { cursor: string | null; dryRun: boolean; limit?: number },
        { changed: number; cursor: string; isDone: boolean; scanned: number }
      >;
      backfillKindsPage: FunctionReference<
        "mutation",
        "internal",
        { cursor: string | null; dryRun: boolean; limit?: number },
        any
      >;
      backfillMentionAnchorsPage: FunctionReference<
        "mutation",
        "internal",
        { cursor: string | null; dryRun: boolean; limit?: number },
        {
          anchored: number;
          changed: number;
          cursor: string;
          isDone: boolean;
          scanned: number;
        }
      >;
      backfillReactionKeysPage: FunctionReference<
        "mutation",
        "internal",
        { cursor: string | null; dryRun: boolean; limit?: number },
        any
      >;
      backfillSlackThreadsPage: FunctionReference<
        "mutation",
        "internal",
        { cursor: string | null; dryRun: boolean; limit?: number },
        any
      >;
      backfillUnlistedPage: FunctionReference<
        "mutation",
        "internal",
        { cursor: string | null; dryRun: boolean; limit?: number },
        any
      >;
      runAccountsBackfill: FunctionReference<
        "action",
        "internal",
        { dryRun: boolean; limit?: number },
        any
      >;
      runGroupEventPreviewsBackfill: FunctionReference<
        "action",
        "internal",
        { dryRun: boolean; limit?: number },
        { changed: number; scanned: number }
      >;
      runKindsBackfill: FunctionReference<
        "action",
        "internal",
        { dryRun: boolean; limit?: number },
        any
      >;
      runMentionAnchorsBackfill: FunctionReference<
        "action",
        "internal",
        { dryRun: boolean; limit?: number },
        { anchored: number; changed: number; scanned: number }
      >;
      runReactionKeysBackfill: FunctionReference<
        "action",
        "internal",
        { dryRun: boolean; limit?: number },
        any
      >;
      runSlackThreadsBackfill: FunctionReference<
        "action",
        "internal",
        { dryRun: boolean; limit?: number },
        any
      >;
      runUnlistedBackfill: FunctionReference<
        "action",
        "internal",
        { dryRun: boolean; limit?: number },
        any
      >;
    };
    outbox: {
      claimOutbox: FunctionReference<
        "mutation",
        "internal",
        {
          lane: "imessage" | "slack" | "gmail" | "ai" | "aiBackground";
          leaseMs: number;
          limit: number;
          now: number;
        },
        Array<{
          _creationTime: number;
          _id: Id<"comma_outbox">;
          attempts: number;
          claimToken?: string;
          clientKey: string;
          conversationId?: Id<"comma_conversations">;
          createdAt: number;
          error?: string;
          lane?: "imessage" | "slack" | "gmail" | "ai" | "aiBackground";
          leaseUntil?: number;
          payload:
            | {
                email?: {
                  attachments?: Array<{
                    filename: string;
                    mimeType: string;
                    storageId: Id<"_storage">;
                  }>;
                  cc: Array<string>;
                  subject: string;
                  to: Array<string>;
                };
                kind: "send";
                mentions?: Array<{
                  address: string;
                  length: number;
                  start: number;
                }>;
                replyToGuid?: string;
                replyToPart?: number;
                text: string;
              }
            | {
                kind: "react";
                messageGuid: string;
                partIndex?: number;
                reaction: string;
                remove: boolean;
                suggested?: boolean;
              }
            | {
                kind: "edit";
                messageGuid: string;
                partIndex?: number;
                text: string;
              }
            | { kind: "unsend"; messageGuid: string; partIndex?: number }
            | { kind: "delete"; messageGuid: string; partIndex?: number }
            | { kind: "markRead"; messageGuid?: string }
            | { kind: "rename"; name: string }
            | { kind: "schedule"; sendAt: number; text: string }
            | {
                addresses: Array<string>;
                kind: "createChat";
                service?: "iMessage" | "SMS";
                text: string;
              }
            | {
                caption?: string;
                extraFiles?: Array<{
                  filename: string;
                  mimeType: string;
                  storageId: Id<"_storage">;
                }>;
                filename: string;
                isAudioMessage: boolean;
                kind: "sendAttachment";
                mimeType: string;
                storageId: Id<"_storage">;
              }
            | { active: boolean; expiresAt: number; kind: "typing" }
            | {
                bbId: number;
                kind: "editScheduled";
                sendAt: number;
                text: string;
              }
            | { bbId: number; kind: "cancelScheduled" }
            | { bbId: number; kind: "sendScheduledNow" }
            | {
                address: string;
                caption?: string;
                kind: "sendContact";
                name: string;
              }
            | { action: "add" | "remove"; address: string; kind: "participant" }
            | { kind: "leaveGroup" }
            | { chatGuid: string; kind: "deleteChat" }
            | { kind: "createFaceTimeLink" }
            | { anchor?: string; kind: "archive" }
            | { kind: "unarchive" }
            | {
                accountId: Id<"comma_accounts">;
                email: {
                  attachments?: Array<{
                    filename: string;
                    mimeType: string;
                    storageId: Id<"_storage">;
                  }>;
                  cc: Array<string>;
                  subject: string;
                  to: Array<string>;
                };
                kind: "sendEmail";
                text: string;
              }
            | {
                kind: "suggestions";
                model: "opus" | "terra";
                precompute?: boolean;
                refresh: boolean;
              }
            | {
                feedback: {
                  finalText: string;
                  recipeVersion: number;
                  selectedAt: number;
                  selectedModel: "opus" | "terra";
                  servedModel: "opus" | "terra";
                  suggestion: {
                    id: string;
                    kind: "text" | "reaction";
                    reaction: string | null;
                    strategy:
                      | "answer"
                      | "clarify"
                      | "advance"
                      | "defer"
                      | "decline"
                      | "close"
                      | "react";
                    targetMessageGuid: string | null;
                    targetMessagePreview: string | null;
                    targetPartIndex: number | null;
                    text: string;
                    vibe:
                      | "curious"
                      | "affirmative"
                      | "cautious"
                      | "boundary"
                      | "playful";
                  };
                };
                kind: "suggestionFeedback";
              }
            | { kind: "clearSuggestionLearning" }
            | { kind: "identify" }
            | { attachmentGuid: string; kind: "transcribe" }
            | { kind: "personSummary"; personId: Id<"people"> }
            | { kind: "markUnread"; messageGuid?: string }
            | { kind: "settle"; messageGuid?: string }
            | { kind: "unsettle"; messageGuid?: string }
            | { kind: "pin"; value: boolean }
            | { kind: "mute"; value: boolean };
          result?:
            | {
                kind: "send";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                guid: string;
                kind: "send";
                slack: {
                  clientKey?: string;
                  editedTs?: string;
                  files?: Array<{
                    height?: number;
                    id: string;
                    mimeType?: string;
                    name?: string;
                    size?: number;
                    thumbUrl?: string;
                    url?: string;
                    width?: number;
                  }>;
                  text: string;
                  threadTs?: string;
                  ts: string;
                  user: string;
                };
              }
            | {
                gmail: {
                  attachments?: Array<{
                    contentId?: string;
                    filename: string;
                    inline: boolean;
                    mimeType: string;
                    partId: string;
                    size: number;
                    storageId?: Id<"_storage">;
                  }>;
                  blockedImages?: number;
                  bulk: boolean;
                  cc: Array<{ address: string; name: string | null }>;
                  from: { address: string; name: string | null };
                  replyTo?: Array<{ address: string; name: string | null }>;
                  html?: string;
                  id: string;
                  internalDate: number;
                  labelIds: Array<string>;
                  model: {
                    modelText?: string;
                    subject?: string;
                    threadRef?: string;
                  };
                  snippet: string;
                  subject: string;
                  text: string;
                  threadId: string;
                  to: Array<{ address: string; name: string | null }>;
                };
                guid: string;
                kind: "send";
              }
            | {
                gmail: {
                  attachments?: Array<{
                    contentId?: string;
                    filename: string;
                    inline: boolean;
                    mimeType: string;
                    partId: string;
                    size: number;
                    storageId?: Id<"_storage">;
                  }>;
                  blockedImages?: number;
                  bulk: boolean;
                  cc: Array<{ address: string; name: string | null }>;
                  from: { address: string; name: string | null };
                  replyTo?: Array<{ address: string; name: string | null }>;
                  html?: string;
                  id: string;
                  internalDate: number;
                  labelIds: Array<string>;
                  model: {
                    modelText?: string;
                    subject?: string;
                    threadRef?: string;
                  };
                  snippet: string;
                  subject: string;
                  text: string;
                  threadId: string;
                  to: Array<{ address: string; name: string | null }>;
                };
                guid: string;
                kind: "sendEmail";
              }
            | {
                kind: "sendContact";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                kind: "sendAttachment";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                guid?: string;
                kind: "sendAttachment";
                ok: true;
                slack?: {
                  clientKey?: string;
                  editedTs?: string;
                  files?: Array<{
                    height?: number;
                    id: string;
                    mimeType?: string;
                    name?: string;
                    size?: number;
                    thumbUrl?: string;
                    url?: string;
                    width?: number;
                  }>;
                  text: string;
                  threadTs?: string;
                  ts: string;
                  user: string;
                };
              }
            | {
                kind: "createFaceTimeLink";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                chatGuid: string;
                conversationId?: Id<"comma_conversations">;
                isGroup: boolean;
                kind: "createChat";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
                participants: Array<string>;
                service: "iMessage" | "SMS";
              }
            | {
                kind: "schedule";
                scheduled: {
                  chatGuid: string;
                  chatName: string;
                  error: string | null;
                  id: number;
                  sendAt: number;
                  sentAt: number | null;
                  status:
                    | "pending"
                    | "in-progress"
                    | "complete"
                    | "failed"
                    | "interrupted"
                    | "expired";
                  text: string;
                };
              }
            | {
                kind: "editScheduled";
                scheduled: {
                  chatGuid: string;
                  chatName: string;
                  error: string | null;
                  id: number;
                  sendAt: number;
                  sentAt: number | null;
                  status:
                    | "pending"
                    | "in-progress"
                    | "complete"
                    | "failed"
                    | "interrupted"
                    | "expired";
                  text: string;
                };
              }
            | {
                kind: "transcribe";
                transcript:
                  | { state: "not-requested" }
                  | { state: "working" }
                  | { state: "ready"; text: string }
                  | { detail: string; state: "unavailable" }
                  | { error: string; state: "failed" };
              }
            | {
                kind: "suggestions";
                suggestions: {
                  basedOnMessageGuid: string | null;
                  event: {
                    durationMinutes: number;
                    inviteEmails: Array<string>;
                    location: string | null;
                    start: string;
                    title: string;
                  } | null;
                  fallback: boolean;
                  generatedAt: number;
                  noReply: boolean;
                  recipeVersion: number;
                  selectedModel: "opus" | "terra";
                  servedModel: "opus" | "terra";
                  stale: boolean;
                  suggestions: Array<{
                    id: string;
                    kind: "text" | "reaction";
                    reaction: string | null;
                    strategy:
                      | "answer"
                      | "clarify"
                      | "advance"
                      | "defer"
                      | "decline"
                      | "close"
                      | "react";
                    targetMessageGuid: string | null;
                    targetMessagePreview: string | null;
                    targetPartIndex: number | null;
                    text: string;
                    vibe:
                      | "curious"
                      | "affirmative"
                      | "cautious"
                      | "boundary"
                      | "playful";
                  }>;
                };
              }
            | {
                contact: {
                  confidence: "high" | "medium" | "low";
                  name: string | null;
                  reasoning: string;
                };
                kind: "identify";
              }
            | { kind: "react"; ok: true }
            | { kind: "edit"; ok: true }
            | { kind: "unsend"; ok: true }
            | { kind: "delete"; ok: true }
            | { kind: "markRead"; ok: true }
            | { kind: "markUnread"; ok: true }
            | { kind: "settle"; ok: true }
            | { kind: "unsettle"; ok: true }
            | { kind: "pin"; ok: true }
            | { kind: "mute"; ok: true }
            | { kind: "rename"; ok: true }
            | { kind: "cancelScheduled"; ok: true }
            | { kind: "participant"; ok: true }
            | { kind: "leaveGroup"; ok: true }
            | { kind: "deleteChat"; ok: true }
            | { kind: "sendScheduledNow"; ok: true }
            | { kind: "typing"; ok: true }
            | { kind: "suggestionFeedback"; ok: true }
            | { kind: "clearSuggestionLearning"; ok: true }
            | { kind: "archive"; ok: true }
            | { kind: "unarchive"; ok: true }
            | { kind: "personSummary"; ok: true };
          resultGuid?: string;
          route?:
            | {
                accountId?: Id<"comma_accounts">;
                chatGuid: string;
                platform: "imessage";
              }
            | {
                accountId: Id<"comma_accounts">;
                channel: string;
                platform: "slack";
                threadTs?: string;
              }
            | {
                accountId: Id<"comma_accounts">;
                platform: "gmail";
                threadId: string;
              };
          status: "pending" | "claimed" | "sent" | "failed" | "unknown";
          updatedAt: number;
        }>
      >;
      completeOutbox: FunctionReference<
        "mutation",
        "internal",
        {
          claimToken: string;
          clientKey: string;
          error?: string;
          result?:
            | {
                kind: "send";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                guid: string;
                kind: "send";
                slack: {
                  clientKey?: string;
                  editedTs?: string;
                  files?: Array<{
                    height?: number;
                    id: string;
                    mimeType?: string;
                    name?: string;
                    size?: number;
                    thumbUrl?: string;
                    url?: string;
                    width?: number;
                  }>;
                  text: string;
                  threadTs?: string;
                  ts: string;
                  user: string;
                };
              }
            | {
                gmail: {
                  attachments?: Array<{
                    contentId?: string;
                    filename: string;
                    inline: boolean;
                    mimeType: string;
                    partId: string;
                    size: number;
                    storageId?: Id<"_storage">;
                  }>;
                  blockedImages?: number;
                  bulk: boolean;
                  cc: Array<{ address: string; name: string | null }>;
                  from: { address: string; name: string | null };
                  replyTo?: Array<{ address: string; name: string | null }>;
                  html?: string;
                  id: string;
                  internalDate: number;
                  labelIds: Array<string>;
                  model: {
                    modelText?: string;
                    subject?: string;
                    threadRef?: string;
                  };
                  snippet: string;
                  subject: string;
                  text: string;
                  threadId: string;
                  to: Array<{ address: string; name: string | null }>;
                };
                guid: string;
                kind: "send";
              }
            | {
                gmail: {
                  attachments?: Array<{
                    contentId?: string;
                    filename: string;
                    inline: boolean;
                    mimeType: string;
                    partId: string;
                    size: number;
                    storageId?: Id<"_storage">;
                  }>;
                  blockedImages?: number;
                  bulk: boolean;
                  cc: Array<{ address: string; name: string | null }>;
                  from: { address: string; name: string | null };
                  replyTo?: Array<{ address: string; name: string | null }>;
                  html?: string;
                  id: string;
                  internalDate: number;
                  labelIds: Array<string>;
                  model: {
                    modelText?: string;
                    subject?: string;
                    threadRef?: string;
                  };
                  snippet: string;
                  subject: string;
                  text: string;
                  threadId: string;
                  to: Array<{ address: string; name: string | null }>;
                };
                guid: string;
                kind: "sendEmail";
              }
            | {
                kind: "sendContact";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                kind: "sendAttachment";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                guid?: string;
                kind: "sendAttachment";
                ok: true;
                slack?: {
                  clientKey?: string;
                  editedTs?: string;
                  files?: Array<{
                    height?: number;
                    id: string;
                    mimeType?: string;
                    name?: string;
                    size?: number;
                    thumbUrl?: string;
                    url?: string;
                    width?: number;
                  }>;
                  text: string;
                  threadTs?: string;
                  ts: string;
                  user: string;
                };
              }
            | {
                kind: "createFaceTimeLink";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                chatGuid: string;
                conversationId?: Id<"comma_conversations">;
                isGroup: boolean;
                kind: "createChat";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
                participants: Array<string>;
                service: "iMessage" | "SMS";
              }
            | {
                kind: "schedule";
                scheduled: {
                  chatGuid: string;
                  chatName: string;
                  error: string | null;
                  id: number;
                  sendAt: number;
                  sentAt: number | null;
                  status:
                    | "pending"
                    | "in-progress"
                    | "complete"
                    | "failed"
                    | "interrupted"
                    | "expired";
                  text: string;
                };
              }
            | {
                kind: "editScheduled";
                scheduled: {
                  chatGuid: string;
                  chatName: string;
                  error: string | null;
                  id: number;
                  sendAt: number;
                  sentAt: number | null;
                  status:
                    | "pending"
                    | "in-progress"
                    | "complete"
                    | "failed"
                    | "interrupted"
                    | "expired";
                  text: string;
                };
              }
            | {
                kind: "transcribe";
                transcript:
                  | { state: "not-requested" }
                  | { state: "working" }
                  | { state: "ready"; text: string }
                  | { detail: string; state: "unavailable" }
                  | { error: string; state: "failed" };
              }
            | {
                kind: "suggestions";
                suggestions: {
                  basedOnMessageGuid: string | null;
                  event: {
                    durationMinutes: number;
                    inviteEmails: Array<string>;
                    location: string | null;
                    start: string;
                    title: string;
                  } | null;
                  fallback: boolean;
                  generatedAt: number;
                  noReply: boolean;
                  recipeVersion: number;
                  selectedModel: "opus" | "terra";
                  servedModel: "opus" | "terra";
                  stale: boolean;
                  suggestions: Array<{
                    id: string;
                    kind: "text" | "reaction";
                    reaction: string | null;
                    strategy:
                      | "answer"
                      | "clarify"
                      | "advance"
                      | "defer"
                      | "decline"
                      | "close"
                      | "react";
                    targetMessageGuid: string | null;
                    targetMessagePreview: string | null;
                    targetPartIndex: number | null;
                    text: string;
                    vibe:
                      | "curious"
                      | "affirmative"
                      | "cautious"
                      | "boundary"
                      | "playful";
                  }>;
                };
              }
            | {
                contact: {
                  confidence: "high" | "medium" | "low";
                  name: string | null;
                  reasoning: string;
                };
                kind: "identify";
              }
            | { kind: "react"; ok: true }
            | { kind: "edit"; ok: true }
            | { kind: "unsend"; ok: true }
            | { kind: "delete"; ok: true }
            | { kind: "markRead"; ok: true }
            | { kind: "markUnread"; ok: true }
            | { kind: "settle"; ok: true }
            | { kind: "unsettle"; ok: true }
            | { kind: "pin"; ok: true }
            | { kind: "mute"; ok: true }
            | { kind: "rename"; ok: true }
            | { kind: "cancelScheduled"; ok: true }
            | { kind: "participant"; ok: true }
            | { kind: "leaveGroup"; ok: true }
            | { kind: "deleteChat"; ok: true }
            | { kind: "sendScheduledNow"; ok: true }
            | { kind: "typing"; ok: true }
            | { kind: "suggestionFeedback"; ok: true }
            | { kind: "clearSuggestionLearning"; ok: true }
            | { kind: "archive"; ok: true }
            | { kind: "unarchive"; ok: true }
            | { kind: "personSummary"; ok: true };
          resultGuid?: string;
          status: "sent" | "failed" | "unknown";
        },
        boolean
      >;
      renewOutbox: FunctionReference<
        "mutation",
        "internal",
        { claimToken: string; clientKey: string; leaseMs: number; now: number },
        boolean
      >;
      unknownSend: FunctionReference<
        "query",
        "internal",
        { clientKey: string },
        {
          _creationTime: number;
          _id: Id<"comma_outbox">;
          attempts: number;
          claimToken?: string;
          clientKey: string;
          conversationId?: Id<"comma_conversations">;
          createdAt: number;
          error?: string;
          lane?: "imessage" | "slack" | "gmail" | "ai" | "aiBackground";
          leaseUntil?: number;
          payload:
            | {
                email?: {
                  attachments?: Array<{
                    filename: string;
                    mimeType: string;
                    storageId: Id<"_storage">;
                  }>;
                  cc: Array<string>;
                  subject: string;
                  to: Array<string>;
                };
                kind: "send";
                mentions?: Array<{
                  address: string;
                  length: number;
                  start: number;
                }>;
                replyToGuid?: string;
                replyToPart?: number;
                text: string;
              }
            | {
                kind: "react";
                messageGuid: string;
                partIndex?: number;
                reaction: string;
                remove: boolean;
                suggested?: boolean;
              }
            | {
                kind: "edit";
                messageGuid: string;
                partIndex?: number;
                text: string;
              }
            | { kind: "unsend"; messageGuid: string; partIndex?: number }
            | { kind: "delete"; messageGuid: string; partIndex?: number }
            | { kind: "markRead"; messageGuid?: string }
            | { kind: "rename"; name: string }
            | { kind: "schedule"; sendAt: number; text: string }
            | {
                addresses: Array<string>;
                kind: "createChat";
                service?: "iMessage" | "SMS";
                text: string;
              }
            | {
                caption?: string;
                extraFiles?: Array<{
                  filename: string;
                  mimeType: string;
                  storageId: Id<"_storage">;
                }>;
                filename: string;
                isAudioMessage: boolean;
                kind: "sendAttachment";
                mimeType: string;
                storageId: Id<"_storage">;
              }
            | { active: boolean; expiresAt: number; kind: "typing" }
            | {
                bbId: number;
                kind: "editScheduled";
                sendAt: number;
                text: string;
              }
            | { bbId: number; kind: "cancelScheduled" }
            | { bbId: number; kind: "sendScheduledNow" }
            | {
                address: string;
                caption?: string;
                kind: "sendContact";
                name: string;
              }
            | { action: "add" | "remove"; address: string; kind: "participant" }
            | { kind: "leaveGroup" }
            | { chatGuid: string; kind: "deleteChat" }
            | { kind: "createFaceTimeLink" }
            | { anchor?: string; kind: "archive" }
            | { kind: "unarchive" }
            | {
                accountId: Id<"comma_accounts">;
                email: {
                  attachments?: Array<{
                    filename: string;
                    mimeType: string;
                    storageId: Id<"_storage">;
                  }>;
                  cc: Array<string>;
                  subject: string;
                  to: Array<string>;
                };
                kind: "sendEmail";
                text: string;
              }
            | {
                kind: "suggestions";
                model: "opus" | "terra";
                precompute?: boolean;
                refresh: boolean;
              }
            | {
                feedback: {
                  finalText: string;
                  recipeVersion: number;
                  selectedAt: number;
                  selectedModel: "opus" | "terra";
                  servedModel: "opus" | "terra";
                  suggestion: {
                    id: string;
                    kind: "text" | "reaction";
                    reaction: string | null;
                    strategy:
                      | "answer"
                      | "clarify"
                      | "advance"
                      | "defer"
                      | "decline"
                      | "close"
                      | "react";
                    targetMessageGuid: string | null;
                    targetMessagePreview: string | null;
                    targetPartIndex: number | null;
                    text: string;
                    vibe:
                      | "curious"
                      | "affirmative"
                      | "cautious"
                      | "boundary"
                      | "playful";
                  };
                };
                kind: "suggestionFeedback";
              }
            | { kind: "clearSuggestionLearning" }
            | { kind: "identify" }
            | { attachmentGuid: string; kind: "transcribe" }
            | { kind: "personSummary"; personId: Id<"people"> }
            | { kind: "markUnread"; messageGuid?: string }
            | { kind: "settle"; messageGuid?: string }
            | { kind: "unsettle"; messageGuid?: string }
            | { kind: "pin"; value: boolean }
            | { kind: "mute"; value: boolean };
          result?:
            | {
                kind: "send";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                guid: string;
                kind: "send";
                slack: {
                  clientKey?: string;
                  editedTs?: string;
                  files?: Array<{
                    height?: number;
                    id: string;
                    mimeType?: string;
                    name?: string;
                    size?: number;
                    thumbUrl?: string;
                    url?: string;
                    width?: number;
                  }>;
                  text: string;
                  threadTs?: string;
                  ts: string;
                  user: string;
                };
              }
            | {
                gmail: {
                  attachments?: Array<{
                    contentId?: string;
                    filename: string;
                    inline: boolean;
                    mimeType: string;
                    partId: string;
                    size: number;
                    storageId?: Id<"_storage">;
                  }>;
                  blockedImages?: number;
                  bulk: boolean;
                  cc: Array<{ address: string; name: string | null }>;
                  from: { address: string; name: string | null };
                  replyTo?: Array<{ address: string; name: string | null }>;
                  html?: string;
                  id: string;
                  internalDate: number;
                  labelIds: Array<string>;
                  model: {
                    modelText?: string;
                    subject?: string;
                    threadRef?: string;
                  };
                  snippet: string;
                  subject: string;
                  text: string;
                  threadId: string;
                  to: Array<{ address: string; name: string | null }>;
                };
                guid: string;
                kind: "send";
              }
            | {
                gmail: {
                  attachments?: Array<{
                    contentId?: string;
                    filename: string;
                    inline: boolean;
                    mimeType: string;
                    partId: string;
                    size: number;
                    storageId?: Id<"_storage">;
                  }>;
                  blockedImages?: number;
                  bulk: boolean;
                  cc: Array<{ address: string; name: string | null }>;
                  from: { address: string; name: string | null };
                  replyTo?: Array<{ address: string; name: string | null }>;
                  html?: string;
                  id: string;
                  internalDate: number;
                  labelIds: Array<string>;
                  model: {
                    modelText?: string;
                    subject?: string;
                    threadRef?: string;
                  };
                  snippet: string;
                  subject: string;
                  text: string;
                  threadId: string;
                  to: Array<{ address: string; name: string | null }>;
                };
                guid: string;
                kind: "sendEmail";
              }
            | {
                kind: "sendContact";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                kind: "sendAttachment";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                guid?: string;
                kind: "sendAttachment";
                ok: true;
                slack?: {
                  clientKey?: string;
                  editedTs?: string;
                  files?: Array<{
                    height?: number;
                    id: string;
                    mimeType?: string;
                    name?: string;
                    size?: number;
                    thumbUrl?: string;
                    url?: string;
                    width?: number;
                  }>;
                  text: string;
                  threadTs?: string;
                  ts: string;
                  user: string;
                };
              }
            | {
                kind: "createFaceTimeLink";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
              }
            | {
                chatGuid: string;
                conversationId?: Id<"comma_conversations">;
                isGroup: boolean;
                kind: "createChat";
                message: {
                  attachments: Array<{
                    filename: string | null;
                    guid: string;
                    height: number | null;
                    mimeType: string | null;
                    originalUrl?: string | null;
                    thumbUrl?: string | null;
                    totalBytes: number | null;
                    width: number | null;
                  }>;
                  chatGuid: string;
                  clientKey?: string;
                  dateCreated: number;
                  dateDelivered: number | null;
                  dateRead: number | null;
                  edited: boolean;
                  error: number;
                  failed?: boolean;
                  guid: string;
                  isAssociatedMessage?: boolean;
                  isFromMe: boolean;
                  isGroupEvent: boolean;
                  isSpam?: boolean;
                  mentions?: Array<{
                    address: string;
                    length: number;
                    start: number;
                  }>;
                  pending?: boolean;
                  reactions: Array<{
                    emoji?: string;
                    isFromMe: boolean;
                    key: string;
                    senderAddress: string | null;
                    senderName: string | null;
                    type?: string;
                  }>;
                  replyToFromMe: boolean | null;
                  replyToGuid: string | null;
                  replyToPreview: string | null;
                  retracted: boolean;
                  sendEffect: string | null;
                  sender: { address: string; name: string | null } | null;
                  service: "iMessage" | "SMS";
                  special:
                    | { kind: "contact"; name: string | null }
                    | { kind: "location" }
                    | { kind: "apple-cash" }
                    | { kind: "poll" }
                    | { kind: "unknown"; label: string }
                    | null;
                  text: string;
                };
                participants: Array<string>;
                service: "iMessage" | "SMS";
              }
            | {
                kind: "schedule";
                scheduled: {
                  chatGuid: string;
                  chatName: string;
                  error: string | null;
                  id: number;
                  sendAt: number;
                  sentAt: number | null;
                  status:
                    | "pending"
                    | "in-progress"
                    | "complete"
                    | "failed"
                    | "interrupted"
                    | "expired";
                  text: string;
                };
              }
            | {
                kind: "editScheduled";
                scheduled: {
                  chatGuid: string;
                  chatName: string;
                  error: string | null;
                  id: number;
                  sendAt: number;
                  sentAt: number | null;
                  status:
                    | "pending"
                    | "in-progress"
                    | "complete"
                    | "failed"
                    | "interrupted"
                    | "expired";
                  text: string;
                };
              }
            | {
                kind: "transcribe";
                transcript:
                  | { state: "not-requested" }
                  | { state: "working" }
                  | { state: "ready"; text: string }
                  | { detail: string; state: "unavailable" }
                  | { error: string; state: "failed" };
              }
            | {
                kind: "suggestions";
                suggestions: {
                  basedOnMessageGuid: string | null;
                  event: {
                    durationMinutes: number;
                    inviteEmails: Array<string>;
                    location: string | null;
                    start: string;
                    title: string;
                  } | null;
                  fallback: boolean;
                  generatedAt: number;
                  noReply: boolean;
                  recipeVersion: number;
                  selectedModel: "opus" | "terra";
                  servedModel: "opus" | "terra";
                  stale: boolean;
                  suggestions: Array<{
                    id: string;
                    kind: "text" | "reaction";
                    reaction: string | null;
                    strategy:
                      | "answer"
                      | "clarify"
                      | "advance"
                      | "defer"
                      | "decline"
                      | "close"
                      | "react";
                    targetMessageGuid: string | null;
                    targetMessagePreview: string | null;
                    targetPartIndex: number | null;
                    text: string;
                    vibe:
                      | "curious"
                      | "affirmative"
                      | "cautious"
                      | "boundary"
                      | "playful";
                  }>;
                };
              }
            | {
                contact: {
                  confidence: "high" | "medium" | "low";
                  name: string | null;
                  reasoning: string;
                };
                kind: "identify";
              }
            | { kind: "react"; ok: true }
            | { kind: "edit"; ok: true }
            | { kind: "unsend"; ok: true }
            | { kind: "delete"; ok: true }
            | { kind: "markRead"; ok: true }
            | { kind: "markUnread"; ok: true }
            | { kind: "settle"; ok: true }
            | { kind: "unsettle"; ok: true }
            | { kind: "pin"; ok: true }
            | { kind: "mute"; ok: true }
            | { kind: "rename"; ok: true }
            | { kind: "cancelScheduled"; ok: true }
            | { kind: "participant"; ok: true }
            | { kind: "leaveGroup"; ok: true }
            | { kind: "deleteChat"; ok: true }
            | { kind: "sendScheduledNow"; ok: true }
            | { kind: "typing"; ok: true }
            | { kind: "suggestionFeedback"; ok: true }
            | { kind: "clearSuggestionLearning"; ok: true }
            | { kind: "archive"; ok: true }
            | { kind: "unarchive"; ok: true }
            | { kind: "personSummary"; ok: true };
          resultGuid?: string;
          route?:
            | {
                accountId?: Id<"comma_accounts">;
                chatGuid: string;
                platform: "imessage";
              }
            | {
                accountId: Id<"comma_accounts">;
                channel: string;
                platform: "slack";
                threadTs?: string;
              }
            | {
                accountId: Id<"comma_accounts">;
                platform: "gmail";
                threadId: string;
              };
          status: "pending" | "claimed" | "sent" | "failed" | "unknown";
          updatedAt: number;
        } | null
      >;
    };
    pendingSends: {
      expire: FunctionReference<
        "mutation",
        "internal",
        { clientKey: string },
        null
      >;
    };
    personSummaries: {
      due: FunctionReference<
        "mutation",
        "internal",
        { personId: Id<"people"> },
        null
      >;
      personSummaryContext: FunctionReference<
        "mutation",
        "internal",
        { personId: Id<"people"> },
        {
          lines: Array<{
            at: number;
            conversation: string;
            conversationId: Id<"comma_conversations">;
            fromMe: boolean;
            kind: "dm" | "group";
            platform: "imessage" | "slack" | "gmail";
            sender: string;
            text: string;
          }>;
          name: string;
          notes?: string;
          organization?: string;
        } | null
      >;
      personSummaryPublish: FunctionReference<
        "mutation",
        "internal",
        {
          personId: Id<"people">;
          summary: {
            basedOnAt: number;
            generatedAt: number;
            model: string;
            points: Array<string>;
            text: string;
          };
        },
        boolean
      >;
    };
    photos: {
      setContactPhoto: FunctionReference<
        "mutation",
        "internal",
        { address: string; hash: string; storageId: Id<"_storage"> },
        boolean
      >;
    };
    presence: {
      expireTyping: FunctionReference<
        "mutation",
        "internal",
        { commandId: Id<"comma_outbox"> },
        null
      >;
      publish: FunctionReference<
        "mutation",
        "internal",
        {
          state:
            | {
                conversationId: Id<"comma_conversations">;
                expiresAt: number;
                kind: "presence";
                peerTyping: boolean;
                updatedAt: number;
              }
            | {
                capabilities:
                  | {
                      emojiReactions: boolean;
                      executor: "imessage";
                      privateApi: boolean;
                    }
                  | { executor: "slack" }
                  | { executor: "gmail" }
                  | {
                      executor: "ai";
                      suggestions: boolean;
                      whisperAvailable: boolean;
                      whisperDetail?: string;
                    };
                connected: boolean;
                detail?: string;
                key: string;
                kind: "executorStatus";
                lastSeenAt: number;
              }
            | {
                emojiReactions?: boolean;
                key: "mini";
                kind: "bridgeState";
                lastSeenAt: number;
                privateApi: boolean;
                reactionSuggestions: boolean;
                suggestions: boolean;
                whisperAvailable: boolean;
                whisperDetail?: string;
              }
            | { claimToken: string; clientKey: string; kind: "typingCurrent" };
        },
        boolean
      >;
    };
    scheduledSends: {
      fire: FunctionReference<
        "mutation",
        "internal",
        { scheduledId: Id<"comma_scheduled">; sendAt: number },
        null
      >;
    };
    slackAuth: {
      accountCredentials: FunctionReference<
        "query",
        "internal",
        { accountId: Id<"comma_accounts"> },
        {
          credentials?: { ciphertext: string; iv: string; keyVersion: number };
          externalId: string;
        } | null
      >;
      connect: FunctionReference<
        "mutation",
        "internal",
        {
          credentials: { ciphertext: string; iv: string; keyVersion: number };
          externalId: string;
          label: string;
          selfHandle: string;
        },
        Id<"comma_accounts">
      >;
      consumeState: FunctionReference<
        "mutation",
        "internal",
        { platform: "imessage" | "slack" | "gmail"; state: string },
        { gmailApp?: "workspace" | "personal"; verifier?: string } | null
      >;
      disconnect: FunctionReference<
        "mutation",
        "internal",
        { accountId: Id<"comma_accounts"> },
        null
      >;
      saveState: FunctionReference<
        "mutation",
        "internal",
        {
          expiresAt: number;
          gmailApp?: "workspace" | "personal";
          platform: "imessage" | "slack" | "gmail";
          state: string;
          verifier?: string;
        },
        null
      >;
      stateIsLive: FunctionReference<
        "query",
        "internal",
        { platform: "imessage" | "slack" | "gmail"; state: string },
        boolean
      >;
    };
    slackChannels: {
      followedChannels: FunctionReference<
        "query",
        "internal",
        { accountId: Id<"comma_accounts"> },
        Array<string>
      >;
    };
    slackEvents: {
      applyDeferredEvent: FunctionReference<
        "mutation",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          attempt: number;
          event:
            | { channel: string; kind: "deleted"; ts: string }
            | {
                at: number;
                channel: string;
                kind: "reaction";
                name: string;
                removed: boolean;
                ts: string;
                user: string;
              };
        },
        null
      >;
      receive: FunctionReference<
        "mutation",
        "internal",
        {
          event:
            | {
                channel: string;
                channelType: "im" | "mpim" | "channel" | "group";
                kind: "message";
                message: {
                  clientKey?: string;
                  editedTs?: string;
                  files?: Array<{
                    height?: number;
                    id: string;
                    mimeType?: string;
                    name?: string;
                    size?: number;
                    thumbUrl?: string;
                    url?: string;
                    width?: number;
                  }>;
                  text: string;
                  threadTs?: string;
                  ts: string;
                  user: string;
                };
              }
            | { channel: string; kind: "deleted"; ts: string }
            | {
                kind: "user";
                user: {
                  email?: string;
                  id: string;
                  image?: string;
                  name: string;
                };
              }
            | {
                at: number;
                channel: string;
                kind: "reaction";
                name: string;
                removed: boolean;
                ts: string;
                user: string;
              }
            | null;
          eventId: string;
          teamId: string;
        },
        null
      >;
    };
    slackFiles: {
      downloadFiles: FunctionReference<
        "action",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          attempt?: number;
          downloads: Array<{
            attachmentId: Id<"comma_attachments">;
            mimeType?: string;
            size?: number;
            thumbUrl?: string;
            url?: string;
          }>;
          rateLimits?: number;
        },
        null
      >;
      storeFile: FunctionReference<
        "mutation",
        "internal",
        {
          attachmentId: Id<"comma_attachments">;
          originalStorageId?: Id<"_storage">;
          thumbStorageId?: Id<"_storage">;
        },
        null
      >;
    };
    slackLane: {
      findSend: FunctionReference<
        "action",
        "internal",
        { clientKey: string; last: boolean },
        null
      >;
      landFoundSend: FunctionReference<
        "mutation",
        "internal",
        {
          candidates: Array<{
            clientKey?: string;
            editedTs?: string;
            files?: Array<{
              height?: number;
              id: string;
              mimeType?: string;
              name?: string;
              size?: number;
              thumbUrl?: string;
              url?: string;
              width?: number;
            }>;
            text: string;
            threadTs?: string;
            ts: string;
            user: string;
          }>;
          clientKey: string;
        },
        boolean
      >;
      newestTs: FunctionReference<
        "query",
        "internal",
        { channel: string; conversationId: Id<"comma_conversations"> },
        string | null
      >;
    };
    slackSync: {
      accountSelf: FunctionReference<
        "query",
        "internal",
        { accountId: Id<"comma_accounts"> },
        string
      >;
      backfill: FunctionReference<
        "action",
        "internal",
        { accountId: Id<"comma_accounts">; key?: string; run: string },
        null
      >;
      backfillState: FunctionReference<
        "query",
        "internal",
        { accountId: Id<"comma_accounts">; key?: string },
        string | null
      >;
      backstop: FunctionReference<"action", "internal", {}, null>;
      backstopTargets: FunctionReference<
        "query",
        "internal",
        {},
        Array<{
          accountId: Id<"comma_accounts">;
          knownDms?: Array<string>;
          refs: Array<
            | { channel: string; type: "im" | "mpim" | "channel" }
            | { channel: string; threadTs: string; type: "thread" }
          >;
          since: number;
          skip: Array<string>;
        }>
      >;
      finishBackstop: FunctionReference<
        "mutation",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          at: number;
          knownDms?: Array<string>;
        },
        null
      >;
      ingestBatch: FunctionReference<
        "mutation",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          conversations: Array<{
            members?: Array<string>;
            messages: Array<{
              clientKey?: string;
              editedTs?: string;
              files?: Array<{
                height?: number;
                id: string;
                mimeType?: string;
                name?: string;
                size?: number;
                thumbUrl?: string;
                url?: string;
                width?: number;
              }>;
              text: string;
              threadTs?: string;
              ts: string;
              user: string;
            }>;
            name?: string;
            ref:
              | { channel: string; type: "im" | "mpim" | "channel" }
              | { channel: string; threadTs: string; type: "thread" };
          }>;
          users: Array<{
            email?: string;
            id: string;
            image?: string;
            name: string;
          }>;
        },
        { skipped: number; written: number }
      >;
      ingestEvent: FunctionReference<
        "action",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          attempt?: number;
          isNew: boolean;
          message: {
            clientKey?: string;
            editedTs?: string;
            files?: Array<{
              height?: number;
              id: string;
              mimeType?: string;
              name?: string;
              size?: number;
              thumbUrl?: string;
              url?: string;
              width?: number;
            }>;
            text: string;
            threadTs?: string;
            ts: string;
            user: string;
          };
          ref:
            | { channel: string; type: "im" | "mpim" | "channel" }
            | { channel: string; threadTs: string; type: "thread" };
        },
        null
      >;
      pruneEvents: FunctionReference<"mutation", "internal", {}, null>;
      refreshUsers: FunctionReference<"mutation", "internal", {}, number>;
      saveBackfill: FunctionReference<
        "mutation",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          key?: string;
          run: string;
          state: string;
        },
        boolean
      >;
      startBackfill: FunctionReference<
        "mutation",
        "internal",
        { accountId: Id<"comma_accounts"> },
        null
      >;
      startFilesBackfill: FunctionReference<
        "mutation",
        "internal",
        { accountId: Id<"comma_accounts"> },
        { channels: number; threads: number }
      >;
      unheldDms: FunctionReference<
        "query",
        "internal",
        {
          accountId: Id<"comma_accounts">;
          candidates: Array<{ id: string; type: "im" | "mpim" }>;
        },
        Array<string>
      >;
      unknownUsers: FunctionReference<
        "query",
        "internal",
        { userIds: Array<string> },
        Array<string>
      >;
    };
    suggestions: {
      clearBatch: FunctionReference<
        "mutation",
        "internal",
        { clearedAt: number },
        null
      >;
      precompute: FunctionReference<
        "mutation",
        "internal",
        { conversationId: Id<"comma_conversations">; messageGuid: string },
        null
      >;
      publish: FunctionReference<
        "mutation",
        "internal",
        {
          update:
            | {
                conversationId: Id<"comma_conversations">;
                kind: "publish";
                model: "opus" | "terra";
                startedAt: number;
                suggestions: {
                  basedOnMessageGuid: string | null;
                  event: {
                    durationMinutes: number;
                    inviteEmails: Array<string>;
                    location: string | null;
                    start: string;
                    title: string;
                  } | null;
                  fallback: boolean;
                  generatedAt: number;
                  noReply: boolean;
                  recipeVersion: number;
                  selectedModel: "opus" | "terra";
                  servedModel: "opus" | "terra";
                  stale: boolean;
                  suggestions: Array<{
                    id: string;
                    kind: "text" | "reaction";
                    reaction: string | null;
                    strategy:
                      | "answer"
                      | "clarify"
                      | "advance"
                      | "defer"
                      | "decline"
                      | "close"
                      | "react";
                    targetMessageGuid: string | null;
                    targetMessagePreview: string | null;
                    targetPartIndex: number | null;
                    text: string;
                    vibe:
                      | "curious"
                      | "affirmative"
                      | "cautious"
                      | "boundary"
                      | "playful";
                  }>;
                };
              }
            | { clearedAt: number; clientKey: string; kind: "clear" };
        },
        boolean
      >;
    };
    t3Drafts: {
      replies: FunctionReference<
        "query",
        "internal",
        { items: Array<{ conversationId: string; since: number }> },
        { items: Array<{ at: number; conversationId: string; platform: "imessage" | "slack" }> }
      >;
      discard: FunctionReference<
        "mutation",
        "internal",
        {
          baseUpdatedAt?: number;
          clientKey?: string;
          conversationId: Id<"comma_conversations">;
          draftId: Id<"comma_drafts">;
        },
        | { status: "gone" }
        | {
            delivery: {
              at: number;
              attempt: number;
              reason?: string;
              state: "sending" | "sent" | "delivered" | "failed" | "unknown";
            };
            status: "existing";
          }
        | { status: "changed"; text: string; updatedAt: number }
        | { status: "discarded" }
      >;
      history: FunctionReference<
        "query",
        "internal",
        {
          conversationId: Id<"comma_conversations">;
          cursor?: string;
          draftId: Id<"comma_drafts">;
          updatedAt: number;
        },
        | { error: "draft_mismatch" }
        | {
            messages: Array<{
              attachments: Array<string>;
              id: Id<"comma_messages">;
              isFromMe: boolean;
              sender: string;
              sentAt: number;
              text: string;
            }>;
            nextCursor?: string;
          }
      >;
      prepare: FunctionReference<
        "mutation",
        "internal",
        {
          attachments?: Array<{
            filename: string;
            mimeType: string;
            storageId: Id<"_storage">;
          }>;
          force?: boolean;
          note?: string;
          text: string;
          to: string;
        },
        | { error: "no_conversation" | "user_draft" }
        | { error: "agent_draft"; existingNote?: string }
        | {
            attachments: Array<{ filename: string }>;
            baseline: { at: number | null; messageId: string | null };
            conversationId: Id<"comma_conversations">;
            direct: boolean;
            draftId: Id<"comma_drafts">;
            path: string;
            platform: "imessage" | "slack" | "gmail";
            recipient: { address: string; name: string };
            subject?: string;
            updatedAt: number;
          }
      >;
      read: FunctionReference<
        "query",
        "internal",
        {
          conversationId: Id<"comma_conversations">;
          draftId: Id<"comma_drafts">;
          recipientAddress: string;
          updatedAt: number;
        },
        | { error: "draft_mismatch" }
        | {
            attachments: Array<{ filename: string }>;
            baseline: { at: number | null; messageId: string | null };
            conversationId: Id<"comma_conversations">;
            direct: boolean;
            draftId: Id<"comma_drafts">;
            path: string;
            platform: "imessage" | "slack" | "gmail";
            recipient: { address: string; name: string };
            source: "agent";
            subject?: string;
            text: string;
            updatedAt: number;
          }
      >;
      send: FunctionReference<
        "mutation",
        "internal",
        {
          allowChanged?: boolean;
          attempt?: number;
          baseUpdatedAt: number;
          baseline?: { at: number | null; messageId: string | null };
          clientKey: string;
          conversationId: Id<"comma_conversations">;
          draftId: Id<"comma_drafts">;
          recipientAddress?: string;
          subject?: string;
          text: string;
        },
        | { status: "gone" }
        | {
            delivery: {
              at: number;
              attempt: number;
              reason?: string;
              state: "sending" | "sent" | "delivered" | "failed" | "unknown";
            };
            status: "existing";
          }
        | { status: "queued" }
        | { status: "changed"; text: string; updatedAt: number }
        | {
            at: number;
            by: "me" | "them";
            senderName?: string;
            status: "conversation_changed";
          }
      >;
      status: FunctionReference<
        "query",
        "internal",
        {
          items: Array<{
            baseline?: { at: number | null; messageId: string | null };
            clientKey?: string;
            conversationId: string;
            draftId: string;
            key: string;
            updatedAt?: number;
          }>;
        },
        {
          items: Array<{
            delivery: {
              at: number;
              attempt: number;
              reason?: string;
              state: "sending" | "sent" | "delivered" | "failed" | "unknown";
            } | null;
            direct: boolean;
            draft: "current" | "replaced" | "gone";
            edited: boolean;
            key: string;
            mine: { at: number } | null;
            theirs: { at: number; senderName: string } | null;
          }>;
        }
      >;
      update: FunctionReference<
        "mutation",
        "internal",
        {
          baseUpdatedAt?: number;
          clientKey?: string;
          conversationId: Id<"comma_conversations">;
          draftId: Id<"comma_drafts">;
          text: string;
        },
        | { status: "gone" }
        | {
            delivery: {
              at: number;
              attempt: number;
              reason?: string;
              state: "sending" | "sent" | "delivered" | "failed" | "unknown";
            };
            status: "existing";
          }
        | { status: "changed"; text: string; updatedAt: number }
        | { status: "saved"; updatedAt: number }
      >;
    };
    talkItems: {
      close: FunctionReference<
        "mutation",
        "internal",
        { bot: string; itemId: string },
        { closed: boolean; missing?: boolean }
      >;
      listForBot: FunctionReference<
        "query",
        "internal",
        { bot: string },
        Array<{
          conversationId?: Id<"comma_conversations">;
          doneAt?: number;
          doneBy?: "bot" | "milad";
          due?: string;
          itemId: string;
          personId?: Id<"people">;
          points?: Array<string>;
          updatedAt: number;
          why: string;
        }>
      >;
      upsert: FunctionReference<
        "mutation",
        "internal",
        {
          bot: string;
          due?: string;
          itemId: string;
          points?: Array<string>;
          to: {
            address?: string;
            chatGuid?: string;
            conversationId?: Id<"comma_conversations">;
            personId?: Id<"people">;
          };
          why: string;
        },
        {
          conversationId?: Id<"comma_conversations">;
          created: boolean;
          id: Id<"comma_talk_items">;
          personId?: Id<"people">;
        }
      >;
    };
    today: {
      expireRun: FunctionReference<
        "mutation",
        "internal",
        { attempt: number; day: string; status: "requested" | "building" },
        null
      >;
      todayCandidates: FunctionReference<
        "mutation",
        "internal",
        { cursor: string | null; numItems: number },
        {
          continueCursor: string;
          isDone: boolean;
          page: Array<{
            conversationId: Id<"comma_conversations">;
            crm?: {
              is_favorite?: boolean;
              priority?: number;
              tags?: Array<string>;
            };
            isGroup: boolean;
            kind: "dm" | "group" | "channel" | "thread" | "emailThread";
            lastMessageAt: number;
            platform: "imessage" | "slack" | "gmail";
            state: "needsYou" | "waiting";
            title: string;
            unreadCount: number;
          }>;
        }
      >;
      todayClaim: FunctionReference<
        "mutation",
        "internal",
        { attempt: number; claimId: string; day: string },
        {
          basis: { sessionId: string; snapshotAt: number } | null;
          mode: "update" | "fresh";
          startedAt: number;
        } | null
      >;
      todayFinish: FunctionReference<
        "mutation",
        "internal",
        {
          attempt: number;
          day: string;
          outcome:
            | {
                ok: true;
                queue: {
                  brief: string;
                  candidateCount?: number;
                  groups: Array<{ context: string; id: string; title: string }>;
                  items: Array<{
                    anchor?: string;
                    conversationId: Id<"comma_conversations">;
                    group: string;
                    rank: number;
                    reason: string;
                  }>;
                  model: string;
                  openAtSnapshot: Array<Id<"comma_conversations">>;
                  readCount: number;
                  session?: { id: string; startedAt: number; updates: number };
                  snapshotAt: number;
                };
              }
            | { error: string; ok: false };
        },
        boolean
      >;
      todaySchedule: FunctionReference<
        "mutation",
        "internal",
        { day: string; dayStart: number },
        | {
            attempt: number;
            mode?: "update" | "fresh";
            requestedAt: number;
            source: "schedule" | "user";
            status: "requested";
          }
        | {
            attempt: number;
            claimId: string;
            mode?: "update" | "fresh";
            requestedAt: number;
            source: "schedule" | "user";
            startedAt: number;
            status: "building";
          }
        | {
            attempt: number;
            finishedAt: number;
            mode?: "update" | "fresh";
            source: "schedule" | "user";
            status: "done";
          }
        | {
            attempt: number;
            error: string;
            failedAt: number;
            mode?: "update" | "fresh";
            source: "schedule" | "user";
            status: "failed";
          }
      >;
    };
  };
  identity: {
    admin: {
      deletePersonByHandle: FunctionReference<
        "mutation",
        "internal",
        { handle: string },
        any
      >;
      migratePersonTags: FunctionReference<"mutation", "internal", {}, any>;
      migratePriorityToNumeric: FunctionReference<
        "mutation",
        "internal",
        {},
        any
      >;
      rederiveLockedStructuredNames: FunctionReference<
        "mutation",
        "internal",
        {},
        any
      >;
      removeStaleCardHandle: FunctionReference<
        "mutation",
        "internal",
        {
          clearPhoto?: boolean;
          handle: string;
          source: string;
          sourceContactId: string;
        },
        any
      >;
    };
    airtableSync: {
      reconcileLegacyAirtableHumans: FunctionReference<
        "action",
        "internal",
        {
          apply?: boolean;
          plan?: {
            afterRemovalFingerprint: string;
            batchPostwriteFingerprints?: Array<string>;
            batchPrewriteFingerprints?: Array<string>;
            beforeRemovalFingerprint: string;
            cardsFingerprint: string;
            initialFingerprint: string;
            legacy: Array<{ fingerprint: string; id: Id<"identities"> }>;
            protectedLegacy?: Array<{
              fingerprint: string;
              id: Id<"identities">;
            }>;
            replacementFingerprint: string;
            semanticGuard?: {
              afterRemovalFingerprint: string;
              allowAppleUpdatedAt: boolean;
              beforeRemovalFingerprint: string;
              derivedPeople: Array<Id<"people">>;
              initialFingerprint: string;
              legacyFingerprint: string;
              legacyOwnerRows: Array<{
                allowedPersonIds: Array<Id<"people">>;
                id: Id<"identities">;
              }>;
              scope?: "touched";
              touchedPersonIds?: Array<Id<"people">>;
            };
          };
        },
        any
      >;
      syncAirtableHumans: FunctionReference<"action", "internal", {}, any>;
    };
    canonicalReconciliation: {
      cleanupState: FunctionReference<
        "query",
        "internal",
        {
          semanticGuard?: {
            afterRemovalFingerprint: string;
            allowAppleUpdatedAt: boolean;
            beforeRemovalFingerprint: string;
            derivedPeople: Array<Id<"people">>;
            initialFingerprint: string;
            legacyFingerprint: string;
            legacyOwnerRows: Array<{
              allowedPersonIds: Array<Id<"people">>;
              id: Id<"identities">;
            }>;
            scope?: "touched";
            touchedPersonIds?: Array<Id<"people">>;
          };
        },
        any
      >;
      reconcileBatch: FunctionReference<
        "mutation",
        "internal",
        {
          cards: Array<{
            canonicalHumanId: string | null;
            display_name?: string;
            emails: Array<string>;
            first_name?: string;
            humanId: string;
            last_name?: string;
            phones: Array<string>;
          }>;
          expectedPostwriteFingerprint?: string;
          expectedStateFingerprint?: string;
          semanticGuard?: {
            afterRemovalFingerprint: string;
            allowAppleUpdatedAt: boolean;
            beforeRemovalFingerprint: string;
            derivedPeople: Array<Id<"people">>;
            initialFingerprint: string;
            legacyFingerprint: string;
            legacyOwnerRows: Array<{
              allowedPersonIds: Array<Id<"people">>;
              id: Id<"identities">;
            }>;
            scope?: "touched";
            touchedPersonIds?: Array<Id<"people">>;
          };
        },
        {
          identitiesRemoved: number;
          identitiesWritten: number;
          linksUpdated: number;
          peopleReused: number;
          skippedNoMatch: number;
        }
      >;
      removeLegacy: FunctionReference<
        "mutation",
        "internal",
        {
          plan: {
            afterRemovalFingerprint: string;
            batchPostwriteFingerprints?: Array<string>;
            batchPrewriteFingerprints?: Array<string>;
            beforeRemovalFingerprint: string;
            cardsFingerprint: string;
            initialFingerprint: string;
            legacy: Array<{ fingerprint: string; id: Id<"identities"> }>;
            protectedLegacy?: Array<{
              fingerprint: string;
              id: Id<"identities">;
            }>;
            replacementFingerprint: string;
            semanticGuard?: {
              afterRemovalFingerprint: string;
              allowAppleUpdatedAt: boolean;
              beforeRemovalFingerprint: string;
              derivedPeople: Array<Id<"people">>;
              initialFingerprint: string;
              legacyFingerprint: string;
              legacyOwnerRows: Array<{
                allowedPersonIds: Array<Id<"people">>;
                id: Id<"identities">;
              }>;
              scope?: "touched";
              touchedPersonIds?: Array<Id<"people">>;
            };
          };
        },
        any
      >;
      sourceState: FunctionReference<
        "query",
        "internal",
        {},
        { humanIds: Array<string>; legacyCount: number }
      >;
    };
    ingestContacts: {
      exportLooksPartial: FunctionReference<
        "query",
        "internal",
        { values: Array<string> },
        boolean
      >;
      ingestContactsBatch: FunctionReference<
        "mutation",
        "internal",
        {
          contacts: Array<{
            airtable_record_id?: string;
            display_name?: string;
            emails: Array<string>;
            first_name?: string;
            last_name?: string;
            nickname?: string;
            phones: Array<string>;
            shared_handles?: Array<string>;
            source_contact_id?: string;
          }>;
          link_only?: boolean;
          source: string;
        },
        any
      >;
      withdrawMissingHandles: FunctionReference<
        "mutation",
        "internal",
        { cardHandles?: Array<string>; values: Array<string> },
        { remaining: number; withdrawn: number }
      >;
    };
    internal: {
      assignCluster: FunctionReference<
        "mutation",
        "internal",
        { identityIds: Array<Id<"identities">> },
        any
      >;
      listChatsPage: FunctionReference<
        "query",
        "internal",
        { cursor: string | null; numItems: number },
        any
      >;
      listIdentitiesPage: FunctionReference<
        "query",
        "internal",
        { cursor: string | null; numItems: number },
        any
      >;
      stats: FunctionReference<"query", "internal", {}, any>;
      upsertIdentitiesBatch: FunctionReference<
        "mutation",
        "internal",
        {
          items: Array<{
            chat_count: number;
            display_name?: string;
            img_url?: string;
            is_self: boolean;
            kind: string;
            last_seen_at?: string;
            network?: string;
            normalized: string;
            phone_number?: string;
            source: string;
            value: string;
          }>;
        },
        any
      >;
    };
    resolve: {
      resolveIdentities: FunctionReference<"action", "internal", {}, any>;
    };
  };
  routines: {
    crons: {
      dailyRoutineGeneration: FunctionReference<"action", "internal", any, any>;
    };
    internalActions: {
      createRoutineTaskInTodoist: {
        createRoutineTaskInTodoist: FunctionReference<
          "action",
          "internal",
          { routineTaskId: Id<"routineTasks"> },
          any
        >;
      };
      generateAndCreateRoutineTasks: {
        generateAndCreateRoutineTasks: FunctionReference<
          "action",
          "internal",
          { routineId: Id<"routines"> },
          any
        >;
      };
      generateDailyRoutineTasks: {
        generateDailyRoutineTasks: FunctionReference<
          "action",
          "internal",
          any,
          any
        >;
      };
      manuallyGenerateRoutineTasks: {
        manuallyGenerateRoutineTasks: FunctionReference<
          "action",
          "internal",
          any,
          any
        >;
      };
    };
    internalMutations: {
      createRoutine: {
        createRoutine: FunctionReference<
          "mutation",
          "internal",
          {
            category?: string;
            description?: string;
            duration:
              | "5min"
              | "15min"
              | "30min"
              | "45min"
              | "1hr"
              | "2hr"
              | "3hr"
              | "4hr";
            frequency:
              | "Daily"
              | "Twice a Week"
              | "Weekly"
              | "Every Other Week"
              | "Monthly"
              | "Every Other Month"
              | "Quarterly"
              | "Twice a Year"
              | "Yearly"
              | "Every Other Year";
            idealDay?: number;
            name: string;
            priority?: number;
            timeOfDay?: "Morning" | "Day" | "Evening" | "Night";
            todoistLabels?: Array<string>;
            todoistProjectId?: string;
          },
          any
        >;
      };
      deferRoutine: {
        deferRoutine: FunctionReference<
          "mutation",
          "internal",
          { routineId: Id<"routines"> },
          any
        >;
      };
      deleteRoutine: {
        deleteRoutine: FunctionReference<
          "mutation",
          "internal",
          { routineId: Id<"routines"> },
          any
        >;
      };
      deleteRoutineTask: {
        deleteRoutineTask: FunctionReference<
          "mutation",
          "internal",
          { routineTaskId: Id<"routineTasks"> },
          any
        >;
      };
      generateTasksForRoutine: {
        generateTasksForRoutine: FunctionReference<
          "mutation",
          "internal",
          { routineId: Id<"routines"> },
          any
        >;
      };
      handleDeferredRoutines: {
        handleDeferredRoutines: FunctionReference<
          "mutation",
          "internal",
          {},
          any
        >;
      };
      linkRoutineTask: {
        linkRoutineTask: FunctionReference<
          "mutation",
          "internal",
          { routineTaskId: Id<"routineTasks">; todoistTaskId: string },
          any
        >;
      };
      markRoutineTaskCompleted: {
        markRoutineTaskCompleted: FunctionReference<
          "mutation",
          "internal",
          { completedDate: number; routineTaskId: Id<"routineTasks"> },
          any
        >;
      };
      markRoutineTaskPending: {
        markRoutineTaskPending: FunctionReference<
          "mutation",
          "internal",
          { routineTaskId: Id<"routineTasks"> },
          any
        >;
      };
      markRoutineTaskSkipped: {
        markRoutineTaskSkipped: FunctionReference<
          "mutation",
          "internal",
          { routineTaskId: Id<"routineTasks"> },
          any
        >;
      };
      recalculateRoutineCompletionRate: {
        recalculateRoutineCompletionRate: FunctionReference<
          "mutation",
          "internal",
          { routineId: Id<"routines"> },
          any
        >;
      };
      undeferRoutine: {
        undeferRoutine: FunctionReference<
          "mutation",
          "internal",
          { routineId: Id<"routines"> },
          any
        >;
      };
      updateOverdueRoutineTasks: {
        updateOverdueRoutineTasks: FunctionReference<
          "mutation",
          "internal",
          {},
          any
        >;
      };
      updateRoutine: {
        updateRoutine: FunctionReference<
          "mutation",
          "internal",
          {
            category?: string;
            description?: string;
            duration?:
              | "5min"
              | "15min"
              | "30min"
              | "45min"
              | "1hr"
              | "2hr"
              | "3hr"
              | "4hr";
            frequency?:
              | "Daily"
              | "Twice a Week"
              | "Weekly"
              | "Every Other Week"
              | "Monthly"
              | "Every Other Month"
              | "Quarterly"
              | "Twice a Year"
              | "Yearly"
              | "Every Other Year";
            idealDay?: null | number;
            name?: string;
            priority?: number;
            routineId: Id<"routines">;
            timeOfDay?: null | "Morning" | "Day" | "Evening" | "Night";
            todoistLabels?: Array<string>;
            todoistProjectId?: string;
          },
          any
        >;
      };
    };
    internalQueries: {
      getRoutine: {
        getRoutine: FunctionReference<
          "query",
          "internal",
          { routineId: Id<"routines"> },
          any
        >;
      };
      getRoutinesNeedingGeneration: {
        getRoutinesNeedingGeneration: FunctionReference<
          "query",
          "internal",
          { now: number },
          any
        >;
      };
      getRoutineTask: {
        getRoutineTask: FunctionReference<
          "query",
          "internal",
          { routineTaskId: Id<"routineTasks"> },
          any
        >;
      };
    };
    queries: {
      getRoutineTaskByTodoistId: {
        getRoutineTaskByTodoistId: FunctionReference<
          "query",
          "internal",
          { todoistTaskId: string },
          any
        >;
      };
    };
  };
  saved: {
    ingest: {
      generateUploadUrl: FunctionReference<"mutation", "internal", {}, string>;
      knownIds: FunctionReference<
        "query",
        "internal",
        { platform: "x" | "instagram"; platform_ids: Array<string> },
        Array<string>
      >;
      listUntriaged: FunctionReference<
        "query",
        "internal",
        { limit: number },
        Array<{
          author?: string;
          collections: Array<string>;
          links: Array<string>;
          media: Array<{ type: "image" | "video" }>;
          platform: "x" | "instagram";
          platform_id: string;
          text?: string;
          url: string;
        }>
      >;
      setTriage: FunctionReference<
        "mutation",
        "internal",
        {
          results: Array<{
            platform: "x" | "instagram";
            platform_id: string;
            suggestion:
              | "read later"
              | "try this tool"
              | "add to a project"
              | "drop";
            summary: string;
            tags: Array<string>;
          }>;
        },
        { skipped: number; updated: number }
      >;
      upsertItems: FunctionReference<
        "mutation",
        "internal",
        {
          items: Array<{
            author?: string;
            collections: Array<string>;
            links: Array<string>;
            media: Array<{
              height?: number;
              storage_id?: Id<"_storage">;
              type: "image" | "video";
              url: string;
              width?: number;
            }>;
            platform: "x" | "instagram";
            platform_id: string;
            posted_at?: string;
            raw?: string;
            saved_at?: string;
            text?: string;
            url: string;
          }>;
        },
        { inserted: number; updated: number }
      >;
    };
  };
  todoist: {
    computed: {
      mutations: {
        extractProjectMetadata: {
          extractProjectMetadata: FunctionReference<
            "mutation",
            "internal",
            { projectId?: string },
            any
          >;
        };
        triggerMetadataExtraction: {
          triggerMetadataExtraction: FunctionReference<
            "mutation",
            "internal",
            any,
            any
          >;
        };
      };
    };
    internalMutations: {
      clearAllData: {
        clearAllData: FunctionReference<"mutation", "internal", {}, any>;
      };
      createProjectMetadata: {
        createProjectMetadata: FunctionReference<
          "mutation",
          "internal",
          {
            description?: string;
            last_updated: number;
            priority?: number;
            project_id: string;
            project_type?: "area-of-responsibility" | "project-type";
            scheduled_date?: string;
            source_task_id?: string;
            sync_version: number;
          },
          any
        >;
      };
      initializeSyncState: {
        initializeSyncState: FunctionReference<
          "mutation",
          "internal",
          any,
          any
        >;
      };
      logWebhookEvent: {
        logWebhookEvent: FunctionReference<
          "mutation",
          "internal",
          {
            delivery_id: string;
            error_message?: string;
            event_data_summary: { entity_id: string; entity_type: string };
            event_name: string;
            initiator_email?: string;
            initiator_id?: string;
            processed_at: number;
            processing_time_ms?: number;
            status: "success" | "failed" | "skipped";
            triggered_at: string;
            user_id: string;
            version: string;
          },
          any
        >;
      };
      resetProjectMetadata: {
        resetProjectMetadata: FunctionReference<
          "mutation",
          "internal",
          { metadataId: Id<"todoist_project_metadata">; projectId: string },
          any
        >;
      };
      updateItem: {
        updateItem: FunctionReference<
          "mutation",
          "internal",
          {
            todoistId: string;
            updates: {
              checked?: boolean;
              completed_at?: string | null;
              content?: string;
              deadline?: null | { date: string; lang: string };
              description?: string;
              due?: null | {
                date: string;
                datetime?: string;
                is_recurring?: boolean;
                string?: string;
                timezone?: string | null;
              };
              is_deleted?: boolean;
              labels?: Array<string>;
              parent_id?: string | null;
              priority?: number;
              project_id?: string;
              section_id?: string | null;
              sync_version?: number;
              updated_at?: string;
            };
          },
          any
        >;
      };
      updateProjectMetadata: {
        updateProjectMetadata: FunctionReference<
          "mutation",
          "internal",
          {
            metadataId: Id<"todoist_project_metadata">;
            updates: {
              description?: string | null;
              last_updated: number;
              priority?: number | null;
              project_id: string;
              project_type?: "area-of-responsibility" | "project-type" | null;
              scheduled_date?: string | null;
              sync_version: number;
            };
          },
          any
        >;
      };
      updateSyncToken: {
        updateSyncToken: FunctionReference<
          "mutation",
          "internal",
          { token: string },
          any
        >;
      };
      upsertItem: {
        upsertItem: FunctionReference<
          "mutation",
          "internal",
          {
            force?: boolean;
            item: {
              added_at?: string | null;
              added_by_uid?: string | null;
              assigned_by_uid?: string | null;
              checked?: boolean | number;
              child_order?: number;
              comment_count?: number;
              completed_at?: string | null;
              completed_by_uid?: string | null;
              content: string;
              date_added?: string | null;
              date_completed?: string | null;
              day_order?: number;
              deadline?: { date: string; lang: string } | null;
              description?: string;
              due?: {
                date: string;
                datetime?: string;
                is_recurring?: boolean;
                lang?: string;
                string?: string;
                timezone?: string | null;
              } | null;
              duration?: { amount: number; unit: string } | null;
              id: string;
              is_collapsed?: boolean;
              is_deleted?: boolean | number;
              labels?: Array<string>;
              note_count?: number;
              parent_id?: string | null;
              priority?: number;
              project_id?: string | null;
              responsible_uid?: string | null;
              section_id?: string | null;
              updated_at?: string | null;
              url?: string;
              user_id?: string | null;
            };
            version?: number;
          },
          boolean
        >;
      };
      upsertLabel: {
        upsertLabel: FunctionReference<
          "mutation",
          "internal",
          {
            label: {
              color?: string;
              id: string;
              is_deleted?: boolean | number;
              is_favorite?: boolean | number;
              item_order?: number;
              name: string;
            };
            version?: number;
          },
          boolean
        >;
      };
      upsertNote: {
        upsertNote: FunctionReference<
          "mutation",
          "internal",
          {
            note: {
              content: string;
              file_attachment?: {
                file_name: string;
                file_size: number;
                file_type: string;
                file_url: string;
                upload_state: string;
              } | null;
              id: string;
              is_deleted?: boolean | number;
              item_id: string;
              posted_at: string;
              posted_uid: string;
              project_id?: string;
              reactions?: Record<string, Array<string>> | null;
              uids_to_notify?: Array<string> | null;
            };
          },
          any
        >;
      };
      upsertProject: {
        upsertProject: FunctionReference<
          "mutation",
          "internal",
          {
            project: {
              access?: { configuration?: any; visibility: string };
              can_assign_tasks?: boolean;
              child_order?: number;
              collapsed?: boolean;
              color?: string;
              created_at?: string;
              creator_uid?: string;
              default_order?: number;
              description?: string;
              id: string;
              inbox_project?: boolean;
              is_archived?: boolean | number;
              is_collapsed?: boolean;
              is_deleted?: boolean | number;
              is_favorite?: boolean | number;
              is_frozen?: boolean;
              is_shared?: boolean;
              name: string;
              parent_id?: string | null;
              public_access?: boolean;
              public_key?: string;
              role?: string;
              shared?: boolean;
              updated_at?: string;
              view_style?: string;
            };
            version?: number;
          },
          boolean
        >;
      };
      upsertReminder: {
        upsertReminder: FunctionReference<
          "mutation",
          "internal",
          {
            reminder: {
              date?: string;
              due?: {
                date: string;
                datetime?: string;
                is_recurring?: boolean;
                lang?: string;
                string?: string;
                timezone?: string | null;
              } | null;
              id: string;
              is_deleted?: boolean | number;
              is_urgent?: boolean;
              item_id: string;
              minute_offset?: number;
              mm_offset?: number;
              notify_uid: string;
              service?: string;
              type: string;
            };
          },
          any
        >;
      };
      upsertSection: {
        upsertSection: FunctionReference<
          "mutation",
          "internal",
          {
            section: {
              added_at?: string;
              collapsed?: boolean;
              date_added?: string;
              date_archived?: string;
              id: string;
              is_archived?: boolean | number;
              is_deleted?: boolean | number;
              name: string;
              project_id: string;
              section_order?: number;
              user_id?: string;
            };
          },
          any
        >;
      };
    };
    internalQueries: {
      getFilteredActiveItems: {
        getFilteredActiveItems: FunctionReference<
          "query",
          "internal",
          {
            assigneeFilter?:
              | "all"
              | "unassigned"
              | "assigned-to-me"
              | "assigned-to-others"
              | "not-assigned-to-others";
            currentUserId?: string;
            includeCompleted?: boolean;
            includeStarPrefix?: boolean;
            label?: string;
            limit?: number;
            priority?: number;
            projectId?: string;
          },
          any
        >;
      };
      getSyncState: {
        getSyncState: FunctionReference<"query", "internal", any, any>;
      };
    };
    queries: {
      getItemByTodoistId: {
        getItemByTodoistId: FunctionReference<
          "query",
          "internal",
          { todoistId: string },
          any
        >;
      };
      getWebhookEventByDeliveryId: {
        getWebhookEventByDeliveryId: FunctionReference<
          "query",
          "internal",
          { deliveryId: string },
          any
        >;
      };
    };
    sync: {
      performIncrementalSync: {
        performIncrementalSync: FunctionReference<
          "action",
          "internal",
          any,
          any
        >;
      };
      runInitialSync: {
        runInitialSync: FunctionReference<"action", "internal", any, any>;
      };
    };
  };
};

export declare const components: {};
