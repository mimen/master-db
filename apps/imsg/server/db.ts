import { Database } from "bun:sqlite";
import type { TodaySession } from "./today/session";

export interface SuggestionCacheRow {
  conversation_id: string;
  selected_model: string;
  anchor_guid: string;
  recipe_version: number;
  voice_revision: number;
  edit_revision: number;
  payload: string;
  created_at: number;
}

export interface SuggestionFeedbackRow {
  id: string;
  conversation_id: string;
  suggestion_id: string;
  kind: string;
  strategy: string;
  vibe: string;
  selected_model: string;
  served_model: string;
  recipe_version: number;
  suggested_text: string;
  final_text: string;
  selected_at: number;
  sent_at: number;
}

export interface TodayCardRow {
  conversation_id: string;
  window_size: number;
  /** Hash of the card's exact input; see cardKey. */
  input_hash: string;
  model: string;
  payload: string;
}

const TODAY_SESSION_TTL_MS = 7 * 86_400_000;

export class OverlayDb {
  private db: Database;

  constructor(path: string) {
    this.db = new Database(path, { create: true });
    // The bridge and the AI process share this file; a writer waits out the other's write instead of failing.
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    // chat_state, triage_clear_event and triage_open_item held Comma's triage state until Convex took it
    // over. Nothing writes them now; they stay as the rollback copy.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chat_state (
        chat_guid TEXT PRIMARY KEY,
        dismissed_unresponded_guid TEXT,
        dismissed_waiting_guid TEXT,
        muted_unresponded INTEGER NOT NULL DEFAULT 0
      );
    `);
    for (const ddl of [
      "ALTER TABLE chat_state ADD COLUMN marked_unread INTEGER NOT NULL DEFAULT 0;",
      "ALTER TABLE chat_state ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;",
      "ALTER TABLE chat_state ADD COLUMN read_at INTEGER NOT NULL DEFAULT 0;",
    ]) {
      try {
        this.db.exec(ddl);
      } catch {
        // column already exists
      }
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS attachment_transcript (
        attachment_guid TEXT PRIMARY KEY,
        text TEXT NOT NULL
      );
    `);
    // The shadow panel was removed; its transcript and brief cache go with it.
    this.db.exec("DROP TABLE IF EXISTS shadow_message; DROP TABLE IF EXISTS shadow_brief_cache;");
    // Small key/value store for AI state that is not per-chat (voice profile,
    // route cooldowns).
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ai_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    // Suggestion shelf cache. Keyed by the last message guid seen when it was
    // generated, which is what makes the staleness check a string compare.
    // Versioned suggestion results. The selected route participates in the key,
    // so web and Expo clients with different preferences never share a shelf.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS suggestion_result_cache (
        conversation_id TEXT NOT NULL,
        selected_model TEXT NOT NULL,
        anchor_guid TEXT NOT NULL,
        recipe_version INTEGER NOT NULL,
        voice_revision INTEGER NOT NULL,
        edit_revision INTEGER NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (conversation_id, selected_model)
      );
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS suggestion_feedback (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        suggestion_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        strategy TEXT NOT NULL,
        vibe TEXT NOT NULL,
        selected_model TEXT NOT NULL,
        served_model TEXT NOT NULL,
        recipe_version INTEGER NOT NULL,
        suggested_text TEXT NOT NULL,
        final_text TEXT NOT NULL,
        selected_at INTEGER NOT NULL,
        sent_at INTEGER NOT NULL
      );
    `);
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS idx_suggestion_feedback_sent ON suggestion_feedback(sent_at DESC);",
    );
    // Suggestions were keyed by BlueBubbles chat before they read Convex. A cached shelf under a chat key can
    // never hit again; feedback keeps its old key, which only scopes a deleted chat's cleanup.
    try {
      this.db.exec("ALTER TABLE suggestion_result_cache RENAME COLUMN chat_guid TO conversation_id; DELETE FROM suggestion_result_cache;");
    } catch {
      // already keyed by conversation
    }
    try {
      this.db.exec("ALTER TABLE suggestion_feedback RENAME COLUMN chat_guid TO conversation_id;");
    } catch {
      // already keyed by conversation
    }
    // Version 3 invalidates the old string-array cache and removes its private text.
    this.db.exec("DROP TABLE IF EXISTS suggestion_cache;");
    this.pruneSuggestionFeedback();
    // Today build state, written only by the Today worker: when a conversation was last read, for the
    // backlog rotation, each thread's card per message window, valid while its input hash matches, and the
    // model sessions that Updates continue.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS today_read (
        conversation_id TEXT PRIMARY KEY,
        read_at INTEGER NOT NULL
      );
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS today_card_cache (
        conversation_id TEXT NOT NULL,
        window_size INTEGER NOT NULL,
        input_hash TEXT NOT NULL,
        model TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (conversation_id, window_size)
      );
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS today_session (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS triage_clear_event (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chat_guid TEXT NOT NULL,
        message_guid TEXT NOT NULL,
        reason TEXT NOT NULL,
        cleared_at INTEGER NOT NULL,
        UNIQUE(chat_guid, message_guid)
      );
    `);
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS idx_triage_clear_event_at ON triage_clear_event(cleared_at);",
    );
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS triage_open_item (
        chat_guid TEXT PRIMARY KEY,
        message_guid TEXT NOT NULL,
        opened_at INTEGER NOT NULL
      );
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS comma_message_version (
        guid TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, version INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS comma_cursor (
        target TEXT PRIMARY KEY, cursor INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS comma_contact_photo (
        address TEXT PRIMARY KEY, hash TEXT NOT NULL, storage_id TEXT NOT NULL, matched INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS comma_outbox_sends (
        client_key TEXT PRIMARY KEY, created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS comma_media_queue (
        guid TEXT PRIMARY KEY, mime_type TEXT, filename TEXT, created_at INTEGER NOT NULL,
        thumb_done INTEGER NOT NULL DEFAULT 0, original_done INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0, retry_after INTEGER NOT NULL DEFAULT 0,
        thumb_attempts INTEGER NOT NULL DEFAULT 0, thumb_retry_after INTEGER NOT NULL DEFAULT 0,
        original_attempts INTEGER NOT NULL DEFAULT 0, original_retry_after INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
      );
    `);
    this.addMediaColumns();
  }

  /**
   * Adds the retry columns a queue from before them lacks. The bridge and the AI process open this file at the same
   * moment after a deploy, so whichever gets the write lock second has to look again before it adds anything: a column
   * the other just added is an error. A file that has them all takes no lock.
   */
  private addMediaColumns(): void {
    const missing = () => {
      const present = new Set(this.db.query<{ name: string }, []>("PRAGMA table_info(comma_media_queue)").all().map((column) => column.name));
      return ["retry_after", "thumb_attempts", "thumb_retry_after", "original_attempts", "original_retry_after"].filter((column) => !present.has(column));
    };
    if (!missing().length) return;
    this.db.transaction(() => {
      const columns = missing();
      for (const column of columns) this.db.exec(`ALTER TABLE comma_media_queue ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
      if (!columns.includes("thumb_attempts")) return;
      this.db.exec(`
        UPDATE comma_media_queue
        SET thumb_attempts = CASE WHEN thumb_done = 0 THEN attempts ELSE 0 END,
            thumb_retry_after = CASE WHEN thumb_done = 0 THEN retry_after ELSE 0 END,
            original_attempts = CASE WHEN original_done = 0 AND thumb_done = 1 THEN attempts ELSE 0 END,
            original_retry_after = CASE WHEN original_done = 0 AND thumb_done = 1 THEN retry_after ELSE 0 END
        WHERE attempts > 0 OR retry_after > 0
      `);
    }).immediate();
  }

  bridgeVersion(guid: string, fingerprint: string, baseVersion: number): number {
    const prior = this.db.query<{ fingerprint: string; version: number }, [string]>(
      "SELECT fingerprint, version FROM comma_message_version WHERE guid = ?",
    ).get(guid);
    if (prior?.fingerprint === fingerprint && prior.version > baseVersion) return prior.version;
    // The counter is durable before upload. Identical retries keep the same version.
    // It starts above backfill's ROWID * 1000 and has no 999-revision ceiling.
    const version = Math.max(baseVersion, prior?.version ?? 0) + 1;
    if (!Number.isSafeInteger(version)) throw new Error("Comma message version overflow");
    this.db.query(`INSERT INTO comma_message_version (guid, fingerprint, version) VALUES (?, ?, ?)
      ON CONFLICT(guid) DO UPDATE SET fingerprint = excluded.fingerprint, version = excluded.version`)
      .run(guid, fingerprint, version);
    return version;
  }

  getBridgeCursor(target: string): number | null {
    return this.db.query<{ cursor: number }, [string]>("SELECT cursor FROM comma_cursor WHERE target = ?")
      .get(target)?.cursor ?? null;
  }

  setBridgeCursor(target: string, cursor: number): void {
    this.db.query(`INSERT INTO comma_cursor (target, cursor) VALUES (?, ?)
      ON CONFLICT(target) DO UPDATE SET cursor = excluded.cursor`).run(target, cursor);
  }

  getBridgePhoto(address: string): { hash: string; storageId: string; matched: number } | null {
    return this.db.query<{ hash: string; storageId: string; matched: number }, [string]>(
      "SELECT hash, storage_id AS storageId, matched FROM comma_contact_photo WHERE address = ?",
    ).get(address);
  }

  setBridgePhoto(address: string, hash: string, storageId: string, matched: boolean): void {
    this.db.query(`INSERT INTO comma_contact_photo (address, hash, storage_id, matched) VALUES (?, ?, ?, ?)
      ON CONFLICT(address) DO UPDATE SET hash = excluded.hash, storage_id = excluded.storage_id, matched = excluded.matched`)
      .run(address, hash, storageId, Number(matched));
  }

  // ------------------------------------------------------------------ ai state

  getAiMeta(key: string): string | null {
    const row = this.db.query("SELECT value FROM ai_meta WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setAiMeta(key: string, value: string): void {
    this.db
      .query(
        `INSERT INTO ai_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }

  getSuggestionCache(conversationId: string, selectedModel: string): SuggestionCacheRow | null {
    return (
      (this.db
        .query(
          `SELECT conversation_id, selected_model, anchor_guid, recipe_version,
                  voice_revision, edit_revision, payload, created_at
           FROM suggestion_result_cache
           WHERE conversation_id = ? AND selected_model = ?`,
        )
        .get(conversationId, selectedModel) as SuggestionCacheRow | undefined) ?? null
    );
  }

  setSuggestionCache(row: Omit<SuggestionCacheRow, "created_at">): void {
    this.db
      .query(
        `INSERT INTO suggestion_result_cache (
           conversation_id, selected_model, anchor_guid, recipe_version,
           voice_revision, edit_revision, payload, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(conversation_id, selected_model) DO UPDATE SET
           anchor_guid = excluded.anchor_guid,
           recipe_version = excluded.recipe_version,
           voice_revision = excluded.voice_revision,
           edit_revision = excluded.edit_revision,
           payload = excluded.payload,
           created_at = excluded.created_at`,
      )
      .run(
        row.conversation_id,
        row.selected_model,
        row.anchor_guid,
        row.recipe_version,
        row.voice_revision,
        row.edit_revision,
        row.payload,
        Date.now(),
      );
  }

  addSuggestionFeedback(row: SuggestionFeedbackRow): void {
    this.db
      .query(
        `INSERT INTO suggestion_feedback (
           id, conversation_id, suggestion_id, kind, strategy, vibe,
           selected_model, served_model, recipe_version, suggested_text,
           final_text, selected_at, sent_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.conversation_id,
        row.suggestion_id,
        row.kind,
        row.strategy,
        row.vibe,
        row.selected_model,
        row.served_model,
        row.recipe_version,
        row.suggested_text,
        row.final_text,
        row.selected_at,
        row.sent_at,
      );
    this.pruneSuggestionFeedback();
  }

  pruneSuggestionFeedback(now = Date.now()): void {
    const cutoff = now - 90 * 24 * 60 * 60_000;
    this.db.query("DELETE FROM suggestion_feedback WHERE sent_at < ?").run(cutoff);
    this.db.exec(`
      DELETE FROM suggestion_feedback
      WHERE id NOT IN (
        SELECT id FROM suggestion_feedback ORDER BY sent_at DESC, rowid DESC LIMIT 200
      );
    `);
  }

  listSuggestionFeedback(limit = 20): SuggestionFeedbackRow[] {
    return this.db
      .query(
        `SELECT id, conversation_id, suggestion_id, kind, strategy, vibe,
                selected_model, served_model, recipe_version, suggested_text,
                final_text, selected_at, sent_at
         FROM suggestion_feedback
         ORDER BY sent_at DESC, rowid DESC LIMIT ?`,
      )
      .all(Math.min(Math.max(limit, 1), 200)) as SuggestionFeedbackRow[];
  }

  /** A deleted chat's learning goes with it, under its conversation key and the chat key feedback from before carries. */
  deleteSuggestionLearningFor(keys: string[]): void {
    for (const key of keys) {
      this.db.query("DELETE FROM suggestion_feedback WHERE conversation_id = ?").run(key);
      this.db.query("DELETE FROM suggestion_result_cache WHERE conversation_id = ?").run(key);
    }
  }

  clearSuggestionLearning(): void {
    this.db.exec("DELETE FROM suggestion_feedback; DELETE FROM suggestion_result_cache; DROP TABLE IF EXISTS suggestion_cache;");
    for (const key of ["suggestion_voice_profile_v1", "suggestion_edit_rules_v1"]) {
      this.db.query("DELETE FROM ai_meta WHERE key = ?").run(key);
    }
  }

  todayReadAt(): Map<string, number> {
    const rows = this.db.query<{ id: string; at: number }, []>("SELECT conversation_id AS id, read_at AS at FROM today_read").all();
    return new Map(rows.map((row) => [row.id, row.at]));
  }

  markTodayRead(conversationIds: readonly string[], at: number): void {
    const upsert = this.db.query(`INSERT INTO today_read (conversation_id, read_at) VALUES (?, ?)
      ON CONFLICT(conversation_id) DO UPDATE SET read_at = excluded.read_at`);
    this.db.transaction(() => { for (const id of conversationIds) upsert.run(id, at); })();
  }

  getTodayCard(conversationId: string, windowSize: number): TodayCardRow | null {
    return this.db.query<TodayCardRow, [string, number]>(
      `SELECT conversation_id, window_size, input_hash, model, payload FROM today_card_cache
       WHERE conversation_id = ? AND window_size = ?`,
    ).get(conversationId, windowSize) ?? null;
  }

  setTodayCard(row: TodayCardRow): void {
    this.db.query(`INSERT INTO today_card_cache (conversation_id, window_size, input_hash, model, payload, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(conversation_id, window_size) DO UPDATE SET
        input_hash = excluded.input_hash, model = excluded.model, payload = excluded.payload, created_at = excluded.created_at`)
      .run(row.conversation_id, row.window_size, row.input_hash, row.model, row.payload, Date.now());
  }

  getTodaySession(id: string): TodaySession | null {
    const row = this.db.query<{ payload: string }, [string]>("SELECT payload FROM today_session WHERE id = ?").get(id);
    if (!row) return null;
    try {
      return JSON.parse(row.payload) as TodaySession;
    } catch {
      return null;
    }
  }

  /** Upserts the session and drops any untouched for a week; an Update only ever continues the newest. */
  setTodaySession(session: TodaySession): void {
    const now = Date.now();
    this.db.transaction(() => {
      this.db.query(`INSERT INTO today_session (id, payload, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`).run(session.id, JSON.stringify(session), now);
      this.db.query("DELETE FROM today_session WHERE updated_at < ?").run(now - TODAY_SESSION_TTL_MS);
    })();
  }

  // ----------------------------------------------------- comma media queue

  /**
   * Queues attachments for Convex upload. An already-queued guid is left alone unless the bridge now
   * observes it on disk (`isOnDisk: true`), which resets exhausted retries so an iCloud download that
   * arrived late still uploads.
   */
  enqueueMedia(items: { guid: string; mimeType: string | null; filename: string | null; createdAt: number; isOnDisk?: boolean }[]): void {
    if (!items.length) return;
    const insert = this.db.query(`INSERT INTO comma_media_queue (guid, mime_type, filename, created_at)
      VALUES (?, ?, ?, ?) ON CONFLICT(guid) DO NOTHING`);
    const reset = this.db.query(`UPDATE comma_media_queue
      SET thumb_attempts = CASE WHEN thumb_done = 0 THEN 0 ELSE thumb_attempts END,
          thumb_retry_after = CASE WHEN thumb_done = 0 THEN 0 ELSE thumb_retry_after END,
          original_attempts = CASE WHEN original_done = 0 THEN 0 ELSE original_attempts END,
          original_retry_after = CASE WHEN original_done = 0 THEN 0 ELSE original_retry_after END,
          attempts = 0, retry_after = 0, last_error = NULL
      WHERE guid = ? AND (thumb_done = 0 OR original_done = 0)
        AND (thumb_attempts > 0 OR thumb_retry_after > 0 OR original_attempts > 0 OR original_retry_after > 0 OR attempts > 0 OR retry_after > 0)`);
    this.db.transaction(() => {
      for (const item of items) {
        insert.run(item.guid, item.mimeType, item.filename, item.createdAt);
        if (item.isOnDisk === true) reset.run(item.guid);
      }
    })();
  }

  /** Newest first. Thumbnails drain before any original. Skips items backing off or past maxAttempts. */
  nextMedia(stage: "thumb" | "original", limit: number, now = Date.now(), maxAttempts = 8): { guid: string; mimeType: string | null; filename: string | null; attempts: number }[] {
    const doneCol = stage === "thumb" ? "thumb_done" : "original_done";
    const attemptsCol = stage === "thumb" ? "thumb_attempts" : "original_attempts";
    const retryCol = stage === "thumb" ? "thumb_retry_after" : "original_retry_after";
    return this.db.query<{ guid: string; mimeType: string | null; filename: string | null; attempts: number }, [number, number, number]>(
      `SELECT guid, mime_type AS mimeType, filename, ${attemptsCol} AS attempts FROM comma_media_queue
       WHERE ${doneCol} = 0 AND ${attemptsCol} < ? AND ${retryCol} <= ? ORDER BY created_at DESC LIMIT ?`,
    ).all(maxAttempts, now, limit);
  }

  markMedia(guid: string, stage: "thumb" | "original", error?: string, retryAfter = 0): void {
    const doneCol = stage === "thumb" ? "thumb_done" : "original_done";
    const attemptsCol = stage === "thumb" ? "thumb_attempts" : "original_attempts";
    const retryCol = stage === "thumb" ? "thumb_retry_after" : "original_retry_after";
    if (error) {
      this.db.query(
        `UPDATE comma_media_queue SET ${attemptsCol} = ${attemptsCol} + 1, ${retryCol} = ?, last_error = ? WHERE guid = ?`,
      ).run(retryAfter, error, guid);
    } else {
      this.db.query(
        `UPDATE comma_media_queue SET ${doneCol} = 1, ${attemptsCol} = 0, ${retryCol} = 0, last_error = NULL WHERE guid = ?`,
      ).run(guid);
    }
  }

  /** Counts items currently due so one backed-off thumbnail never blocks ready originals. */
  mediaCounts(now = Date.now(), maxAttempts = 8): { thumbsPending: number; originalsPending: number } {
    const row = this.db.query<{ thumbs: number; originals: number }, [number, number, number, number]>(
      `SELECT SUM(thumb_done = 0 AND thumb_attempts < ? AND thumb_retry_after <= ?) AS thumbs,
              SUM(original_done = 0 AND original_attempts < ? AND original_retry_after <= ?) AS originals
       FROM comma_media_queue`,
    ).get(maxAttempts, now, maxAttempts, now);
    return { thumbsPending: row?.thumbs ?? 0, originalsPending: row?.originals ?? 0 };
  }

  /** Earliest future retry timestamp among incomplete items still under maxAttempts, or null. */
  nextMediaRetryAt(now = Date.now(), maxAttempts = 8): number | null {
    const row = this.db.query<{ next: number | null }, [number, number, number, number]>(
      `SELECT MIN(next_retry) AS next FROM (
         SELECT thumb_retry_after AS next_retry FROM comma_media_queue
         WHERE thumb_done = 0 AND thumb_attempts < ? AND thumb_retry_after > ?
         UNION ALL
         SELECT original_retry_after AS next_retry FROM comma_media_queue
         WHERE original_done = 0 AND original_attempts < ? AND original_retry_after > ?
       )`,
    ).get(maxAttempts, now, maxAttempts, now);
    return row?.next ?? null;
  }

  allTranscripts(): { attachmentGuid: string; text: string }[] {
    return this.db.query<{ attachmentGuid: string; text: string }, []>(
      "SELECT attachment_guid AS attachmentGuid, text FROM attachment_transcript",
    ).all();
  }

  /** Persists a sent outbox clientKey so late BlueBubbles echoes still correlate after a Mini restart. */
  rememberOutboxSend(clientKey: string, now = Date.now()): void {
    this.db.transaction(() => {
      this.db.query(
        `INSERT INTO comma_outbox_sends (client_key, created_at) VALUES (?, ?)
         ON CONFLICT(client_key) DO UPDATE SET created_at = excluded.created_at`,
      ).run(clientKey, now);
      this.db.query(
        `DELETE FROM comma_outbox_sends
         WHERE client_key NOT IN (SELECT client_key FROM comma_outbox_sends ORDER BY created_at DESC LIMIT 1000)`,
      ).run();
    })();
  }

  hasOutboxSend(clientKey: string): boolean {
    return this.db.query<{ ok: number }, [string]>(
      "SELECT 1 AS ok FROM comma_outbox_sends WHERE client_key = ?",
    ).get(clientKey) !== null;
  }

  // --------------------------------------------------- attachment transcripts

  getAttachmentTranscript(attachmentGuid: string): string | null {
    const row = this.db
      .query("SELECT text FROM attachment_transcript WHERE attachment_guid = ?")
      .get(attachmentGuid) as { text: string } | undefined;
    return row?.text ?? null;
  }

  setAttachmentTranscript(attachmentGuid: string, text: string): void {
    this.db
      .query(
        `INSERT INTO attachment_transcript (attachment_guid, text)
         VALUES (?, ?)
         ON CONFLICT(attachment_guid) DO UPDATE SET text = excluded.text`,
      )
      .run(attachmentGuid, text);
  }
}
