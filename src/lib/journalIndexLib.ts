import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getLoadablePath } from 'sqlite-vec';
import { isSkippedWatchPath } from './fileSettleLib.ts';
import { mayDoDuplicateScore, mayDoSummary, validMayDos, type MayDoFilter } from './mayDoLib.ts';
import { dayOf, knownRecordingDay } from './journalQueryLib.ts';
import type { JournalReviewRange } from '../shared/journalReview.ts';
import type { MayDoHandoffChange } from '../shared/mayDoHandoffHistory.ts';
import { readableParagraphs } from '../shared/readableParagraphs.ts';
import type { PassageSource, SearchEvidence } from '../shared/passageReference.ts';
import type { MayDoStatus, TranscriptionDocument } from '../types/transcription.ts';
import { audioRevisionFor, MAX_PASSAGE_QUOTE, passageQuoteRange, passagesForSource, readableSearchContent, referenceForPassage, resolvePassageReference } from './passageEvidenceLib.ts';
import { validSavedMoments } from '../shared/savedMomentState.ts';
import { PASSAGE_CHUNK_VERSION, passageSourceFingerprint, semanticChunksFor, type PassageLocator } from './journalPassageLib.ts';
import { resolveAllowedPath } from './pathAllowLib.ts';
import { myWordKey, type MyWordEntry } from '../shared/myWords.ts';
import { glossaryQueryParts, spelledTokens } from './myWordsSearchLib.ts';

export { PASSAGE_CHUNK_VERSION } from './journalPassageLib.ts';

const SCHEMA_VERSION = '9';
const PREVIEW_LIMIT = 200;
const PASSAGE_ELIGIBLE = "n.folder <> 'trash' AND COALESCE(n.audio_error, '') = ''";
const REVIEW_DATE_SCOPE = `${PASSAGE_ELIGIBLE} AND n.recording_day BETWEEN ? AND ?`;
const SEMANTIC_CANDIDATES = 500;
const INDEXED_MAY_DO = `FROM notes n, json_each(n.may_dos) a
  WHERE n.folder <> 'trash' AND n.may_dos <> '[]'
    AND (n.entry_id = '' OR NOT EXISTS (SELECT 1 FROM notes dup WHERE dup.entry_id = n.entry_id AND dup.json_file <> n.json_file))
    AND json_extract(a.value, '$.status') IN ('suggested', 'selected', 'done', 'dismissed')
    AND length(json_extract(a.value, '$.id')) BETWEEN 1 AND 200`;

export type SearchMode = 'lex' | 'semantic' | 'hybrid';
export type SearchSort = 'recent' | 'oldest' | 'relevance';
export type IndexFolder = 'active' | 'unfiled' | 'holding';
export type MayDoWorkPageOptions = Pick<EntryPageOptions, 'tags' | 'since' | 'until' | 'year' | 'month' | 'limit' | 'cursor' | 'folder'> & {
  status?: MayDoStatus;
};
type IndexedMayDo = { file: string; entryId: string; id: string };

export type CalendarYear = {
  year: string; count: number;
  months: { month: string; count: number; days: { day: string; count: number }[] }[];
};

export type IndexSearchHit = {
  entryId?: string;
  jsonFile: string;
  basename: string;
  displayTitle?: string;
  day: string;
  tags: string[];
  preview: string;
  snippet?: string;
  cue?: number | null;
  evidence?: SearchEvidence;
  score: number;
  hasCleaned: boolean;
  audioError: string | null;
  starred: boolean;
  mayDoTotalCount: number;
  mayDoStatusCounts: Record<string, number>;
  mayDoCount: number;
  mayDoActiveCount: number;
  mayDoStatuses: string[];
};

export type EntryPageOptions = {
  query?: string; tags?: string[]; since?: string; until?: string; year?: string; month?: string;
  mode?: SearchMode; sort?: SearchSort; limit?: number; cursor?: string;
  unreadable?: boolean; starred?: boolean; folder?: IndexFolder; attention?: boolean;
  mayDos?: MayDoFilter; queryEmbedding?: number[] | null; synonyms?: string[];
  myWords?: MyWordEntry[];
  /** Internal restriction to recordings already captured in an answer scope. */
  entryFiles?: string[];
  /** null disables legacy note vectors when the requested passage space is unavailable. */
  passageEmbeddingSpace?: PassageEmbeddingSpace | null;
};
export type PassageEmbeddingSpace = { key: string; model: string; dimension: number };
export type PassageEmbeddingRequest = { key: number; revision: string; text: string };
export type EntryPage = {
  items: IndexSearchHit[]; total: number; countKind: 'exact' | 'ranked';
  hasMore: boolean; nextCursor: string | null; candidateLimit?: number;
  mode: SearchMode; expiresAt?: number;
};
export class EntryCursorError extends Error {
  code: 'invalid_cursor' | 'cursor_expired';
  constructor(code: 'invalid_cursor' | 'cursor_expired') {
    super(code === 'cursor_expired' ? 'Results changed or expired. Refresh results to continue.' : 'This cursor does not match the current search.');
    this.code = code;
  }
}

export type IndexSummary = {
  entryId?: string;
  jsonFile: string;
  basename: string;
  displayTitle?: string;
  day: string;
  year: string;
  month: string;
  folder: string;
  tags: string[];
  preview: string;
  hasCleaned: boolean;
  audioError: string | null;
  starred: boolean;
  mayDoTotalCount: number;
  mayDoStatusCounts: Record<string, number>;
  mayDoCount: number;
  mayDoActiveCount: number;
  mayDoStatuses: string[];
};

export type IndexStats = {
  path: string;
  notes: number;
  unreadable: number;
  starred: number;
  mayDos: number;
  embedded: number;
  embedModel: string | null;
  embedDim: number | null;
  lastRebuild: string | null;
};

export type IndexListOptions = {
  year?: string;
  month?: string;
  unreadable?: boolean;
  starred?: boolean;
  all?: boolean;
  folder?: IndexFolder;
  attention?: boolean;
  mayDos?: MayDoFilter;
};

type NoteRow = {
  display_title: string;
  entry_id?: string;
  json_file: string;
  basename: string;
  day: string;
  recording_day: string | null;
  follow_up_source: string | null;
  year: string;
  month: string;
  folder: string;
  tags: string;
  preview: string;
  has_cleaned: number;
  audio_error: string | null;
  starred: number;
  may_dos: string;
  saved_moments: string;
  cleanup_error: string | null;
  mtime_ms: number;
  text_hash: string;
  body: string;
  raw: string;
};

type RankedSnapshot = {
  key: string;
  hits: IndexSearchHit[];
  expiresAt: number;
  mode: SearchMode;
  lexicalQuery: LexicalQueryPlan;
  lexicalFiles: Set<string>;
  semanticPassages?: Map<string, IndexedPassage>;
};
type IndexedPassage = PassageLocator & { audioRevision: string | null };

function sameEmbeddingSpace(a: PassageEmbeddingSpace | null, b: PassageEmbeddingSpace): boolean {
  return a?.key === b.key && a.model === b.model && a.dimension === b.dimension;
}

function usableVector(values: number[], dimension: number): boolean {
  return Array.isArray(values) && values.length === dimension
    && values.every(value => Number.isFinite(value));
}

function unitPassageVector(values: number[], dimension: number): Buffer | null {
  if (!usableVector(values, dimension)) return null;
  const length = Math.hypot(...values);
  if (length <= 0 || !Number.isFinite(length)) return null;
  const vector = Buffer.allocUnsafe(dimension * 4);
  for (const [i, value] of values.entries()) vector.writeFloatLE(value / length, i * 4);
  return vector;
}

function rowId(value: number | bigint | string): number {
  return Number(value);
}

/** sqlite-vec rejects REAL-bound rowids; node:sqlite sends JS numbers as REAL. */
function vecRowId(value: number | bigint | string): bigint {
  return BigInt(rowId(value));
}

export class JournalIndex {
  readonly dbPath: string;
  private db: DatabaseSync;

  private cursorSecret = randomBytes(32);
  private snapshots = new Map<string, RankedSnapshot>();
  private now: () => number;

  constructor(dbPath: string, options: { now?: () => number } = {}) {
    this.now = options.now || Date.now;
    this.dbPath = path.resolve(dbPath);
    fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath, { allowExtension: true });
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA busy_timeout = 8000');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.enableLoadExtension(true);
    this.db.loadExtension(getLoadablePath());
    this.db.function('maydo_duplicate_score', { deterministic: true }, (left, verb, title, rightVerb) =>
      mayDoDuplicateScore(String(left ?? ''), String(verb ?? ''), String(title ?? ''), String(rightVerb ?? '')));
    this.migrate();
  }

  close() {
    this.db.close();
  }

  private migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notes (
        json_file TEXT PRIMARY KEY,
        basename TEXT NOT NULL,
        day TEXT NOT NULL,
        year TEXT NOT NULL,
        month TEXT NOT NULL,
        folder TEXT NOT NULL,
        tags TEXT NOT NULL,
        preview TEXT NOT NULL,
        has_cleaned INTEGER NOT NULL,
        audio_error TEXT,
        mtime_ms INTEGER NOT NULL,
        text_hash TEXT NOT NULL,
        body TEXT NOT NULL,
        raw TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS notes_day ON notes(day);
      CREATE INDEX IF NOT EXISTS notes_year ON notes(year, month);
      CREATE INDEX IF NOT EXISTS notes_folder ON notes(folder);
    `);
    const noteCols = (
      this.db.prepare('PRAGMA table_info(notes)').all() as { name: string }[]
    ).map((row) => row.name);
    if (!noteCols.includes('starred')) {
      this.db.exec('ALTER TABLE notes ADD COLUMN starred INTEGER NOT NULL DEFAULT 0');
    }
    if (!noteCols.includes('display_title')) {
      this.db.exec("ALTER TABLE notes ADD COLUMN display_title TEXT NOT NULL DEFAULT ''");
      const update = this.db.prepare('UPDATE notes SET display_title = ? WHERE json_file = ?');
      for (const row of this.db.prepare('SELECT json_file FROM notes').all() as { json_file: string }[]) {
        try { update.run(String(JSON.parse(fs.readFileSync(row.json_file, 'utf8')).displayTitle || ''), row.json_file); } catch { /* Reconciled during refresh. */ }
      }
    }
    if (!noteCols.includes('entry_id')) {
      this.db.exec("ALTER TABLE notes ADD COLUMN entry_id TEXT NOT NULL DEFAULT ''");
      const update = this.db.prepare('UPDATE notes SET entry_id = ? WHERE json_file = ?');
      for (const row of this.db.prepare('SELECT json_file FROM notes').all() as {json_file:string}[]) {
        try { update.run(String(JSON.parse(fs.readFileSync(row.json_file,'utf8')).entryId || ''),row.json_file); } catch {}
      }
    }
    this.db.exec('CREATE INDEX IF NOT EXISTS notes_entry_id ON notes(entry_id)');
    this.db.exec('CREATE INDEX IF NOT EXISTS notes_starred ON notes(starred)');
    if (!noteCols.includes('may_dos')) this.db.exec("ALTER TABLE notes ADD COLUMN may_dos TEXT NOT NULL DEFAULT '[]'");
    this.db.exec("CREATE INDEX IF NOT EXISTS notes_with_maydos ON notes(day, json_file) WHERE may_dos <> '[]'");
    if (!noteCols.includes('saved_moments')) this.db.exec("ALTER TABLE notes ADD COLUMN saved_moments TEXT NOT NULL DEFAULT '[]'");
    this.db.exec("CREATE INDEX IF NOT EXISTS notes_with_moments ON notes(entry_id) WHERE saved_moments <> '[]'");
    if (!noteCols.includes('recording_day') || !noteCols.includes('follow_up_source')) this.migrateRecordingContext(noteCols);
    this.db.exec('CREATE INDEX IF NOT EXISTS notes_recording_day ON notes(recording_day, json_file) WHERE recording_day IS NOT NULL');
    this.db.exec('CREATE INDEX IF NOT EXISTS notes_follow_up_source ON notes(follow_up_source) WHERE follow_up_source IS NOT NULL');
    if (!noteCols.includes('cleanup_error')) {
      this.db.exec('ALTER TABLE notes ADD COLUMN cleanup_error TEXT');
      const update = this.db.prepare('UPDATE notes SET cleanup_error = ? WHERE json_file = ?');
      for (const row of this.db.prepare('SELECT json_file FROM notes').all() as { json_file: string }[]) {
        try {
          const json = JSON.parse(fs.readFileSync(row.json_file, 'utf8'));
          if (json.cleanupError) update.run(String(json.cleanupError), row.json_file);
        } catch { /* Missing/unreadable sidecars are reconciled by the existing index refresh. */ }
      }
    }
    const ftsCols = (this.db.prepare('PRAGMA table_info(notes_fts)').all() as { name: string }[]).map(row => row.name);
    const rebuildFts = ftsCols.length > 0 && !ftsCols.includes('display_title');
    if (rebuildFts) this.db.exec('DROP TRIGGER IF EXISTS notes_ai; DROP TRIGGER IF EXISTS notes_ad; DROP TRIGGER IF EXISTS notes_au; DROP TABLE notes_fts');
    this.db.exec(`
      INSERT OR IGNORE INTO meta(key, value) VALUES ('notes_revision', '0');
      CREATE TRIGGER IF NOT EXISTS notes_revision_ai AFTER INSERT ON notes BEGIN
        UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'notes_revision';
      END;
      CREATE TRIGGER IF NOT EXISTS notes_revision_au AFTER UPDATE ON notes BEGIN
        UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'notes_revision';
      END;
      CREATE TRIGGER IF NOT EXISTS notes_revision_ad AFTER DELETE ON notes BEGIN
        UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'notes_revision';
      END;
      CREATE TABLE IF NOT EXISTS passage_sources (
        note_file TEXT PRIMARY KEY REFERENCES notes(json_file) ON DELETE CASCADE,
        fingerprint TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS passage_windows (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        note_file TEXT NOT NULL REFERENCES passage_sources(note_file) ON UPDATE CASCADE ON DELETE CASCADE,
        locator TEXT NOT NULL,
        body TEXT NOT NULL,
        embedding BLOB,
        embedded INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS passage_windows_note ON passage_windows(note_file);
      CREATE INDEX IF NOT EXISTS passage_windows_pending ON passage_windows(id) WHERE embedded = 0;
      CREATE INDEX IF NOT EXISTS passage_windows_ready ON passage_windows(note_file, id) WHERE embedded = 1;
    `);
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
        basename, tags, body, raw, display_title,
        content='notes',
        content_rowid='rowid',
        tokenize='unicode61'
      );
    `);
    this.db.exec(`
      CREATE TRIGGER IF NOT EXISTS notes_ai AFTER INSERT ON notes BEGIN
        INSERT INTO notes_fts(rowid, basename, tags, body, raw, display_title)
        VALUES (new.rowid, new.basename, new.tags, new.body, new.raw, new.display_title);
      END;
      CREATE TRIGGER IF NOT EXISTS notes_ad AFTER DELETE ON notes BEGIN
        INSERT INTO notes_fts(notes_fts, rowid, basename, tags, body, raw, display_title)
        VALUES ('delete', old.rowid, old.basename, old.tags, old.body, old.raw, old.display_title);
      END;
      CREATE TRIGGER IF NOT EXISTS notes_au AFTER UPDATE ON notes BEGIN
        INSERT INTO notes_fts(notes_fts, rowid, basename, tags, body, raw, display_title)
        VALUES ('delete', old.rowid, old.basename, old.tags, old.body, old.raw, old.display_title);
        INSERT INTO notes_fts(rowid, basename, tags, body, raw, display_title)
        VALUES (new.rowid, new.basename, new.tags, new.body, new.raw, new.display_title);
      END;
    `);
    if (rebuildFts) this.db.exec("INSERT INTO notes_fts(notes_fts) VALUES('rebuild')");
    const version = this.meta('schema_version');
    if (version !== SCHEMA_VERSION) this.setMeta('schema_version', SCHEMA_VERSION);
  }

  private migrateRecordingContext(columns: string[]) {
    const newFields = ['recording_day', 'follow_up_source'].filter(field => !columns.includes(field));
    this.db.exec('SAVEPOINT migrate_recording_context');
    try {
      for (const field of newFields) this.db.exec(`ALTER TABLE notes ADD COLUMN ${field} TEXT`);
      const update = this.db.prepare(`UPDATE notes SET ${newFields.map(field => `${field} = ?`).join(', ')} WHERE json_file = ?`);
      const rows = this.db.prepare('SELECT json_file, basename FROM notes').all() as { json_file: string; basename: string }[];
      for (const row of rows) {
        const allowed = resolveAllowedPath(row.json_file);
        if (!allowed.ok || isSkippedWatchPath(allowed.path)) continue;
        let json: TranscriptionDocument;
        try {
          json = JSON.parse(fs.readFileSync(allowed.path, 'utf8'));
        } catch {
          // Missing or unreadable recordings are reconciled by the next successful upsert.
          continue;
        }
        if (!json || typeof json !== 'object') continue;
        const values = newFields.map(field => field === 'recording_day' ? knownRecordingDay(row.basename, json) : followUpSourceId(json.followUp));
        if (values.some(Boolean)) update.run(...values, row.json_file);
      }
      this.db.exec('RELEASE migrate_recording_context');
    } catch (error) {
      this.db.exec('ROLLBACK TO migrate_recording_context; RELEASE migrate_recording_context');
      throw error;
    }
  }

  meta(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string) {
    this.db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
      key,
      value,
    );
  }

  stats(): IndexStats {
    const notes = Number((this.db.prepare('SELECT COUNT(*) AS n FROM notes').get() as { n: number }).n);
    const unreadable = Number(
      (this.db.prepare("SELECT COUNT(*) AS n FROM notes WHERE audio_error IS NOT NULL AND audio_error != ''").get() as { n: number })
        .n,
    );
    const starred = Number(
      (this.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE starred = 1').get() as { n: number }).n,
    );
    let embedded = 0;
    if (this.hasVec()) {
      embedded = Number((this.db.prepare('SELECT COUNT(*) AS n FROM notes_vec').get() as { n: number }).n);
    }
    const dimRaw = this.meta('embed_dim');
    return {
      path: this.dbPath,
      notes,
      unreadable,
      starred,
      mayDos: Number((this.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE json_array_length(may_dos) > 0').get() as { n: number }).n),
      embedded,
      embedModel: this.meta('embed_model'),
      embedDim: dimRaw ? Number(dimRaw) : null,
      lastRebuild: this.meta('last_rebuild'),
    };
  }

  hasVec(): boolean {
    const row = this.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'notes_vec'")
      .get() as { name: string } | undefined;
    return Boolean(row);
  }

  ensureVec(dim: number, model: string) {
    const current = this.meta('embed_dim');
    const currentModel = this.meta('embed_model');
    if (this.hasVec() && current === String(dim) && currentModel === model) return;
    this.db.exec('DROP TABLE IF EXISTS notes_vec');
    this.db.exec(`CREATE VIRTUAL TABLE notes_vec USING vec0(embedding float[${dim}])`);
    this.setMeta('embed_dim', String(dim));
    this.setMeta('embed_model', model);
  }

  passageSpace(): PassageEmbeddingSpace | null {
    if (this.meta('passage_chunk_version') !== PASSAGE_CHUNK_VERSION) return null;
    const key = this.meta('passage_embed_key');
    const model = this.meta('passage_embed_model');
    const dimension = Number(this.meta('passage_embed_dim'));
    return key && model && Number.isSafeInteger(dimension) && dimension > 0
      ? { key, model, dimension } : null;
  }

  hasPassageVectors(space?: PassageEmbeddingSpace): boolean {
    const active = this.passageSpace();
    return Boolean(active && (!space || sameEmbeddingSpace(active, space))
      && this.db.prepare('SELECT 1 FROM passage_windows WHERE embedded = 1 LIMIT 1').get());
  }

  /** Keep planned text windows across model changes within the same chunk plan. */
  setPassageEmbeddingSpace(space: PassageEmbeddingSpace) {
    if (!space.key || !space.model || !Number.isSafeInteger(space.dimension) || space.dimension < 1 || space.dimension > 8192) {
      throw new Error('Invalid passage embedding space.');
    }
    if (sameEmbeddingSpace(this.passageSpace(), space)) return;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (this.meta('passage_chunk_version') !== PASSAGE_CHUNK_VERSION) {
        this.db.exec('DELETE FROM passage_sources');
        this.setMeta('passage_chunk_version', PASSAGE_CHUNK_VERSION);
      } else {
        this.db.exec('UPDATE passage_windows SET embedding = NULL, embedded = 0 WHERE embedded = 1');
      }
      this.setMeta('passage_embed_key', space.key);
      this.setMeta('passage_embed_model', space.model);
      this.setMeta('passage_embed_dim', String(space.dimension));
      this.db.exec('COMMIT');
      this.snapshots.clear();
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  passageEmbeddingState() {
    const space = this.passageSpace();
    const notes = this.db.prepare(`
      SELECT COUNT(*) AS eligible, COUNT(s.note_file) AS planned FROM notes n
      LEFT JOIN passage_sources s ON s.note_file = n.json_file WHERE ${PASSAGE_ELIGIBLE}
    `).get() as { eligible: number; planned: number };
    // These two indexes cover progress counts without loading embedding blobs.
    const readySelect = space ? `(SELECT COUNT(*) FROM passage_windows p INDEXED BY passage_windows_ready
      WHERE p.note_file = s.note_file AND p.embedded = 1)` : '0';
    const rows = this.db.prepare(`
      WITH counts AS MATERIALIZED (
        SELECT (SELECT COUNT(*) FROM passage_windows p INDEXED BY passage_windows_note
            WHERE p.note_file = s.note_file) AS total, ${readySelect} AS ready
        FROM passage_sources s JOIN notes n ON n.json_file = s.note_file
        WHERE ${PASSAGE_ELIGIBLE}
      )
      SELECT COALESCE(SUM(total), 0) AS total, COALESCE(SUM(ready), 0) AS ready,
        COUNT(CASE WHEN total > 0 AND ready = total THEN 1 END) AS ready_notes,
        COUNT(CASE WHEN total = 0 THEN 1 END) AS unavailable_notes
      FROM counts
    `).get() as { total: number; ready: number; ready_notes: number; unavailable_notes: number };
    return {
      space, total: rows.total, ready: rows.ready,
      eligibleNotes: notes.eligible, unplannedNotes: notes.eligible - notes.planned,
      readyNotes: rows.ready_notes, unavailableNotes: rows.unavailable_notes,
    };
  }

  private planPassageWindows(limit: number) {
    const notes = this.db.prepare(`
      SELECT n.json_file FROM notes n
      LEFT JOIN passage_sources s ON s.note_file = n.json_file
      WHERE ${PASSAGE_ELIGIBLE} AND s.note_file IS NULL
      ORDER BY n.day DESC, n.json_file DESC LIMIT ?
    `).all(limit) as { json_file: string }[];
    const source = this.db.prepare('INSERT OR IGNORE INTO passage_sources(note_file, fingerprint) VALUES (?, ?)');
    const window = this.db.prepare('INSERT INTO passage_windows(note_file, locator, body) VALUES (?, ?, ?)');
    for (const note of notes) {
      let fingerprint = '';
      let audioRevision: string | null = null;
      let chunks: ReturnType<typeof semanticChunksFor> = [];
      const allowed = resolveAllowedPath(note.json_file);
      if (allowed.ok) {
        try {
          const json = JSON.parse(fs.readFileSync(allowed.path, 'utf8')) as TranscriptionDocument;
          fingerprint = passageSourceFingerprint(json);
          chunks = semanticChunksFor(json);
          if (chunks.length) audioRevision = audioRevisionFor(allowed.path, json);
        } catch {
          // Record an unavailable source so one unreadable file cannot stall the queue.
          // A later sidecar upsert invalidates the empty fingerprint and retries it.
        }
      }
      this.db.exec('SAVEPOINT plan_passage_windows');
      try {
        if (source.run(note.json_file, fingerprint).changes) {
          for (const chunk of chunks) window.run(note.json_file, JSON.stringify({ ...chunk.locator, audioRevision }), chunk.text);
        }
        this.db.exec('RELEASE plan_passage_windows');
      } catch (error) {
        this.db.exec('ROLLBACK TO plan_passage_windows; RELEASE plan_passage_windows');
        throw error;
      }
    }
  }

  nextPassageEmbeddings(count: number): PassageEmbeddingRequest[] {
    if (!this.passageSpace()) return [];
    const limit = Math.min(64, Math.max(1, Math.floor(count) || 1));
    const next = () => {
      const rows = this.db.prepare(`
        SELECT p.id, s.fingerprint, p.body FROM passage_windows p
        JOIN passage_sources s ON s.note_file = p.note_file
        JOIN notes n ON n.json_file = p.note_file
        WHERE p.embedded = 0 AND ${PASSAGE_ELIGIBLE}
        ORDER BY p.id LIMIT ?
      `).all(limit) as { id: number; fingerprint: string; body: string }[];
      return rows.map(({ id, fingerprint, body }) => ({ key: id, revision: fingerprint, text: body }));
    };
    const pending = next();
    if (pending.length === limit) return pending;
    this.planPassageWindows(Math.min(8, limit - pending.length));
    return next();
  }

  putPassageEmbedding(job: PassageEmbeddingRequest, values: number[], space: PassageEmbeddingSpace): boolean {
    return this.putPassageEmbeddings([job], [values], space) === 1;
  }

  putPassageEmbeddings(jobs: PassageEmbeddingRequest[], vectors: number[][], space: PassageEmbeddingSpace): number {
    if (jobs.length !== vectors.length) throw new Error('The embedding model returned the wrong number of passage vectors.');
    if (!jobs.length) return 0;
    this.db.exec('SAVEPOINT put_passage_embeddings');
    try {
      let ready = 0;
      if (sameEmbeddingSpace(this.passageSpace(), space)) {
        const current = this.db.prepare(`
          SELECT s.fingerprint, p.embedded FROM passage_windows p
          JOIN passage_sources s ON s.note_file = p.note_file
          JOIN notes n ON n.json_file = p.note_file
          WHERE p.id = ? AND ${PASSAGE_ELIGIBLE}
        `);
        const store = this.db.prepare('UPDATE passage_windows SET embedding = ?, embedded = 1 WHERE id = ?');
        for (const [i, job] of jobs.entries()) {
          const entry = current.get(job.key) as { fingerprint: string; embedded: number } | undefined;
          if (!entry || entry.fingerprint !== job.revision) continue;
          if (!entry.embedded) {
            const vector = unitPassageVector(vectors[i], space.dimension);
            if (!vector) throw new Error('The embedding model returned an invalid passage vector.');
            store.run(vector, job.key);
          }
          ready++;
        }
      }
      this.db.exec('RELEASE put_passage_embeddings');
      return ready;
    } catch (error) {
      this.db.exec('ROLLBACK TO put_passage_embeddings; RELEASE put_passage_embeddings');
      throw error;
    }
  }

  private discardPassageSource(file: string) {
    this.db.prepare('DELETE FROM passage_sources WHERE note_file = ?').run(file);
  }

  upsertSidecar(jsonFile: string): { rowid: number; changed: boolean; skipEmbed: boolean; passagesChanged: boolean } | null {
    const parsed = readSidecarRow(jsonFile);
    if (!parsed) return null;
    const existing = this.db.prepare(`
      SELECT n.rowid, n.text_hash, n.mtime_ms, n.display_title, n.entry_id, n.saved_moments, n.recording_day, n.follow_up_source, s.fingerprint
      FROM notes n LEFT JOIN passage_sources s ON s.note_file = n.json_file WHERE n.json_file = ?
    `).get(
      parsed.json_file,
    ) as Pick<NoteRow, 'text_hash' | 'mtime_ms' | 'display_title' | 'entry_id' | 'saved_moments' | 'recording_day' | 'follow_up_source'> & { rowid: number; fingerprint: string | null } | undefined;
    const passageRevisionChanged = existing?.fingerprint != null && existing.fingerprint !== parsed.passage_hash;
    if (passageRevisionChanged) this.discardPassageSource(parsed.json_file);
    if (existing && existing.text_hash === parsed.text_hash && existing.mtime_ms === parsed.mtime_ms && existing.display_title === parsed.display_title && existing.entry_id === (parsed.entry_id || '') && existing.saved_moments === parsed.saved_moments && existing.recording_day === parsed.recording_day && existing.follow_up_source === parsed.follow_up_source) {
      return { rowid: rowId(existing.rowid), changed: false, skipEmbed: Boolean(parsed.audio_error), passagesChanged: passageRevisionChanged };
    }
    if (existing) {
      this.db
        .prepare(
          `UPDATE notes SET entry_id=?, display_title=?, basename=?, day=?, recording_day=?, follow_up_source=?, year=?, month=?, folder=?, tags=?, preview=?,
           has_cleaned=?, audio_error=?, starred=?, may_dos=?, saved_moments=?, cleanup_error=?, mtime_ms=?, text_hash=?, body=?, raw=? WHERE json_file=?`,
        )
        .run(
          parsed.entry_id || '',
          parsed.display_title,
          parsed.basename,
          parsed.day,
          parsed.recording_day,
          parsed.follow_up_source,
          parsed.year,
          parsed.month,
          parsed.folder,
          parsed.tags,
          parsed.preview,
          parsed.has_cleaned,
          parsed.audio_error,
          parsed.starred,
          parsed.may_dos,
          parsed.saved_moments,
          parsed.cleanup_error,
          parsed.mtime_ms,
          parsed.text_hash,
          parsed.body,
          parsed.raw,
          parsed.json_file,
        );
      if (this.hasVec() && existing.text_hash !== parsed.text_hash) {
        try {
          this.db.prepare('DELETE FROM notes_vec WHERE rowid = ?').run(vecRowId(existing.rowid));
        } catch {
          // vec table may be empty
        }
      }
      return { rowid: rowId(existing.rowid), changed: true, skipEmbed: Boolean(parsed.audio_error) || !parsed.body || existing.text_hash === parsed.text_hash, passagesChanged: passageRevisionChanged };
    }
    this.db
      .prepare(
        `INSERT INTO notes (entry_id, display_title, json_file, basename, day, recording_day, follow_up_source, year, month, folder, tags, preview, has_cleaned,
         audio_error, starred, may_dos, saved_moments, cleanup_error, mtime_ms, text_hash, body, raw)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        parsed.entry_id || '',
        parsed.display_title,
        parsed.json_file,
        parsed.basename,
        parsed.day,
        parsed.recording_day,
        parsed.follow_up_source,
        parsed.year,
        parsed.month,
        parsed.folder,
        parsed.tags,
        parsed.preview,
        parsed.has_cleaned,
        parsed.audio_error,
        parsed.starred,
        parsed.may_dos,
        parsed.saved_moments,
        parsed.cleanup_error,
        parsed.mtime_ms,
        parsed.text_hash,
        parsed.body,
        parsed.raw,
      );
    const row = this.db.prepare('SELECT rowid FROM notes WHERE json_file = ?').get(parsed.json_file) as {
      rowid: number;
    };
    return { rowid: rowId(row.rowid), changed: true, skipEmbed: Boolean(parsed.audio_error) || !parsed.body, passagesChanged: !parsed.audio_error };
  }

  removeSidecar(jsonFile: string) {
    const key = path.resolve(jsonFile);
    const existing = this.db.prepare('SELECT rowid FROM notes WHERE json_file = ?').get(key) as
      | { rowid: number }
      | undefined;
    if (!existing) return;
    this.discardPassageSource(key);
    if (this.hasVec()) {
      try {
        this.db.prepare('DELETE FROM notes_vec WHERE rowid = ?').run(vecRowId(existing.rowid));
      } catch {
        // ignore
      }
    }
    this.db.prepare('DELETE FROM notes WHERE json_file = ?').run(key);
  }
  relocateSidecar(oldFile: string, newFile: string) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (!this.upsertSidecar(newFile)) throw new Error('Moved entry could not be indexed.');
      const source = path.resolve(oldFile);
      const destination = path.resolve(newFile);
      if (source !== destination) {
        const indexed = this.db.prepare('SELECT fingerprint FROM passage_sources WHERE note_file = ?').get(source) as
          { fingerprint: string } | undefined;
        // Reuse vectors on a verified bundle move when the transcript is unchanged.
        if (indexed?.fingerprint && indexed.fingerprint === readSidecarRow(destination)?.passage_hash) {
          this.db.prepare(`
            UPDATE passage_sources SET note_file = ? WHERE note_file = ?
            AND NOT EXISTS (SELECT 1 FROM passage_sources WHERE note_file = ?)
          `).run(destination, source, destination);
        }
        this.removeSidecar(source);
      }
      this.db.exec('COMMIT');
    } catch(error) { this.db.exec('ROLLBACK'); throw error; }
  }

  putEmbedding(rowid: number, values: number[]) {
    const json = JSON.stringify(values);
    const id = vecRowId(rowid);
    this.db.prepare('DELETE FROM notes_vec WHERE rowid = ?').run(id);
    this.db.prepare('INSERT INTO notes_vec(rowid, embedding) VALUES (?, ?)').run(id, json);
  }

  rowsNeedingEmbed(): { rowid: number; body: string; json_file: string }[] {
    if (!this.hasVec()) {
      return (
        this.db
          .prepare(
            `SELECT rowid, body, json_file FROM notes
           WHERE (audio_error IS NULL OR audio_error = '') AND length(body) > 0`,
          )
          .all() as { rowid: number | bigint; body: string; json_file: string }[]
      ).map((row) => ({ ...row, rowid: rowId(row.rowid) }));
    }
    return (
      this.db
      .prepare(
        `SELECT n.rowid, n.body, n.json_file FROM notes n
         LEFT JOIN notes_vec v ON v.rowid = n.rowid
         WHERE v.rowid IS NULL AND (n.audio_error IS NULL OR n.audio_error = '') AND length(n.body) > 0`,
      )
        .all() as { rowid: number | bigint; body: string; json_file: string }[]
    ).map((row) => ({ ...row, rowid: rowId(row.rowid) }));
  }

  rebuildFromRoots(roots: string[]): { upserted: number; removed: number } {
    const seen = new Set<string>();
    let upserted = 0;
    const walk = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.resolve(path.join(dir, entry.name));
        if (entry.isDirectory()) {
          if (isSkippedWatchPath(full)) continue;
          walk(full);
          continue;
        }
        if (!entry.name.toLowerCase().endsWith('.json')) continue;
        if (isSkippedWatchPath(full) || full.includes('_original') || full.includes('_clean')) continue;
        const result = this.upsertSidecar(full);
        if (result) {
          seen.add(path.resolve(full));
          if (result.changed) upserted += 1;
        }
      }
    };
    for (const root of roots) walk(path.resolve(root));
    const existing = this.db.prepare('SELECT json_file FROM notes').all() as { json_file: string }[];
    let removed = 0;
    for (const row of existing) {
      if (seen.has(row.json_file)) continue;
      this.removeSidecar(row.json_file);
      removed += 1;
    }
    this.setMeta('last_rebuild', new Date().toISOString());
    return { upserted, removed };
  }

  years(): CalendarYear[] {
    // Aggregate the entire index, never a loaded result page or full sidecar bodies.
    // Keep the existing year scope and indexed-date semantics for older recordings.
    const rows = this.db.prepare(`SELECT year, month, day, COUNT(*) AS count FROM notes
      WHERE folder = 'journal' AND year != '' GROUP BY year, month, day
      ORDER BY year DESC, month, day`).all() as { year: string; month: string; day: string; count: number | bigint }[];
    const years = new Map<string, CalendarYear>();
    for (const row of rows) {
      if (!years.has(row.year)) years.set(row.year, { year: row.year, count: 0, months: [] });
      const year = years.get(row.year)!;
      let month = year.months.find(item => item.month === row.month);
      if (!month) { month = { month: row.month, count: 0, days: [] }; year.months.push(month); }
      const count = Number(row.count);
      year.count += count; month.count += count;
      month.days.push({ day: row.day, count });
    }
    return [...years.values()];
  }

  findJsonFile(file: string): string | null {
    const wanted = String(file || '').trim();
    if (!wanted) return null;
    const resolved = path.resolve(wanted);
    const exact = this.db.prepare('SELECT json_file FROM notes WHERE json_file = ?').get(resolved) as
      | { json_file: string }
      | undefined;
    if (exact) return exact.json_file;
    const rows = this.db.prepare('SELECT json_file FROM notes WHERE basename = ? COLLATE NOCASE').all(path.basename(wanted)) as {
      entry_id?: string;
  json_file: string;
    }[];
    return rows.length === 1 ? rows[0].json_file : null;
  }

  entryFilesById(id: string): string[] {
    return (this.db.prepare('SELECT json_file FROM notes WHERE entry_id = ? LIMIT 2').all(id) as { json_file: string }[])
      .map((row) => row.json_file);
  }

  passageEntry(file: string) {
    return this.db.prepare(`
      SELECT n.entry_id AS entryId, n.display_title AS title, n.basename, n.mtime_ms AS mtime, n.recording_day AS recordingDay
      FROM notes n WHERE n.json_file = ? AND ${PASSAGE_ELIGIBLE}
    `).get(file) as { entryId: string; title: string; basename: string; mtime: number; recordingDay: string | null } | undefined;
  }

  mayDoWorkEntry(file: string) {
    return this.db.prepare(`SELECT entry_id AS entryId, mtime_ms AS mtime FROM notes WHERE json_file = ? AND folder <> 'trash'`)
      .get(file) as { entryId: string; mtime: number } | undefined;
  }

  mayDoHistoryStatuses(entryIds: string[]) {
    return this.db.prepare(`SELECT n.entry_id AS entryId, json_extract(a.value, '$.id') AS id,
        json_extract(a.value, '$.status') AS status
      ${INDEXED_MAY_DO} AND n.entry_id IN (SELECT value FROM json_each(?))
      GROUP BY n.entry_id, json_extract(a.value, '$.id') HAVING COUNT(*) = 1`)
      .all(JSON.stringify(entryIds)) as Array<{ entryId: string; id: string; status: MayDoStatus }>;
  }

  mayDoHistoryPage<T>(rows: T[], filters: { destination?: string; state?: MayDoHandoffChange },
    ledgerRevision: string, limit: number, next?: string) {
    const key = createHash('sha256').update(JSON.stringify({ kind: 'maydo-history', filters })).digest('hex');
    const cursor = next ? this.decodeCursor(next) : null;
    if (cursor && cursor.key !== key) throw new EntryCursorError('invalid_cursor');
    const revision = `${this.meta('notes_revision') || '0'}:${ledgerRevision}`;
    if (cursor && cursor.revision !== revision) throw new EntryCursorError('cursor_expired');
    const offset = cursor?.offset || 0;
    return { rows: rows.slice(offset, offset + limit),
      nextCursor: offset + limit < rows.length ? this.encodeCursor({ key, revision, offset: offset + limit }) : null };
  }

  mayDoWorkPage(options: MayDoWorkPageOptions) {
    const limit = Math.min(50, Math.max(1, Math.floor(options.limit || 24)));
    const range = options.since || options.until ? {} : yearMonthRange(options.year, options.month);
    const filters = {
      tags: [...new Set((options.tags || []).map(tag => tag.trim().toLowerCase()).filter(Boolean))].sort(),
      since: options.since || range.since, until: options.until || range.until, folder: options.folder,
    };
    const { extra, params } = this.filterSql(filters);
    const counts: Record<MayDoStatus, number> = { suggested: 0, selected: 0, done: 0, dismissed: 0 };
    const countRows = this.db.prepare(`SELECT json_extract(a.value, '$.status') AS status, COUNT(*) AS count
      ${INDEXED_MAY_DO} ${extra} GROUP BY status`).all(...params) as Array<{ status: MayDoStatus; count: number }>;
    for (const row of countRows) counts[row.status] = row.count;
    const status = options.status || (counts.selected ? 'selected' : 'suggested');
    const key = createHash('sha256').update(JSON.stringify({ kind: 'maydo-worklist', filters, status })).digest('hex');
    const cursor = options.cursor ? this.decodeCursor(options.cursor) : null;
    if (cursor && cursor.key !== key) throw new EntryCursorError('invalid_cursor');
    const revision = this.meta('notes_revision') || '0';
    if (cursor && cursor.revision !== revision) throw new EntryCursorError('cursor_expired');
    const offset = cursor?.offset || 0;
    const rows = this.db.prepare(`SELECT n.json_file AS file, n.entry_id AS entryId, json_extract(a.value, '$.id') AS id
      ${INDEXED_MAY_DO} ${extra} AND json_extract(a.value, '$.status') = ?
      ORDER BY n.day DESC, n.json_file, a.key LIMIT ? OFFSET ?`).all(...params, status, limit, offset) as IndexedMayDo[];
    const total = counts[status];
    return { rows, status, total, counts,
      nextCursor: offset + rows.length < total ? this.encodeCursor({ key, revision, offset: offset + rows.length }) : null };
  }

  possibleMayDoDuplicates(anchor: { file: string; entryId?: string; title: string; verb: string }, limit: number) {
    return this.db.prepare(`WITH candidate AS MATERIALIZED (
      SELECT n.json_file AS file, n.entry_id AS entryId, n.day, json_extract(a.value, '$.id') AS id,
        maydo_duplicate_score(?, ?, json_extract(a.value, '$.title'), json_extract(a.value, '$.verb')) AS score
      ${INDEXED_MAY_DO} AND n.json_file <> ? AND (n.entry_id = '' OR n.entry_id <> ?)
    ) SELECT file, entryId, id, score FROM candidate WHERE score > 0
      ORDER BY score DESC, day DESC, file, id LIMIT ?`)
      .all(anchor.title, typeof anchor.verb === 'string' ? anchor.verb : '', anchor.file, anchor.entryId || '', limit) as Array<IndexedMayDo & { score: number }>;
  }

  followUpFiles(entryId: string, limit: number): string[] {
    return (this.db.prepare(`
      SELECT n.json_file AS file FROM notes n WHERE n.follow_up_source = ? AND ${PASSAGE_ELIGIBLE}
      ORDER BY n.day DESC, n.json_file LIMIT ?
    `).all(entryId, limit) as { file: string }[]).map(row => row.file);
  }

  relatedPhraseFiles(file: string, phrases: string[], limit: number): string[] {
    if (!phrases.length) return [];
    // Quoted phrases are bound as an FTS parameter and only match Original speech.
    const match = `raw : (${phrases.map(phrase => `"${phrase.replace(/"/g, '""')}"`).join(' OR ')})`;
    return (this.db.prepare(`
      SELECT n.json_file AS file FROM notes_fts JOIN notes n ON n.rowid = notes_fts.rowid
      WHERE notes_fts MATCH ? AND n.json_file <> ? AND ${PASSAGE_ELIGIBLE}
      ORDER BY bm25(notes_fts), n.day DESC, n.json_file LIMIT ?
    `).all(match, file, limit) as { file: string }[]).map(row => row.file);
  }

  reviewRecordingCount({ since, until }: JournalReviewRange): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS count FROM notes n WHERE ${REVIEW_DATE_SCOPE}`)
      .get(since, until) as { count: number };
    return row.count;
  }

  reviewRecordingRows({ since, until }: JournalReviewRange, count: number, limit: number) {
    const size = Math.min(count, limit);
    if (!size) return [];
    const positions = Array.from({ length: size }, (_, i) => Math.round(i * (count - 1) / Math.max(1, size - 1)));
    return this.db.prepare(`
      WITH dated_recordings AS (
        SELECT n.json_file AS file, n.recording_day AS day,
               ROW_NUMBER() OVER (ORDER BY n.recording_day, n.json_file) - 1 AS ordinal
        FROM notes n WHERE ${REVIEW_DATE_SCOPE}
      )
      SELECT file, day FROM dated_recordings WHERE ordinal IN (${positions.map(() => '?').join(',')}) ORDER BY ordinal
    `).all(since, until, ...positions) as { file: string; day: string }[];
  }

  savedMomentRows(limit: number, after?: { createdAt: string; id: string; entryId: string }, range?: JournalReviewRange) {
    const afterFilter = after ? 'WHERE (createdAt, id, entryId) < (?, ?, ?)' : '';
    const params = after ? [after.createdAt, after.id, after.entryId, limit] : [limit];
    return this.db.prepare(`
      WITH indexed_moments AS (
        SELECT json_file AS file, entry_id AS entryId, recording_day AS day,
               json_extract(m.value, '$.id') AS id, json_extract(m.value, '$.createdAt') AS createdAt
        FROM notes n, json_each(n.saved_moments) m
        WHERE n.saved_moments <> '[]' AND n.entry_id <> ''
          ${range ? `AND ${REVIEW_DATE_SCOPE}` : ''}
          AND NOT EXISTS (SELECT 1 FROM notes other WHERE other.entry_id = n.entry_id AND other.json_file <> n.json_file)
      )
      SELECT * FROM indexed_moments ${afterFilter}
      ORDER BY ${range ? 'day DESC, ' : ''}createdAt DESC, id DESC, entryId DESC LIMIT ?
    `).all(...(range ? [range.since, range.until, ...params] : params)) as { file: string; entryId: string; id: string; createdAt: string }[];
  }

  recent(options: { limit?: number; tags?: string[]; since?: string; until?: string } = {}): IndexSearchHit[] {
    const limit = Math.min(50, Math.max(1, options.limit || 20));
    const tags = (options.tags || []).map((tag) => tag.trim()).filter(Boolean);
    return this.filterRows({ tags, since: options.since, until: options.until }, limit).map((row) => toHit(row, 0));
  }

  tags(options: { includeSingletons?: boolean; limit?: number } = {}): { tag: string; count: number }[] {
    const counts = new Map<string, number>();
    const rows = this.db.prepare('SELECT tags FROM notes').all() as { tags: string }[];
    for (const row of rows) {
      for (const tag of parseTags(row.tags)) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    const min = options.includeSingletons ? 1 : 2;
    const limit = Math.min(500, Math.max(1, options.limit || 200));
    return [...counts.entries()]
      .filter(([, count]) => count >= min)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, limit)
      .map(([tag, count]) => ({ tag, count }));
  }

  list(options: IndexListOptions = {}): IndexSummary[] {
    const where: string[] = [];
    const params: Array<string | number> = [];
    if (options.unreadable) {
      where.push("audio_error IS NOT NULL AND audio_error != ''");
    }
    if (options.starred) {
      where.push('starred = 1');
    }
    if (options.year) {
      where.push("(folder IN ('holding', 'unfiled') OR year = ?)");
      params.push(options.year);
    }
    if (options.month && options.year) {
      where.push("(folder IN ('holding', 'unfiled') OR month = ?)");
      params.push(options.month);
    }
    if (!options.all && !options.year && !options.month && !options.unreadable && !options.starred) {
      const newest = this.db
        .prepare("SELECT MAX(year) AS year FROM notes WHERE folder = 'journal' AND year != ''")
        .get() as { year: string | null };
      if (newest?.year) {
        where.push("(folder IN ('holding', 'unfiled') OR year = ?)");
        params.push(newest.year);
      }
    }
    if (options.mayDos || options.folder || options.attention) {
      const filter = this.filterSql({ tags: [], mayDos: options.mayDos, folder: options.folder, attention: options.attention });
      where.push(filter.extra.replace(/^AND /, ''));
      params.push(...filter.params);
    }
    const sql = `SELECT entry_id, json_file, display_title, basename, day, year, month, folder, tags, preview, has_cleaned, audio_error, starred, may_dos
      FROM notes n ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY day DESC, basename DESC`;
    const rows = this.db.prepare(sql).all(...params) as Array<
      Omit<NoteRow, 'mtime_ms' | 'text_hash' | 'body' | 'raw'>
    >;
    return rows.map(toSummary);
  }

  /** Legacy callers keep their capped array response. New clients use searchPage. */
  search(options: EntryPageOptions): IndexSearchHit[] {
    if (!options.query?.trim() && !options.tags?.length && !options.since && !options.until && !options.year &&
      !options.month && !options.folder && !options.starred && !options.unreadable && !options.attention && !options.mayDos) return [];
    return this.searchPage({ ...options, limit: options.limit || 20, cursor: undefined }).items;
  }

  private encodeCursor(value: object): string {
    const body = Buffer.from(JSON.stringify(value)).toString('base64url');
    return body + '.' + createHmac('sha256', this.cursorSecret).update(body).digest('base64url');
  }

  private decodeCursor(cursor: string): { key: string; offset: number; revision?: string; snapshot?: string } {
    try {
      if (cursor.length > 2048) throw new Error();
      const [body, signature, extra] = cursor.split('.');
      const expected = createHmac('sha256', this.cursorSecret).update(body).digest();
      const actual = Buffer.from(signature, 'base64url');
      if (extra || actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error();
      const value = JSON.parse(Buffer.from(body, 'base64url').toString());
      if (!Number.isSafeInteger(value.offset) || value.offset < 1 || typeof value.key !== 'string') throw new Error();
      return value;
    } catch { throw new EntryCursorError('invalid_cursor'); }
  }

  searchPage(options: EntryPageOptions): EntryPage {
    const limit = Math.min(50, Math.max(1, Math.floor(options.limit || 50)));
    const query = String(options.query || '').trim();
    const range = options.since || options.until ? {} : yearMonthRange(options.year, options.month);
    const filters = {
      tags: [...new Set((options.tags || []).map(tag => tag.trim().toLowerCase()).filter(Boolean))].sort(),
      since: options.since || range.since, until: options.until || range.until,
      unreadable: Boolean(options.unreadable), starred: Boolean(options.starred), folder: options.folder,
      attention: Boolean(options.attention),
      mayDos: Array.isArray(options.mayDos) ? [...new Set(options.mayDos)].sort() : options.mayDos,
      entryFiles: options.entryFiles && [...new Set(options.entryFiles)].sort(),
    };
    const requestedMode = !query || isFilenameQuery(query) ? 'lex' : options.mode || 'lex';
    const sort = options.sort || (query ? 'relevance' : 'recent');
    const lexicalQuery = planLexicalQuery(query, options.synonyms, options.myWords);
    const key = createHash('sha256').update(JSON.stringify({ query, filters, requestedMode, sort, synonyms: options.synonyms || [] })).digest('hex');
    const cursor = options.cursor ? this.decodeCursor(options.cursor) : null;
    if (cursor && cursor.key !== key) throw new EntryCursorError('invalid_cursor');
    const offset = cursor?.offset || 0;
    const now = this.now();
    for (const [id, snapshot] of this.snapshots) if (snapshot.expiresAt <= now) this.snapshots.delete(id);
    let snapshot = cursor?.snapshot ? this.snapshots.get(cursor.snapshot) : undefined;
    if (cursor?.snapshot && (!snapshot || snapshot.lexicalQuery.vocabulary !== lexicalQuery.vocabulary)) {
      throw new EntryCursorError('cursor_expired');
    }
    const embedding = options.queryEmbedding;
    const passageSpace = options.passageEmbeddingSpace;
    const passageEmbedding = !cursor && requestedMode !== 'lex' && embedding && passageSpace
      && this.hasPassageVectors(passageSpace)
      ? unitPassageVector(embedding, passageSpace.dimension) : null;
    const useLegacyVectors = !cursor && requestedMode !== 'lex' && embedding
      && passageSpace === undefined && this.hasVec()
      && usableVector(embedding, Number(this.meta('embed_dim')));
    if (embedding && (passageEmbedding || useLegacyVectors)) {
      const lex = requestedMode === 'hybrid'
        ? this.searchLex(query, lexicalQuery.match, { ...filters, limit: SEMANTIC_CANDIDATES }) : [];
      const semantic = passageEmbedding
        ? this.searchSemanticPassages(passageEmbedding, { ...filters, limit: SEMANTIC_CANDIDATES })
        : { hits: this.searchSemantic(embedding, { ...filters, limit: SEMANTIC_CANDIDATES }), passages: undefined };
      const hits = sortHits(requestedMode === 'semantic' ? semantic.hits : rrfMerge(lex, semantic.hits, SEMANTIC_CANDIDATES), sort);
      const id = randomUUID();
      snapshot = {
        key, hits, expiresAt: now + 60_000, mode: requestedMode, lexicalQuery,
        lexicalFiles: new Set(lex.map(hit => hit.jsonFile)), semanticPassages: semantic.passages,
      };
      // Bound both lifetime and memory, even when callers repeatedly create new searches.
      while (this.snapshots.size >= 32) this.snapshots.delete(this.snapshots.keys().next().value!);
      this.snapshots.set(id, snapshot);
      return this.snapshotPage(id, snapshot, 0, limit);
    }
    if (snapshot) return this.snapshotPage(cursor!.snapshot!, snapshot, offset, limit);
    // Offset paging is valid only while this index is unchanged. Never silently skip/duplicate after an edit.
    const revision = (this.meta('notes_revision') || '0') + ':' + lexicalQuery.vocabulary;
    if (cursor && cursor.revision !== revision) throw new EntryCursorError('cursor_expired');
    const { extra, params } = this.filterSql(filters);
    let from = 'notes n'; let where = `1=1 ${extra}`; let args: (string | number)[] = params;
    let rank = '0'; let snippet = 'NULL';
    if (query) {
      const match = lexicalQuery.match;
      if (match) {
        from = 'notes_fts JOIN notes n ON n.rowid = notes_fts.rowid';
        where = `notes_fts MATCH ? ${extra}`; args = [match, ...params];
        rank = 'bm25(notes_fts)'; snippet = "snippet(notes_fts, 2, '', '', '…', 24)";
        try { this.db.prepare(`SELECT COUNT(*) AS total FROM ${from} WHERE ${where}`).get(...args); }
        catch { from = 'notes n'; }
      }
      if (from === 'notes n') {
        const needle = query.replace(/^filename:\s*/i, '').trim().replace(/[!%_]/g, char => `!${char}`);
        where = needle.replace(/!/g, '').length < 2 ? '0' : `lower(n.basename) LIKE ? ESCAPE '!' ${extra}`;
        args = where === '0' ? [] : [`%${needle.toLowerCase()}%`, ...params];
        rank = '0'; snippet = 'NULL';
      }
    }
    const total = Number((this.db.prepare(`SELECT COUNT(*) AS total FROM ${from} WHERE ${where}`).get(...args) as { total: number }).total);
    const direction = sort === 'oldest' ? 'ASC' : 'DESC';
    const order = (sort === 'relevance' && query ? 'rank ASC, ' : '') + `n.day ${direction}, n.basename ${direction}, n.json_file ${direction}`;
    const rows = this.db.prepare(`SELECT n.*, ${rank} AS rank, ${snippet} AS snippet FROM ${from} WHERE ${where} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...args, limit, offset) as (NoteRow & { rank: number; snippet?: string })[];
    const evidenceFor = lexicalEvidenceFinder(lexicalQuery, Boolean(query && from === 'notes n'));
    const items = rows.map(row => {
      const hit = toHit(row, Number(row.rank), { snippet: row.snippet || undefined });
      return query ? attachEvidence(hit, evidenceFor(hit)) : hit;
    });
    const hasMore = offset + items.length < total;
    return { items, total, countKind: 'exact', mode: 'lex', hasMore,
      nextCursor: hasMore ? this.encodeCursor({ key, revision, offset: offset + items.length }) : null };
  }

  private snapshotPage(id: string, snapshot: RankedSnapshot, offset: number, limit: number): EntryPage {
    const evidenceFor = lexicalEvidenceFinder(snapshot.lexicalQuery);
    const items = snapshot.hits.slice(offset, offset + limit).map(hit => {
      const locator = snapshot.semanticPassages?.get(hit.jsonFile);
      if (locator && !this.db.prepare("SELECT 1 FROM notes WHERE json_file = ? AND folder <> 'trash'").get(hit.jsonFile)) {
        throw new EntryCursorError('cursor_expired');
      }
      const lexical = snapshot.lexicalFiles.has(hit.jsonFile) ? evidenceFor(hit) : undefined;
      if (lexical?.kind === 'passage' || lexical?.kind === 'correction') return attachEvidence(hit, lexical);
      const reference = locator && this.currentSemanticReference(hit, locator);
      if (reference) return attachEvidence(hit, { kind: 'passage', match: 'meaning', reference });
      return lexical ? attachEvidence(hit, lexical) : hit;
    });
    const hasMore = offset + items.length < snapshot.hits.length;
    return { items, total: snapshot.hits.length, countKind: 'ranked', candidateLimit: SEMANTIC_CANDIDATES,
      mode: snapshot.mode, expiresAt: snapshot.expiresAt, hasMore,
      nextCursor: hasMore ? this.encodeCursor({ key: snapshot.key, snapshot: id, offset: offset + items.length }) : null };
  }

  private searchLex(
    query: string,
    match: string,
    options: {
      tags: string[];
      since?: string;
      until?: string;
      unreadable?: boolean;
      starred?: boolean;
      folder?: IndexFolder;
      attention?: boolean;
      mayDos?: MayDoFilter;
      entryFiles?: string[];
      limit: number;
    },
  ): IndexSearchHit[] {
    const { extra, params } = this.filterSql(options);
    if (match) {
      try {
        const rows = this.db
          .prepare(
            `SELECT n.entry_id, n.json_file, n.display_title, n.basename, n.day, n.tags, n.preview, n.has_cleaned, n.audio_error, n.starred, n.may_dos,
                    snippet(notes_fts, 2, '', '', '…', 24) AS snippet,
                    bm25(notes_fts) AS rank
             FROM notes_fts
             JOIN notes n ON n.rowid = notes_fts.rowid
             WHERE notes_fts MATCH ? ${extra}
             ORDER BY rank, n.day DESC, n.json_file DESC
             LIMIT ?`,
          )
          .all(match, ...params, options.limit) as Array<
          Omit<NoteRow, 'mtime_ms' | 'text_hash' | 'body' | 'raw' | 'year' | 'month' | 'folder'> & {
            rank: number;
            snippet?: string;
          }
        >;
        return rows.map((row) =>
          toHit(row, Number(row.rank) || 0, {
            snippet: String(row.snippet || '').trim() || undefined,
          }),
        );
      } catch {
        // hyphenated filenames and other FTS syntax — fall through to LIKE
      }
    }
    return this.searchBasenameLike(query, { ...options, extra, params });
  }

  private searchBasenameLike(
    query: string,
    options: { extra: string; params: Array<string | number>; limit: number },
  ): IndexSearchHit[] {
    const needle = String(query || '')
      .replace(/^filename:\s*/i, '')
      .trim()
      .replace(/[!%_]/g, (char) => `!${char}`);
    if (needle.replace(/!/g, '').length < 2) return [];
    const rows = this.db
      .prepare(
        `SELECT n.entry_id, n.json_file, n.display_title, n.basename, n.day, n.tags, n.preview, n.has_cleaned, n.audio_error, n.starred, n.may_dos
         FROM notes n
         WHERE lower(n.basename) LIKE ? ESCAPE '!' ${options.extra}
         ORDER BY n.day DESC, n.basename DESC
         LIMIT ?`,
      )
      .all(`%${needle.toLowerCase()}%`, ...options.params, options.limit) as Array<
      Omit<NoteRow, 'mtime_ms' | 'text_hash' | 'body' | 'raw' | 'year' | 'month' | 'folder'>
    >;
    return rows.map((row) => toHit(row, 0));
  }

  private searchSemantic(
    embedding: number[],
    options: { tags: string[]; since?: string; until?: string; unreadable?: boolean; starred?: boolean; folder?: IndexFolder;
    attention?: boolean;
    mayDos?: MayDoFilter; limit: number },
  ): IndexSearchHit[] {
    const { extra, params } = this.filterSql(options);
    const rows = this.db
      .prepare(
        `SELECT n.entry_id, n.json_file, n.display_title, n.basename, n.day, n.tags, n.preview, n.has_cleaned, n.audio_error, n.starred, n.may_dos,
                vec_distance_L2(v.embedding, ?) AS rank
         FROM notes_vec v
         JOIN notes n ON n.rowid = v.rowid
         WHERE 1=1 ${extra}
         ORDER BY rank, n.day DESC, n.json_file DESC LIMIT ?`,
      )
      .all(JSON.stringify(embedding), ...params, options.limit) as Array<
      Omit<NoteRow, 'mtime_ms' | 'text_hash' | 'body' | 'raw' | 'year' | 'month' | 'folder'> & { rank: number }
    >;
    return rows.map((row) => toHit(row, Number(row.rank) || 0));
  }

  private searchSemanticPassages(
    embedding: Buffer,
    options: Parameters<JournalIndex['filterSql']>[0] & { limit: number },
  ): { hits: IndexSearchHit[]; passages: Map<string, IndexedPassage> } {
    const { extra, params } = this.filterSql(options);
    const rows = this.db.prepare(`
      WITH eligible AS MATERIALIZED (
        SELECT n.json_file FROM notes n WHERE ${PASSAGE_ELIGIBLE} ${extra}
      ), scored AS MATERIALIZED (
        SELECT p.note_file, p.id, vec_distance_cosine(p.embedding, ?) AS rank
        FROM eligible e CROSS JOIN passage_windows p INDEXED BY passage_windows_ready ON p.note_file = e.json_file
        WHERE p.embedded = 1
      ), ranked AS (
        SELECT note_file, id, rank, ROW_NUMBER() OVER (PARTITION BY note_file ORDER BY rank, id) AS place
        FROM scored WHERE rank < 1
      )
      SELECT n.entry_id, n.json_file, n.display_title, n.basename, n.day, n.tags, n.preview, n.has_cleaned,
        n.audio_error, n.starred, n.may_dos, p.locator, r.rank
      FROM ranked r JOIN notes n ON n.json_file = r.note_file JOIN passage_windows p ON p.id = r.id
      WHERE r.place = 1 ORDER BY r.rank, n.day DESC, n.json_file DESC LIMIT ?
    `).all(...params, embedding, options.limit) as Array<
      Omit<NoteRow, 'mtime_ms' | 'text_hash' | 'body' | 'raw' | 'year' | 'month' | 'folder'> & { rank: number; locator: string }
    >;
    return {
      hits: rows.map(row => toHit(row, Number(row.rank) || 0)),
      passages: new Map(rows.map(row => [row.json_file, JSON.parse(row.locator) as IndexedPassage])),
    };
  }

  private currentSemanticReference(hit: IndexSearchHit, locator: IndexedPassage) {
    const allowed = resolveAllowedPath(hit.jsonFile);
    if (!allowed.ok) return null;
    try {
      const json = JSON.parse(fs.readFileSync(allowed.path, 'utf8')) as TranscriptionDocument;
      if (json.audioError) return null;
      const reference = resolvePassageReference(hit.jsonFile, json, { ...locator, entryId: hit.entryId });
      return reference?.audioRevision === locator.audioRevision ? reference : null;
    } catch {
      // A recording may have changed after ranking. Never use its old time.
      return null;
    }
  }

  private filterRows(
    options: { tags: string[]; since?: string; until?: string; unreadable?: boolean; starred?: boolean; folder?: IndexFolder;
    attention?: boolean; mayDos?: MayDoFilter },
    limit: number,
  ): NoteRow[] {
    const { extra, params } = this.filterSql(options);
    return this.db
      .prepare(`SELECT * FROM notes n WHERE 1=1 ${extra} ORDER BY day DESC, basename DESC LIMIT ?`)
      .all(...params, limit) as NoteRow[];
  }

  private filterSql(options: {
    tags: string[];
    since?: string;
    until?: string;
    unreadable?: boolean;
    starred?: boolean;
    folder?: IndexFolder;
    attention?: boolean;
    mayDos?: MayDoFilter;
    entryFiles?: string[];
  }): {
    extra: string;
    params: Array<string | number>;
  } {
    const extra: string[] = [];
    const params: Array<string | number> = [];
    if (options.entryFiles) {
      extra.push("AND n.json_file IN (SELECT value FROM json_each(?))");
      params.push(JSON.stringify(options.entryFiles));
    }
    if (options.since) {
      extra.push('AND n.day >= ?');
      params.push(options.since);
    }
    if (options.until) {
      extra.push('AND n.day <= ?');
      params.push(options.until);
    }
    if (options.unreadable) {
      extra.push("AND n.audio_error IS NOT NULL AND n.audio_error != ''");
    }
    if (options.starred) {
      extra.push('AND n.starred = 1');
    }
    if (options.folder === 'active') extra.push("AND n.folder NOT IN ('holding', 'trash')");
    else if (options.folder) {
      extra.push('AND n.folder = ?');
      params.push(options.folder);
    }
    if (options.attention) {
      extra.push("AND (n.folder IN ('holding', 'unfiled') OR COALESCE(n.audio_error, '') != '' OR COALESCE(n.cleanup_error, '') != '')");
    }
    if (options.mayDos === 'any') extra.push('AND json_array_length(n.may_dos) > 0');
    else if (options.mayDos) {
      const statuses = Array.isArray(options.mayDos) ? options.mayDos : [options.mayDos];
      if (!statuses.length) extra.push('AND 0');
      else {
        extra.push(`AND EXISTS (SELECT 1 FROM json_each(n.may_dos) md WHERE json_extract(md.value, '$.status') IN (${statuses.map(() => '?').join(',')}))`);
        params.push(...statuses);
      }
    }
    for (const tag of options.tags) {
      extra.push('AND EXISTS (SELECT 1 FROM json_each(n.tags) tag WHERE lower(tag.value) = ?)');
      params.push(tag.toLowerCase());
    }
    return { extra: extra.join(' '), params };
  }
}

function toSummary(row: {
  entry_id?: string;
  json_file: string;
  basename: string;
  day: string;
  year: string;
  month: string;
  folder: string;
  tags: string;
  preview: string;
  has_cleaned: number;
  audio_error: string | null;
  display_title?: string;
  starred?: number;
  may_dos?: string;
}): IndexSummary {
  return {
    entryId: row.entry_id || undefined,
    jsonFile: row.json_file,
    basename: row.basename,
    displayTitle: row.display_title || undefined,
    day: row.day,
    year: row.year,
    month: row.month,
    folder: row.folder,
    tags: parseTags(row.tags),
    preview: row.preview,
    hasCleaned: Boolean(row.has_cleaned),
    audioError: row.audio_error,
    starred: Boolean(row.starred),
    ...mayDoSummary(JSON.parse(row.may_dos || '[]')),
  };
}

function toHit(
  row: {
    entry_id?: string;
  json_file: string;
    basename: string;
    day: string;
    tags: string;
    preview: string;
    has_cleaned: number;
    audio_error: string | null;
    display_title?: string;
    starred?: number;
    may_dos?: string;
  },
  score: number,
  extra: { snippet?: string; cue?: number | null } = {},
): IndexSearchHit {
  return {
    entryId: row.entry_id || undefined,
    jsonFile: row.json_file,
    basename: row.basename,
    displayTitle: row.display_title || undefined,
    day: row.day,
    tags: parseTags(row.tags),
    preview: row.preview,
    snippet: extra.snippet,
    cue: extra.cue ?? null,
    score,
    hasCleaned: Boolean(row.has_cleaned),
    audioError: row.audio_error,
    starred: Boolean(row.starred),
    ...mayDoSummary(JSON.parse(row.may_dos || '[]')),
  };
}

function parseTags(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((tag) => String(tag).trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function folderOf(jsonFile: string): string {
  const norm = jsonFile.replace(/\\/g, '/');
  if (/\/_holding(?:\/|$)/i.test(norm)) return 'holding';
  if (/\/_unfiled(?:\/|$)/i.test(norm)) return 'unfiled';
  return 'journal';
}

function previewOf(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ').trim();
  if (oneLine.length <= PREVIEW_LIMIT) return oneLine;
  return `${oneLine.slice(0, PREVIEW_LIMIT)}…`;
}

function followUpSourceId(value: unknown): string | null {
  const id = value && typeof value === 'object' && 'entryId' in value ? value.entryId : null;
  return typeof id === 'string' && id.trim() && id.length <= 128 ? id : null;
}

export function readSidecarRow(jsonFile: string): (NoteRow & { passage_hash: string }) | null {
  const resolved = path.resolve(jsonFile);
  if (isSkippedWatchPath(resolved) || !fs.existsSync(resolved)) return null;
  let json: Record<string, unknown>;
  try {
    json = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch {
    return null;
  }
  const cleaned = String(json.cleanedTranscription || '').trim();
  const raw = String(json.text || '').trim();
  const { readable, pending } = readableSearchContent(json as TranscriptionDocument);
  const pendingText = pending.map(row => row.text);
  const source = readable || raw;
  const audioError = json.audioError ? String(json.audioError) : null;
  const moments = validSavedMoments(json.savedMoments).filter((row) => row.reference.entryId === json.entryId);
  if (!source && !audioError && !Array.isArray(json.segments) && !moments.length) return null;
  const tags = Array.isArray(json.tags)
    ? json.tags.map((tag) => String(tag).trim()).filter(Boolean)
    : [];
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(resolved).mtimeMs;
  } catch {
    mtimeMs = 0;
  }
  const basename = path.basename(resolved);
  const day = typeof json.recordedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(json.recordedDate) ? json.recordedDate : dayOf(resolved, basename.replace(/\.json$/i, ''), mtimeMs);
  const starred = json.starred === true || json.starred === 1 ? 1 : 0;
  const indexedReadable = [readable, ...pendingText].filter(Boolean).join('\n\n');
  const textHash = createHash('sha1').update(`${indexedReadable}\0${raw}\0${tags.join(',')}\0${starred}`).digest('hex');
  return {
    entry_id: String(json.entryId || ''),
    json_file: resolved,
    display_title: String(json.displayTitle || ''),
    basename,
    day,
    recording_day: knownRecordingDay(basename, json),
    follow_up_source: followUpSourceId(json.followUp),
    year: day.slice(0, 4),
    month: day.slice(5, 7),
    folder: folderOf(resolved),
    tags: JSON.stringify(tags),
    preview: audioError && !source ? '[unreadable audio]' : previewOf(source),
    has_cleaned: cleaned ? 1 : 0,
    audio_error: audioError,
    starred,
    may_dos: JSON.stringify(validMayDos(json.mayDos)),
    saved_moments: JSON.stringify(moments.map(({ id, createdAt }) => ({ id, createdAt }))),
    cleanup_error: json.cleanupError ? String(json.cleanupError) : null,
    mtime_ms: mtimeMs,
    text_hash: textHash,
    passage_hash: passageSourceFingerprint(json as TranscriptionDocument),
    body: pendingText.length ? [source, ...pendingText].filter(Boolean).join('\n\n') : source,
    raw,
  };
}

const FTS_WORDS = new Set(['and', 'or', 'not', 'near']);

/** House names and Whisper typos. Prompt terms are passed in at query time. */
export const HOUSE_SEARCH_NAMES = ['Kristen', 'Kisten', 'Kristin', 'Mindcorp'];

const HOUSE_GROUPS = [
  ['kristen', 'kisten', 'kristin'],
  ['mindcorp', 'mind-corp'],
];

export function editDistance(a: string, b: string): number {
  const left = String(a || '');
  const right = String(b || '');
  const rows = left.length + 1;
  const cols = right.length + 1;
  const grid = Array.from({ length: rows }, (_, i) => {
    const row = new Array<number>(cols);
    row[0] = i;
    return row;
  });
  for (let j = 0; j < cols; j += 1) grid[0][j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      grid[i][j] = Math.min(grid[i - 1][j] + 1, grid[i][j - 1] + 1, grid[i - 1][j - 1] + cost);
    }
  }
  return grid[left.length][right.length];
}

export function synonymGroupFor(token: string, extraTerms: string[] = []): string[] {
  const raw = String(token || '').trim();
  if (!raw) return [];
  const lower = raw.toLowerCase();
  const hits = new Set<string>([raw]);
  const pool = [...HOUSE_SEARCH_NAMES, ...extraTerms].map((term) => String(term || '').trim()).filter(Boolean);
  for (const term of pool) {
    const t = term.toLowerCase();
    if (t === lower || (lower.length >= 4 && t.length >= 4 && editDistance(lower, t) <= 1)) {
      hits.add(term);
    }
  }
  for (const group of HOUSE_GROUPS) {
    if (group.includes(lower) || [...hits].some((hit) => group.includes(hit.toLowerCase()))) {
      for (const alias of group) hits.add(alias);
    }
  }
  return [...hits];
}

export function queryTokens(query: string): string[] {
  return String(query || '')
    .replace(/^filename:\s*/i, '')
    .split(/[^\p{L}\p{N}*]+/u)
    .map((token) => token.replace(/\*+$/g, ''))
    .filter((token) => token.length > 1 || /\p{L}/u.test(token));
}

export function noteSections(text: string): string[] {
  return readableParagraphs(text);
}

export function cueIndexForQuery(body: string, query: string): number | null {
  if (isFilenameQuery(query)) return null;
  const tokens = queryTokens(query).map((token) => token.toLowerCase());
  if (!tokens.length) return null;
  const sections = noteSections(body);
  const index = sections.findIndex((section) => {
    const lower = section.toLowerCase();
    return tokens.some((token) => lower.includes(token));
  });
  return index >= 0 ? index : null;
}

type LexicalGroup = { tokens: string[]; exact: boolean; match: string }[];
type LexicalQueryPlan = { match: string; groups: LexicalGroup[]; filename: boolean; vocabulary: string };
type WordSpan = { start: number; end: number };
type LexicalSpan = WordSpan & { ranges: WordSpan[] };

function lexicalAlternative(tokens: string[], wholePhrase = false) {
  const first = tokens[0];
  const exact = wholePhrase || tokens.length > 1 || FTS_WORDS.has(first.toLowerCase());
  return {
    tokens: tokens.map(myWordKey),
    exact,
    match: exact ? '"' + tokens.join(' ') + '"' : first + '*',
  };
}

function planLexicalQuery(query: string, synonyms: string[] = [], myWords: MyWordEntry[] = []): LexicalQueryPlan {
  const filename = isFilenameQuery(query);
  const managed = filename ? null : glossaryQueryParts(query, myWords);
  const parts = managed ?? queryTokens(query).map(token => ({ token }));
  const groups = parts.map(part => {
    if ('spellings' in part) return part.spellings.map(tokens => lexicalAlternative(tokens, true));
    const aliases = filename ? [part.token] : synonymGroupFor(part.token, synonyms);
    return aliases.map(spelledTokens).filter(tokens => tokens.length).map(tokens => lexicalAlternative(tokens));
  }).filter(group => group.length);
  const joined = groups.map(group => {
    const alternatives = [...new Set(group.map(option => option.match))];
    return alternatives.length === 1 ? alternatives[0] : '(' + alternatives.join(' OR ') + ')';
  }).join(' AND ');
  const match = filename && joined ? '{basename} : ' + joined : joined;
  return { match, groups, filename, vocabulary: managed ? createHash('sha256').update(match).digest('hex') : '' };
}

/** Find the narrowest span that accounts for every requested word or phrase. */
function lexicalSpan(text: string, groups: LexicalGroup[]): LexicalSpan | undefined {
  if (!groups.length) return undefined;
  const longest = Math.max(...groups.flatMap(group => group.map(option => option.tokens.length)));
  const recent: Array<{ term: string; start: number }> = [];
  const latest: WordSpan[] = [];
  let missing = groups.length;
  let best: LexicalSpan | undefined;
  for (const match of text.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)) {
    recent.push({ term: myWordKey(match[0]), start: match.index });
    if (recent.length > longest) recent.shift();
    const end = match.index + match[0].length;
    let matched = false;
    for (const [index, group] of groups.entries()) {
      for (const option of group) {
        const from = recent.length - option.tokens.length;
        if (from < 0 || !option.tokens.every((term, i) => {
          const word = recent[from + i].term;
          return option.exact ? word === term : word.startsWith(term);
        })) continue;
        const start = recent[from].start;
        if (!latest[index]) missing -= 1;
        if (!latest[index] || start > latest[index].start) {
          latest[index] = { start, end };
          matched = true;
        }
      }
    }
    if (matched && missing === 0) {
      const start = Math.min(...latest.map(span => span.start));
      if (!best || end - start < best.end - best.start) best = { start, end, ranges: [...latest] };
    }
  }
  return best;
}

function highlightRanges(span: LexicalSpan, from: number) {
  const shared: Array<{ from: number; to: number }> = [];
  for (const range of span.ranges.sort((a, b) => a.start - b.start)) {
    const previous = shared.at(-1);
    const current = { from: range.start - from, to: range.end - from };
    if (previous && current.from <= previous.to) previous.to = Math.max(previous.to, current.to);
    else shared.push(current);
  }
  return shared;
}

function lexicalEvidenceFinder(plan: LexicalQueryPlan, filenameFallback = false) {
  if (filenameFallback || plan.filename) return (): SearchEvidence => ({ kind: 'filename' });
  const { groups, vocabulary } = plan;
  return (hit: IndexSearchHit): SearchEvidence => {
    try {
      const json = JSON.parse(fs.readFileSync(hit.jsonFile, 'utf8')) as TranscriptionDocument;
      // Prefer the default reader version when it can show the whole match.
      for (const source of ['readable', 'original'] satisfies PassageSource[]) {
        // Avoid regenerating a long recording's alignment when Readable
        // does not contain the query's terms.
        if (source === 'readable' && !json.transcriptCorrections?.length && !lexicalSpan(String(json.cleanedTranscription || ''), groups)) continue;
        const passages = passagesForSource(json, source);
        for (let cueIndex = 0; cueIndex < passages.length; cueIndex += 1) {
          const text = passages[cueIndex]?.text;
          if (!text) continue;
          const span = lexicalSpan(text, groups);
          if (!span || span.end - span.start > MAX_PASSAGE_QUOTE) continue;
          const reference = referenceForPassage(
            hit.jsonFile, json, source, cueIndex, passageQuoteRange(text, span.start, span.end), passages,
          );
          if (reference) {
            if (vocabulary) return { kind: 'passage', reference, match: 'my-words', highlights: highlightRanges(span, reference.from) };
            return { kind: 'passage', reference };
          }
        }
      }
      // A retained edit can be found for review without claiming a current cue or time.
      if (json.transcriptCorrections?.length) {
        for (const { id, text } of readableSearchContent(json).pending) {
          const span = lexicalSpan(text, groups);
          if (!span || span.end - span.start > MAX_PASSAGE_QUOTE) continue;
          const { from, to } = passageQuoteRange(text, span.start, span.end);
          return { kind: 'correction', correctionId: id, quote: text.slice(from, to) };
        }
      }
    } catch {
      // A ranked snapshot can outlive a moved or replaced sidecar. A broken
      // detail must never drop its entry from this already-paged result set.
    }
    if (lexicalSpan(hit.displayTitle || '', groups)) return { kind: 'title' };
    if (lexicalSpan(hit.basename, groups)) return { kind: 'filename' };
    if (lexicalSpan(hit.tags.join(' '), groups)) return { kind: 'tags' };
    return { kind: 'distributed' };
  };
}

function attachEvidence(hit: IndexSearchHit, evidence: SearchEvidence): IndexSearchHit {
  if (evidence.kind === 'passage') {
    const { reference } = evidence;
    const isDefault = hit.hasCleaned ? reference.source === 'readable' : reference.source === 'original';
    return { ...hit, evidence, snippet: reference.quote, cue: isDefault ? reference.cueIndex : null };
  }
  if (evidence.kind === 'correction') return { ...hit, evidence, snippet: evidence.quote, cue: null };
  return { ...hit, evidence, snippet: undefined, cue: null };
}

export function isFilenameQuery(query: string): boolean {
  const raw = String(query || '').replace(/^filename:\s*/i, '').trim();
  if (!raw) return false;
  if (/^filename:/i.test(query)) return true;
  return /\d{4}[-_.]\d{2}[-_.]\d{2}/.test(raw) || /\.(mp3|m4a|wav|webm|ogg|json)$/i.test(raw);
}

export function buildFtsQuery(query: string, extraTerms: string[] = [], myWords: MyWordEntry[] = []): string {
  return planLexicalQuery(query, extraTerms, myWords).match;
}

export function yearMonthRange(year?: string, month?: string): { since?: string; until?: string } {
  const y = String(year || '').trim();
  if (!/^\d{4}$/.test(y)) return {};
  const m = String(month || '').trim().padStart(2, '0');
  if (/^\d{2}$/.test(m) && Number(m) >= 1 && Number(m) <= 12) {
    const last = new Date(Number(y), Number(m), 0).getDate();
    return { since: `${y}-${m}-01`, until: `${y}-${m}-${String(last).padStart(2, '0')}` };
  }
  return { since: `${y}-01-01`, until: `${y}-12-31` };
}

function sortHits(hits: IndexSearchHit[], sort: SearchSort): IndexSearchHit[] {
  if (sort === 'relevance') return hits;
  const copy = [...hits];
  copy.sort((a, b) => {
    const day = String(a.day).localeCompare(String(b.day));
    const name = String(a.basename).localeCompare(String(b.basename));
    const key = String(a.jsonFile).localeCompare(String(b.jsonFile));
    return sort === 'oldest' ? day || name || key : -(day || name || key);
  });
  return copy;
}

function rrfMerge(lex: IndexSearchHit[], sem: IndexSearchHit[], limit: number): IndexSearchHit[] {
  const k = 60;
  const scores = new Map<string, { hit: IndexSearchHit; score: number }>();
  lex.forEach((hit, i) => {
    scores.set(hit.jsonFile, { hit, score: 1 / (k + i + 1) });
  });
  sem.forEach((hit, i) => {
    const prev = scores.get(hit.jsonFile);
    const add = 1 / (k + i + 1);
    if (prev) prev.score += add;
    else scores.set(hit.jsonFile, { hit, score: add });
  });
  return [...scores.values()]
    .sort((a, b) => b.score - a.score || b.hit.day.localeCompare(a.hit.day) || b.hit.jsonFile.localeCompare(a.hit.jsonFile))
    .slice(0, limit)
    .map((row) => ({ ...row.hit, score: row.score }));
}

let singleton: JournalIndex | null = null;

export function openJournalIndex(dbPath: string): JournalIndex {
  return new JournalIndex(dbPath);
}

export function getJournalIndex(): JournalIndex | null {
  return singleton;
}

export function setJournalIndex(index: JournalIndex | null) {
  singleton = index;
}
