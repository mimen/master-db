import { mkdir } from "node:fs/promises";
import { basename, join, relative, resolve, isAbsolute } from "node:path";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { isPublicPreviewHost } from "../../shared/link-preview";
import { formatMessages } from "../ai/context";
import { safeAttachmentGuid } from "../attachment-guid";
import { ATTACHMENT_LIMIT, modelImage, safeFilename } from "./attachments";
import { personMessages } from "./context";
import type { ChatId, ConversationId, Port, Routes, StorageId } from "./convex-port";

type ToolResult = Awaited<ReturnType<Parameters<typeof tool>[3]>>;

export type ToolDeps = {
  port: Port;
  chatId: ChatId;
  conversationId: ConversationId;
  scratchDir: string;
  timeZone: string;
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** Registers a reset callback invoked when each agent turn ends, clearing abandoned staged files. */
  onTurnEnd?: (reset: () => void) => void;
};

const DOWNLOAD_TIMEOUT_MS = 30_000;

function assertSafeAttachUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL scheme ${parsed.protocol}`);
  }
  if (!isPublicPreviewHost(parsed.hostname)) {
    throw new Error(`Refusing to download from private or local host ${parsed.hostname}`);
  }
  return parsed;
}

async function readBytesCapped(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error(`Download exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit`);
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error(`Download exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

const text = (value: string): ToolResult => ({ content: [{ type: "text", text: value }] });

async function guarded(work: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await work();
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
  }
}

/** Resolves a scratch-relative or absolute path, refusing anything outside the chat's scratch folder. */
export function scratchPath(scratchDir: string, path: string): string {
  const full = resolve(scratchDir, path);
  const inside = relative(scratchDir, full);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) throw new Error(`${path} is outside the scratch folder ${scratchDir}`);
  return full;
}

async function download(deps: ToolDeps, url: string): Promise<{ bytes: Uint8Array; mime: string }> {
  const response = await deps.fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  return {
    bytes: await readBytesCapped(response, ATTACHMENT_LIMIT),
    mime: response.headers.get("content-type")?.split(";")[0] ?? "application/octet-stream",
  };
}

/** The comma MCP tools, bound to one chat's conversation and scratch folder. None sends: send_message asks Milad, and only his Approve reaches the outbox. */
export function commaTools(deps: ToolDeps) {
  const { port, chatId, conversationId } = deps;
  const staged: StorageId[] = [];
  deps.onTurnEnd?.(() => { staged.length = 0; });
  return [
    tool("read_thread", "Read this conversation's messages before a point in time, newest last. Page back with the oldest timestamp you have seen.", {
      beforeMessageAt: z.number().optional().describe("Epoch milliseconds; omit for the latest messages"),
      limit: z.number().int().min(1).max(200).default(40),
    }, (args) => guarded(async () => {
      const context = await port.post("agentContext", { conversationId, beforeMessageAt: args.beforeMessageAt, limit: args.limit });
      const oldest = context.messages[0]?.at;
      return text(`${formatMessages(context.messages, { timeZone: deps.timeZone })}${oldest ? `\n\n(oldest shown: ${oldest})` : "\n\n(no messages)"}`);
    })),
    tool("search_thread", "Search this conversation's full history.", { query: z.string().min(1) },
      (args) => guarded(async () => {
        const messages = await port.post("agentSearch", { conversationId, query: args.query });
        return text(messages.length ? formatMessages(messages, { timeZone: deps.timeZone }) : "(no matches)");
      })),
    tool("read_person", "Read one person's messages in Milad's other conversations (their other DMs and handles, groups, every platform), newest first, each naming its conversation. Name them with a handle from Participants or a personId from get_people; in a one-to-one thread omit both. Page back with the oldest timestamp shown.", {
      handle: z.string().optional(),
      personId: z.string().optional(),
      beforeAt: z.number().optional().describe("Epoch milliseconds; omit for the newest"),
      limit: z.number().int().min(1).max(100).default(30),
    }, (args) => guarded(async () => {
      const result = await port.post("agentPersonContext", {
        conversationId, beforeAt: args.beforeAt, limit: args.limit, maxChars: 12_000,
        ...(args.handle ? { address: args.handle } : {}),
        ...(args.personId ? { personId: args.personId as NonNullable<Routes["agentPersonContext"][0]["personId"]> } : {}),
      });
      if (!result) throw new Error("This is a group thread: pass the person's handle or personId");
      if (!result.lines.length) return text(`(no messages with ${result.name} in other conversations)`);
      const oldest = result.lines.at(-1)!.at;
      return text(`${personMessages(result.lines, deps.timeZone)}\n\n(oldest shown: ${oldest}${result.more ? "; more before it" : ""})`);
    })),
    tool("get_people", "List this conversation's participants with handles, emails and CRM fields.", {},
      () => guarded(async () => text(JSON.stringify(await port.post("agentPeople", { conversationId }))))),
    tool("get_attachment", "Download an attachment from this thread into the scratch folder. Images are returned for you to see.", { guid: z.string() },
      (args) => guarded(async () => {
        const attachment = await port.post("agentAttachment", { conversationId, guid: args.guid });
        if (!attachment) throw new Error(`No attachment ${args.guid} in this thread`);
        if (!attachment.url) throw new Error(`Attachment ${args.guid} has not been copied to Comma's storage yet`);
        const { bytes, mime: served } = await download(deps, attachment.url);
        const mime = attachment.mime ?? served;
        await mkdir(deps.scratchDir, { recursive: true });
        const path = join(deps.scratchDir, safeFilename(attachment.name, safeAttachmentGuid(args.guid)));
        await Bun.write(path, bytes);
        const saved = `Saved ${attachment.name ?? args.guid} (${mime}) to ${path}`;
        if (!mime.startsWith("image/") && !served.startsWith("image/")) return text(saved);
        // Sniff actual bytes and fit to Anthropic's edge/byte limits (handles transcoded HEIC and large iPhone photos).
        const image = await modelImage(path);
        if (!image) return text(saved);
        return { content: [{ type: "image", data: Buffer.from(image.data).toString("base64"), mimeType: image.type }, { type: "text", text: saved }] };
      })),
    tool("attach_file", "Stage a file for the next set_draft call: a path inside the scratch folder, or a URL.", {
      path: z.string().optional(),
      url: z.string().url().optional(),
    }, (args) => guarded(async () => {
      if (!args.path === !args.url) throw new Error("Pass exactly one of path or url");
      const file = args.path
        ? await (async () => {
          const full = scratchPath(deps.scratchDir, args.path!);
          const blob = Bun.file(full);
          if (blob.size > ATTACHMENT_LIMIT) {
            throw new Error(`File exceeds the ${Math.round(ATTACHMENT_LIMIT / (1024 * 1024))} MB limit`);
          }
          return { name: basename(full), bytes: new Uint8Array(await blob.arrayBuffer()), mime: blob.type.split(";")[0] };
        })()
        : await (async () => {
          const parsed = assertSafeAttachUrl(args.url!);
          return { name: safeFilename(parsed.pathname, "attachment"), ...await download(deps, parsed.href) };
        })();
      const storageId = await port.upload(file.bytes, file.mime);
      const recorded = await port.post("agentRecordUpload", { storageId, filename: file.name, mimeType: file.mime });
      staged.push(recorded.storageId);
      return text(`Staged ${file.name} (${recorded.size} bytes). Call set_draft to place it with the reply.`);
    })),
    tool("set_draft", "Put a reply in this conversation's composer, with an optional note for Milad and any staged files. If he has typed there, it shows in the pane instead.", {
      text: z.string(),
      note: z.string().optional(),
    }, (args) => guarded(async () => {
      const attachments = [...staged];
      const { placed } = await port.post("agentDraft", {
        chatId, conversationId, itemKey: `draft-${crypto.randomUUID()}`, text: args.text, note: args.note,
        ...(attachments.length ? { attachments } : {}),
      });
      staged.length = 0;
      return text(placed === "composer"
        ? "The draft is in the composer."
        : "Milad has typed in the composer, so the draft is shown in the pane with a Use in composer button.");
    })),
    tool("send_message", "Ask Milad to approve sending this exact text to this conversation. It shows in the pane with Approve and Reject and goes out only if he taps Approve.", { text: z.string().min(1) },
      (args) => guarded(async () => {
        await port.post("agentRequestSend", { chatId, conversationId, itemKey: `send-${crypto.randomUUID()}`, text: args.text });
        return text("Waiting for Milad: the message is in the pane with Approve and Reject, and it sends only if he taps Approve. Don't ask again or send it another way.");
      })),
  ];
}

export const commaServer = (deps: ToolDeps) => createSdkMcpServer({ name: "comma", tools: commaTools(deps) });
