import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import z from 'zod';
import type { PassageReference } from '../shared/passageReference.ts';
import type { JournalReviewMoment, JournalReviewRange } from '../shared/journalReview.ts';
import {
  savedMomentIdPattern, savedMomentDatePattern, validSavedMoments, type SavedMoment,
} from '../shared/savedMomentState.ts';
import type { TranscriptionDocument } from '../types/transcription.ts';
import { writeEntryJson } from './entryBundleLib.ts';
import { ensureEntryId } from './entryIdentityLib.ts';
import { assertEntryWritable } from './entryOperationLib.ts';
import { isSkippedWatchPath } from './fileSettleLib.ts';
import { knownRecordingDay } from './journalQueryLib.ts';
import { getJournalIndex, indexSidecar } from './journalService.ts';
import { passageRevisionsFor, passagesForSource, referenceForPassage, resolvePassageReference } from './passageEvidenceLib.ts';
import { resolveAllowedPath } from './pathAllowLib.ts';
import { transcriptions } from './transcriptionLib.ts';

type Entry = { file: string; json: TranscriptionDocument };
type MomentKey = { createdAt: string; id: string; entryId: string };

const momentId = z.string().regex(savedMomentIdPattern);
const entryId = z.string().min(1).max(128);
const revision = z.string().min(1).max(128);
const source = z.enum(['original', 'readable']);
const cueIndex = z.number().int().nonnegative();
const quote = z.string().max(64_000).refine((text) => Boolean(text.trim()));
const reference = z.object({
  entryId: entryId.optional(),
  source,
  transcriptRevision: revision,
  cueIndex,
  from: z.number().int().nonnegative(),
  to: z.number().int().positive(),
  quote,
  quoteFingerprint: revision,
  start: z.number().finite().nonnegative().nullable(),
  end: z.number().finite().nonnegative().nullable(),
  timing: z.enum(['exact', 'estimated', 'unavailable']),
  audioRevision: revision.nullable(),
});
const saveBase = z.object({ file: z.string().min(1).max(4096), label: z.string().trim().max(160).optional() });
const saveRequest = z.union([
  saveBase.extend({ passage: reference }),
  saveBase.extend({
    entryId: entryId.optional(), source, cueIndex, quote, transcriptRevision: revision,
    audioRevision: revision.nullable().optional(),
  }),
]);
const identity = z.object({ entryId, id: momentId });
const pageKey = identity.extend({ createdAt: z.string().regex(savedMomentDatePattern) });
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;

export class SavedMomentError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 503;
  constructor(status: SavedMomentError['status'], message: string) {
    super(message);
    this.status = status;
  }
}

function journal() {
  const index = getJournalIndex();
  if (!index) throw new SavedMomentError(503, 'The journal index is still loading. Try again shortly.');
  return index;
}

function readEntry(file: string): Entry {
  const allowed = resolveAllowedPath(file);
  if (!allowed.ok) throw new SavedMomentError(403, allowed.error);
  if (isSkippedWatchPath(allowed.path) || !/\.json$/i.test(allowed.path) || !fs.existsSync(allowed.path)) {
    throw new SavedMomentError(404, 'This recording is no longer in the library.');
  }
  let json: TranscriptionDocument;
  try {
    json = JSON.parse(fs.readFileSync(allowed.path, 'utf8'));
  } catch {
    throw new SavedMomentError(409, 'This recording is temporarily unreadable. Try again after syncing finishes.');
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)
    || !(typeof json.text === 'string' || typeof json.cleanedTranscription === 'string'
      || Array.isArray(json.segments) || json.audioError || validSavedMoments(json.savedMoments).length)) {
    throw new SavedMomentError(404, 'This file is not a recording transcript.');
  }
  return { file: allowed.path, json };
}

function findEntry(id: string, fallbackFile?: string): Entry {
  const files = journal().entryFilesById(id);
  if (files.length > 1) throw new SavedMomentError(409, 'Two recordings have this entry ID. Resolve the duplicate before opening this moment.');
  const file = files[0] || fallbackFile;
  if (!file) throw new SavedMomentError(404, 'This recording is no longer in the library.');
  const entry = readEntry(file);
  if (entry.json.entryId !== id) throw new SavedMomentError(409, 'This recording changed. Reopen it before continuing.');
  return entry;
}

function getMoment(entry: Entry, id: string): SavedMoment {
  const saved = validSavedMoments(entry.json.savedMoments)
    .find((row) => row.id === id && row.reference.entryId === entry.json.entryId);
  if (!saved) throw new SavedMomentError(404, 'This saved moment is no longer on the recording.');
  return saved;
}

function materialize(entry: Entry, saved: SavedMoment) {
  const stored = saved.reference;
  const current = resolvePassageReference(entry.file, entry.json, stored);
  const currentAudio = current ? current.audioRevision : passageRevisionsFor(entry.file, entry.json).audioRevision;
  const textStale = !current;
  const audioStale = Boolean(stored.audioRevision && currentAudio !== stored.audioRevision);
  const canPlay = Boolean(stored.audioRevision && stored.audioRevision === currentAudio && stored.start !== null);
  const start = canPlay ? stored.start : null;
  const end = canPlay ? stored.end : null;
  const timing = canPlay ? stored.timing : 'unavailable' as const;
  const audioRevision = canPlay ? stored.audioRevision : null;
  return {
    id: saved.id, entryId: stored.entryId!, file: entry.file, label: saved.label ?? '', createdAt: saved.createdAt,
    title: String(entry.json.displayTitle || '').trim() || path.basename(entry.file, path.extname(entry.file)),
    quote: stored.quote, source: stored.source, cueIndex: current?.cueIndex ?? null,
    start, end, timing, audioRevision, stale: textStale || audioStale, textStale, audioStale,
    reference: current ? { ...current, start, end, timing } : null,
  };
}

function writeMoments(entry: Entry) {
  try {
    assertEntryWritable(entry.file);
  } catch (error) {
    throw new SavedMomentError(409, error instanceof Error ? error.message : 'The recording is busy.');
  }
  writeEntryJson(entry.file, JSON.stringify(entry.json, null, 2));
  transcriptions[entry.file] = entry.json;
  indexSidecar(entry.file);
}

function samePassage(a: PassageReference, b: PassageReference) {
  return a.source === b.source && a.transcriptRevision === b.transcriptRevision
    && a.cueIndex === b.cueIndex && a.from === b.from && a.to === b.to
    && a.audioRevision === b.audioRevision;
}

export function saveMoment(input: unknown) {
  const parsed = saveRequest.safeParse(input);
  if (!parsed.success) throw new SavedMomentError(400, 'Open a specific transcript passage before saving a moment. Labels can be up to 160 characters.');
  const request = parsed.data;
  const wantedEntryId = 'passage' in request ? request.passage.entryId : request.entryId;
  journal();
  const entry = wantedEntryId ? findEntry(wantedEntryId, request.file) : readEntry(request.file);
  let ref: PassageReference | null;
  if ('passage' in request) {
    ref = resolvePassageReference(entry.file, entry.json, request.passage);
    if (ref?.audioRevision !== request.passage.audioRevision) ref = null;
  } else {
    const passages = passagesForSource(entry.json, request.source);
    ref = referenceForPassage(entry.file, entry.json, request.source, request.cueIndex, undefined, passages);
    if (ref?.transcriptRevision !== request.transcriptRevision
      || (ref.quote !== request.quote && passages[request.cueIndex]?.text !== request.quote)
      || (request.audioRevision !== undefined && request.audioRevision !== ref.audioRevision)) ref = null;
  }
  if (!ref) throw new SavedMomentError(409, 'This passage changed. Reopen the recording or refresh search before saving.');
  const actualEntryId = ensureEntryId(entry.json);
  const savedRef = { ...ref, entryId: actualEntryId };
  const existing = validSavedMoments(entry.json.savedMoments)
    .find((row) => row.reference.entryId === actualEntryId && samePassage(row.reference, savedRef));
  if (existing) {
    indexSidecar(entry.file);
    return materialize(entry, existing);
  }
  const saved = {
    id: randomUUID(), label: request.label || undefined, createdAt: new Date().toISOString(),
    reference: savedRef,
  };
  entry.json.savedMoments = [...(Array.isArray(entry.json.savedMoments) ? entry.json.savedMoments : []), saved];
  writeMoments(entry);
  return materialize(entry, saved);
}

function checkedIdentity(input: unknown) {
  const parsed = identity.safeParse(input);
  if (!parsed.success) throw new SavedMomentError(400, 'Choose a saved moment and its recording.');
  return parsed.data;
}

export function openMoment(input: unknown) {
  const { entryId, id } = checkedIdentity(input);
  const entry = findEntry(entryId);
  return materialize(entry, getMoment(entry, id));
}

export function removeMoment(input: unknown) {
  const { entryId, id } = checkedIdentity(input);
  const entry = findEntry(entryId);
  const rows = Array.isArray(entry.json.savedMoments) ? entry.json.savedMoments : [];
  const saved = validSavedMoments(rows).find((row) => row.id === id && row.reference.entryId === entryId);
  if (!saved) {
    indexSidecar(entry.file);
    return { ok: true };
  }
  entry.json.savedMoments = rows.filter((row) => row !== saved);
  writeMoments(entry);
  return { ok: true };
}

function decodeCursor(cursor: unknown): MomentKey | undefined {
  if (cursor === undefined || cursor === '') return undefined;
  if (typeof cursor === 'string' && /^[a-z0-9_-]{1,400}$/i.test(cursor)) {
    try {
      return pageKey.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    } catch { /* Invalid cursors get the same recoverable error. */ }
  }
  throw new SavedMomentError(400, 'Refresh saved moments before loading the next page.');
}

function readIndexedMoments(rows: { file: string; entryId: string; id: string }[]) {
  const entries = new Map<string, Entry>();
  return rows.flatMap((row) => {
    try {
      const entry = entries.get(row.file) ?? readEntry(row.file);
      if (entry.json.entryId !== row.entryId) return [];
      entries.set(row.file, entry);
      return [{ entry, moment: getMoment(entry, row.id) }];
    } catch (error) {
      // A recording can disappear or move before a watcher refreshes the index.
      if (error instanceof SavedMomentError) return [];
      throw error;
    }
  });
}

export function listMoments(options: { cursor?: unknown; limit?: unknown } = {}) {
  const after = decodeCursor(options.cursor);
  const requested = typeof options.limit === 'string' && /^\d{1,3}$/.test(options.limit) ? Number(options.limit) : DEFAULT_PAGE_SIZE;
  const limit = Math.min(Math.max(1, requested), MAX_PAGE_SIZE);
  const rows = journal().savedMomentRows(limit + 1, after);
  const page = rows.slice(0, limit);
  const items = readIndexedMoments(page).map(({ entry, moment }) => materialize(entry, moment));
  const last = page.at(-1);
  const hasMore = rows.length > limit;
  return {
    items, hasMore,
    nextCursor: last && hasMore
      ? Buffer.from(JSON.stringify({ createdAt: last.createdAt, id: last.id, entryId: last.entryId })).toString('base64url')
      : null,
  };
}

export function listReviewMoments(range: JournalReviewRange) {
  const rows = journal().savedMomentRows(DEFAULT_PAGE_SIZE + 1, undefined, range);
  const savedMoments: JournalReviewMoment[] = readIndexedMoments(rows.slice(0, DEFAULT_PAGE_SIZE)).flatMap(({ entry, moment }) => {
    const day = knownRecordingDay(path.basename(entry.file), entry.json);
    if (!day || day < range.since || day > range.until || entry.json.audioError) return [];
    const { id, entryId, file, title, label, quote, start, end, timing, audioRevision, stale } = materialize(entry, moment);
    return [{ id, entryId, file, title, label, quote, start, end, timing, audioRevision, stale, day }];
  });
  return { savedMoments, hasMoreMoments: rows.length > DEFAULT_PAGE_SIZE };
}
