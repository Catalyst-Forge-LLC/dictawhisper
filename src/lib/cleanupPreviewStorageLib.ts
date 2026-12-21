import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { CleanupPreviewComparison, CleanupPreviewDestination, CleanupPreviewOutput } from '../shared/cleanupPreview.ts';
import { readableParagraphs } from '../shared/readableParagraphs.ts';
import type { TranscriptionDocument } from '../types/transcription.ts';
import { activity, isWorkingStage } from './activityLib.ts';
import { ensurePlaybackCues } from './alignLib.ts';
import { applyCleanupProvenance, currentCleanupRecord } from './cleanupProvenanceLib.ts';
import { writeEntryJson } from './entryBundleLib.ts';
import { entryOperationPending, withEntryOperation } from './entryOperationLib.ts';
import { isSkippedWatchPath } from './fileSettleLib.ts';
import { getJournalIndex } from './journalIndexLib.ts';
import { audioRevisionFor } from './passageEvidenceLib.ts';
import { allowedRoots, resolveAllowedPath } from './pathAllowLib.ts';
import { emitNotesIndex, emitTranscription } from './transcriptionLib.ts';

const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const revisionSchema = z.string().regex(/^[0-9a-f]{64}$/);
const cleanupFields = [
  'cleanedTranscription', 'cleanup', 'cleanupHistory', 'promptVersion', 'cleanupError',
  'cleanupSkipped', 'cleanupAttempts', 'playbackCues', 'playbackCuesSource',
] as const satisfies readonly (keyof TranscriptionDocument)[];

const snapshotSchema = z.object({
  file: z.string(),
  root: z.string(),
  title: z.string(),
  day: z.string(),
  entryId: z.string().optional(),
  original: z.string().min(1),
  current: z.string(),
  revision: revisionSchema,
  audioRevision: revisionSchema.nullable(),
});

export type CleanupPreviewEntry = z.infer<typeof snapshotSchema>;
const destinationSchema = z.object({
  model: z.string().min(1),
  host: z.string().min(1),
  backend: z.enum(['ollama', 'openai']),
});
const outputSchema = z.object({
  text: z.string().trim().min(1),
  issues: z.array(z.object({
    kind: z.enum(['names', 'amounts', 'dates', 'negation', 'omission']),
    message: z.string(),
    excerpt: z.string().optional(),
  })),
  elapsedMs: z.number().nonnegative().finite(),
  promptVersion: z.number().int().positive(),
});
const storedSchema = z.object({
  version: z.literal(1),
  id: z.string().regex(idPattern),
  baseline: snapshotSchema,
  destination: destinationSchema,
  output: outputSchema,
  createdAt: z.string().datetime(),
  receipt: z.object({
    intent: z.enum(['apply', 'undo']),
    before: z.record(z.unknown()),
    appliedRevision: revisionSchema,
  }).optional(),
});
type StoredPreview = z.infer<typeof storedSchema>;
type PreviewErrorCode = 'invalid_preview' | 'recording_unavailable' | 'preview_unavailable' | 'stale_preview' | 'busy';

export class CleanupPreviewStorageError extends Error {
  readonly status: number;
  readonly code: PreviewErrorCode;

  constructor(status: number, code: PreviewErrorCode, message: string) {
    super(message);
    this.name = 'CleanupPreviewStorageError';
    this.status = status;
    this.code = code;
  }
}

function samePath(a: string, b: string) {
  const key = (value: string) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  return key(a) === key(b);
}

function readAllowed(file: string) {
  const allowed = resolveAllowedPath(file);
  if (!allowed.ok) throw new CleanupPreviewStorageError(404, 'recording_unavailable', 'This recording is outside the watched folders.');
  return allowed;
}

function storagePath(root: string, id?: string) {
  if (id && !idPattern.test(id)) throw new CleanupPreviewStorageError(400, 'invalid_preview', 'Choose a valid cleanup preview.');
  const base = path.join(readAllowed(root).path, '.dictawhisper', 'cleanup-previews');
  const expected = id ? path.join(base, `${id}.json`) : base;
  const actual = readAllowed(expected).path;
  if (!samePath(actual, expected)) throw new CleanupPreviewStorageError(409, 'preview_unavailable', 'Cleanup preview storage redirects to another location.');
  return actual;
}

function working(file: string) {
  return entryOperationPending(file) || isWorkingStage(activity.find(file)?.stage || 'ready');
}

function sourceText(json: TranscriptionDocument) {
  return typeof json.text === 'string' && json.text.trim()
    ? json.text
    : Array.isArray(json.segments) ? json.segments.map(segment => segment?.text || '').join('\n').trim() : '';
}

function revision(json: TranscriptionDocument, audio: string | null) {
  // Cached playback cues can be repaired simply by opening the reader. Bind
  // changes to their source data instead. Human organization stays independent.
  const fields = cleanupFields.filter(key => key !== 'playbackCues' && key !== 'playbackCuesSource');
  return createHash('sha256').update(JSON.stringify([
    'cleanup-preview-v1', json.text, json.segments, json.asr, json.asrExperiment, json.whisper, json.audioError,
    json.audioEnhancement, audio, fields.map(key => json[key]),
  ])).digest('hex');
}

function readEntry(file: string) {
  const allowed = readAllowed(file);
  const unavailable = () => new CleanupPreviewStorageError(404, 'recording_unavailable', 'Open a recording with an Original transcript first.');
  if (!/\.json$/i.test(allowed.path) || isSkippedWatchPath(file) || isSkippedWatchPath(allowed.path)) throw unavailable();
  let bytes: string, json: TranscriptionDocument;
  try {
    bytes = fs.readFileSync(allowed.path, 'utf8');
    json = JSON.parse(bytes) as TranscriptionDocument;
  } catch {
    throw unavailable();
  }
  if (!json || typeof json !== 'object' || Array.isArray(json) || json.audioError) throw unavailable();
  const original = sourceText(json);
  if (!original.trim()) throw unavailable();
  const basename = path.basename(allowed.path, path.extname(allowed.path));
  const audioRevision = audioRevisionFor(allowed.path, json);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(json.recordedDate || '') ? json.recordedDate!
    : /^\d{4}-\d{2}-\d{2}/.exec(basename)?.[0] || '';
  const snapshot: CleanupPreviewEntry = {
    file: allowed.path, root: allowed.root,
    title: (typeof json.displayTitle === 'string' && json.displayTitle.trim() || basename).slice(0, 160),
    day, entryId: typeof json.entryId === 'string' && json.entryId.trim() || undefined,
    original, current: typeof json.cleanedTranscription === 'string' ? json.cleanedTranscription : '',
    revision: revision(json, audioRevision), audioRevision,
  };
  return { snapshot, json, bytes };
}
type LiveEntry = ReturnType<typeof readEntry>;

/** Capture the review baseline without calling the reader path that can repair sidecar cues. */
export function readCleanupPreviewEntry(file: string): CleanupPreviewEntry {
  return readEntry(file).snapshot;
}

function belongs(stored: StoredPreview, current: CleanupPreviewEntry) {
  const initial = stored.baseline;
  if (samePath(initial.file, current.file)) return !initial.entryId || initial.entryId === current.entryId;
  if (!initial.entryId || initial.entryId !== current.entryId) return false;
  const files = getJournalIndex()?.entryFilesById(initial.entryId);
  return Boolean(files?.length === 1 && samePath(files[0], current.file));
}

function manifest(file: string, id: string) {
  let parsed: z.SafeParseReturnType<unknown, StoredPreview>;
  try {
    parsed = storedSchema.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
  return parsed.success && parsed.data.id === id ? parsed.data : null;
}

function findPreview(current: CleanupPreviewEntry, id?: string) {
  let latest: { file: string; stored: StoredPreview } | null = null;
  for (const root of [...new Set(allowedRoots())]) {
    const base = storagePath(root);
    if (!fs.existsSync(base)) continue;
    const ids = id ? [id] : fs.readdirSync(base, { withFileTypes: true })
      .filter(row => row.isFile() && row.name.endsWith('.json') && idPattern.test(row.name.slice(0, -5)))
      .map(row => row.name.slice(0, -5));
    for (const candidate of ids) {
      const file = storagePath(root, candidate);
      const stored = manifest(file, candidate);
      if (!stored || !belongs(stored, current)) continue;
      if (id) return { file, stored };
      if (!latest || stored.createdAt > latest.stored.createdAt) latest = { file, stored };
    }
  }
  return latest;
}

function comparison(current: LiveEntry, stored: StoredPreview, inUse = working(current.snapshot.file)): CleanupPreviewComparison {
  const { snapshot, json } = current;
  const baseline = stored.baseline;
  const active = json.cleanup?.versionId === stored.id;
  const baselineMatches = snapshot.revision === baseline.revision;
  const activeMatches = active && snapshot.revision === stored.receipt?.appliedRevision;
  const status = active ? 'applied' : baselineMatches
    ? stored.receipt?.intent === 'undo' ? 'undone' : 'ready'
    : 'stale';
  let reason = '';
  if (inUse) reason = 'This recording is being processed. Try again when it finishes.';
  else if (status === 'stale') reason = 'The Original, Readable transcript, or audio changed. Generate a new preview to compare with the current version.';
  else if (active && !activeMatches) reason = 'This transcript changed after acceptance. Undo would overwrite newer work.';
  const cleanup = currentCleanupRecord(json);
  return {
    id: stored.id, file: snapshot.file, title: snapshot.title, day: snapshot.day, status,
    original: baseline.original, current: snapshot.current, candidate: stored.output.text,
    currentModel: cleanup?.model, currentHost: cleanup?.host, destination: stored.destination,
    issues: stored.output.issues, elapsedMs: stored.output.elapsedMs, promptVersion: stored.output.promptVersion,
    createdAt: stored.createdAt, canApply: !inUse && status === 'ready', canUndo: !inUse && activeMatches,
    reason, audioRevision: snapshot.audioRevision === baseline.audioRevision ? snapshot.audioRevision : null,
  };
}

export function saveCleanupPreview(
  baseline: CleanupPreviewEntry, destination: CleanupPreviewDestination, output: CleanupPreviewOutput,
): CleanupPreviewComparison {
  // If the entry was removed during generation, do not retain the missing entry's text.
  const current = readEntry(baseline.file);
  const stored = storedSchema.parse({
    version: 1, id: randomUUID(), baseline, destination,
    output: { ...output, text: readableParagraphs(output.text).join('\n\n') },
    createdAt: new Date().toISOString(),
  });
  if (!belongs(stored, current.snapshot)) {
    throw new CleanupPreviewStorageError(409, 'stale_preview', 'This recording changed during generation.');
  }
  const file = storagePath(current.snapshot.root, stored.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeEntryJson(file, JSON.stringify(stored, null, 2));
  return comparison(current, stored);
}

export function getCleanupPreview(file: string, id?: string): CleanupPreviewComparison | null {
  if (id && !idPattern.test(id)) throw new CleanupPreviewStorageError(400, 'invalid_preview', 'Choose a valid cleanup preview.');
  const current = readEntry(file);
  const found = findPreview(current.snapshot, id);
  const latest = found ? comparison(current, found.stored) : null;
  const activeId = current.json.cleanup?.versionId;
  if (id || latest?.status === 'ready' || !activeId || !idPattern.test(activeId) || activeId === latest?.id) return latest;
  const active = findPreview(current.snapshot, activeId);
  return active ? comparison(current, active.stored) : latest;
}

/** Only permanent Trash deletion removes stored copies of a recording's previews. */
export function purgeCleanupPreviewHistory(entryId: string, originalFile: string) {
  const targets: string[] = [];
  for (const root of [...new Set(allowedRoots())]) {
    const base = storagePath(root);
    if (!fs.existsSync(base)) continue;
    for (const name of fs.readdirSync(base)) {
      if (!name.endsWith('.json') || !idPattern.test(name.slice(0, -5))) continue;
      const id = name.slice(0, -5);
      const file = storagePath(root, id);
      const stored = manifest(file, id);
      if (!stored) continue;
      const previous = stored.baseline;
      if (previous.entryId ? previous.entryId === entryId : samePath(previous.file, originalFile)) targets.push(file);
    }
  }
  for (const file of targets) fs.unlinkSync(file);
}

function restoreCleanup(json: TranscriptionDocument, previous: Record<string, unknown>) {
  for (const key of cleanupFields) delete json[key];
  Object.assign(json, Object.fromEntries(cleanupFields.filter(key => Object.hasOwn(previous, key)).map(key => [key, previous[key]])));
}

function captureCleanup(json: TranscriptionDocument): Record<string, unknown> {
  return Object.fromEntries(cleanupFields.filter(key => Object.hasOwn(json, key)).map(key => [key, json[key]]));
}

function markCleanupState(file: string, json: TranscriptionDocument) {
  if (!activity.find(file)) return;
  const stage = json.cleanupError && !json.cleanupSkipped ? 'failed_cleanup'
    : json.mayDoError ? 'failed_maydos' : json.cleanedTranscription ? 'ready' : 'raw_only';
  activity.update(file, stage, { hasTranscript: true, error: stage === 'failed_cleanup' ? json.cleanupError : json.mayDoError });
}

async function changeCleanup(file: string, id: string, intent: 'apply' | 'undo'): Promise<CleanupPreviewComparison> {
  if (!idPattern.test(id)) throw new CleanupPreviewStorageError(400, 'invalid_preview', 'Choose a valid cleanup preview.');
  const entry = readEntry(file).snapshot;
  const busy = () => new CleanupPreviewStorageError(409, 'busy', 'This recording is being processed. Try again when it finishes.');
  if (working(entry.file)) throw busy();
  return withEntryOperation([entry.file], async () => {
    if (isWorkingStage(activity.find(entry.file)?.stage || 'ready')) throw busy();
    const current = readEntry(entry.file);
    const found = findPreview(current.snapshot, id);
    if (!found) throw new CleanupPreviewStorageError(404, 'preview_unavailable', 'This cleanup preview does not belong to the recording.');
    const { stored } = found;
    const view = comparison(current, stored, false);
    if ((intent === 'apply' && view.status === 'applied') || (intent === 'undo' && view.status === 'undone')) return view;
    if (intent === 'apply' ? !view.canApply : !view.canUndo) {
      throw new CleanupPreviewStorageError(409, 'stale_preview', view.reason || 'This version has already changed. Generate a new preview.');
    }
    const json = current.json;
    if (intent === 'apply') {
      const before = captureCleanup(json);
      applyCleanupProvenance(json, {
        text: stored.output.text, versionId: stored.id, ...stored.destination,
        promptVersion: stored.output.promptVersion,
      });
      delete json.cleanupError;
      delete json.cleanupSkipped;
      delete json.cleanupAttempts;
      ensurePlaybackCues(json);
      stored.receipt = { intent, before, appliedRevision: revision(json, current.snapshot.audioRevision) };
    } else {
      const receipt = stored.receipt!;
      restoreCleanup(json, receipt.before);
      receipt.intent = 'undo';
    }
    // Persist the narrow undo receipt first. The active version on the live
    // sidecar tells us whether the atomic swap completed after an interruption.
    writeEntryJson(found.file, JSON.stringify(stored, null, 2));
    if (fs.readFileSync(entry.file, 'utf8') !== current.bytes || audioRevisionFor(entry.file, json) !== current.snapshot.audioRevision) {
      throw new CleanupPreviewStorageError(409, 'stale_preview', 'The recording changed while saving. Its current version was kept.');
    }
    writeEntryJson(entry.file, JSON.stringify(json, null, 2));
    markCleanupState(entry.file, json);
    emitTranscription(null, entry.file);
    emitNotesIndex();
    return comparison(readEntry(entry.file), stored, false);
  });
}

export const applyCleanupPreview = (file: string, id: string) => changeCleanup(file, id, 'apply');
export const undoCleanupPreview = (file: string, id: string) => changeCleanup(file, id, 'undo');
