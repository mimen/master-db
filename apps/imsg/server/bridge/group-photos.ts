import type { GenericId } from "convex/values";
import type { BBChat } from "../bb-types";
import type { BlueBubbles } from "../bluebubbles";
import type { OverlayDb } from "../db";
import type { ConvexIngest } from "./convex-ingest";
import { choosePrimary } from "../../../../convex/comma/conversationIdentity";
import { toConversationInputs } from "./mapper";
import { RetryWork } from "./retry";

/** When a photo BlueBubbles says it can't serve is asked for again. Every chat refresh offers it, about every two minutes. */
const UNSERVED_RETRY_MS = 60 * 60_000;

/** Mirrors group photos after conversation ingest; upload receipts survive retries and restarts. */
export class GroupPhotoMirror {
  private chats = new Map<string, BBChat>();
  private work: RetryWork;
  private stopped = false;
  /** When to ask again for each photo BlueBubbles answered it can't serve, by guid. A connection error isn't one: that retries as usual. */
  private unserved = new Map<string, number>();

  constructor(bb: Pick<BlueBubbles, "downloadAttachment">, db: OverlayDb, ingest: Pick<ConvexIngest, "post" | "upload">, now = Date.now) {
    this.work = new RetryWork("group photos", async () => {
      let failure: unknown;
      for (const [key, chat] of [...this.chats]) {
        if (this.stopped) break;
        try {
          const guid = chat.properties?.[0]?.groupPhotoGuid || null;
          const receiptKey = `group:${key}`;
          let prior = db.getBridgePhoto(receiptKey);
          if (!guid) {
            if (prior?.hash && !await ingest.post("groupPhoto", { chatGuid: chat.guid, guid: null })) {
              throw new Error(`Group photo conversation missing: ${chat.guid}`);
            }
            if (prior?.hash) db.setBridgePhoto(receiptKey, "", "", true);
          } else if (prior?.hash === guid || (this.unserved.get(guid) ?? 0) <= now()) {
            if (prior?.hash !== guid) {
              const download = await bb.downloadAttachment(guid);
              if (!download.ok || !download.body) {
                this.unserved.set(guid, now() + UNSERVED_RETRY_MS);
                throw new Error(`Group photo download failed: ${guid}`);
              }
              this.unserved.delete(guid);
              const bytes = new Uint8Array(await new Response(download.body).arrayBuffer());
              const contentType = bytes[0] === 0x89 && bytes[1] === 0x50 ? "image/png"
                : new TextDecoder().decode(bytes.slice(4, 8)) === "ftyp" ? "image/heic" : "image/jpeg";
              const storageId = await ingest.upload(bytes, contentType);
              db.setBridgePhoto(receiptKey, guid, storageId, false);
              prior = { hash: guid, storageId, matched: 0 };
            }
            if (!prior.matched) {
              if (!await ingest.post("groupPhoto", { chatGuid: chat.guid, guid,
                storageId: prior.storageId as GenericId<"_storage"> })) throw new Error(`Group photo conversation missing: ${chat.guid}`);
              db.setBridgePhoto(receiptKey, guid, prior.storageId, true);
            }
          }
          if (this.chats.get(key) === chat) this.chats.delete(key);
        } catch (error) {
          console.warn(`comma bridge group photos (${chat.guid}): ${String(error)}`);
          failure ??= error;
        }
      }
      if (failure) throw failure;
    });
  }

  observe(chats: BBChat[]): void {
    for (const row of toConversationInputs(chats)) {
      if (!row.isGroup) continue;
      const primary = choosePrimary(row.chats);
      const chat = chats.find((chat) => chat.guid === primary);
      if (chat) this.chats.set(row.conversationKey, chat);
    }
    this.work.request();
  }
  flush(): Promise<void> { return this.work.flush(); }
  stop(): void { this.stopped = true; this.work.stop(); }
}
