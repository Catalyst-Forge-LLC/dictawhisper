import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { FOLLOW_UP_SUBJECT_LIMIT, type FollowUpLink } from '../shared/followUp.ts';
import { savedMomentIdPattern } from '../shared/savedMomentState.ts';
import type { TranscriptionDocument } from '../types/transcription.ts';
import { activity, isWorkingStage } from './activityLib.ts';
import { listTrash, writeEntryJson } from './entryBundleLib.ts';
import { ensureEntryId } from './entryIdentityLib.ts';
import { assertEntryWritable } from './entryOperationLib.ts';
import { isSkippedWatchPath } from './fileSettleLib.ts';
import { getJournalIndex, indexSidecar } from './journalService.ts';
import { resolveAllowedPath } from './pathAllowLib.ts';
import { openMoment } from './savedMomentLib.ts';

const stableId = z.string().min(1).max(128).refine(value => Boolean(value.trim()));
const momentId = z.string().regex(savedMomentIdPattern);
const target = z.object({ entryId: stableId, momentId: momentId.optional() });
const intent = z.object({
  file: z.string().min(1).max(4096).optional(),
  entryId: stableId.optional(),
  momentId: momentId.optional(),
  subject: z.string().trim().max(FOLLOW_UP_SUBJECT_LIMIT).optional(),
}).strict().refine(value => Boolean(value.file || value.entryId) && (!value.momentId || Boolean(value.entryId)));

type Entry = { file: string; title: string; json: TranscriptionDocument };
export type FollowUpTarget = {
  state: 'current' | 'stale' | 'unavailable';
  file?: string;
  title?: string;
  moment?: ReturnType<typeof openMoment>;
  reason?: string;
};

export class FollowUpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'FollowUpError';
    this.status = status;
  }
}

function readSource(file: string): Entry {
  const missing = () => new FollowUpError(404, 'The earlier recording is no longer in the library.');
  const allowed = resolveAllowedPath(file);
  if (!allowed.ok || !/\.json$/i.test(file) || isSkippedWatchPath(file) || isSkippedWatchPath(allowed.path)) throw missing();
  let json: TranscriptionDocument;
  try {
    json = JSON.parse(fs.readFileSync(allowed.path, 'utf8')) as TranscriptionDocument;
  } catch {
    throw missing();
  }
  if (!json || typeof json !== 'object' || Array.isArray(json) || !(typeof json.text === 'string'
    || typeof json.cleanedTranscription === 'string' || Array.isArray(json.segments))) throw missing();
  const title = String(json.displayTitle || '').trim() || path.basename(allowed.path, path.extname(allowed.path));
  return { file: allowed.path, title, json };
}

function sourceById(entryId: string, fallbackFile?: string) {
  const index = getJournalIndex();
  if (!index) throw new FollowUpError(503, 'The library is still loading. Try the link again shortly.');
  const matches = index.entryFilesById(entryId);
  if (matches.length > 1) throw new FollowUpError(409, 'Two recordings have this source identity. Resolve the duplicate before opening this link.');
  const file = matches[0] || fallbackFile;
  if (!file) throw new FollowUpError(404, 'The earlier recording is no longer in the library.');
  const source = readSource(file);
  if (source.json.entryId !== entryId) throw new FollowUpError(404, 'The earlier recording is no longer at this location.');
  return source;
}

/** Called only while submitting an explicitly linked capture. */
export function prepareFollowUpUpload(value: unknown): FollowUpLink | undefined {
  if (value === undefined) return undefined;
  let parsed: z.SafeParseReturnType<unknown, z.infer<typeof intent>>;
  try {
    parsed = intent.safeParse(typeof value === 'string' && value.length <= 8192 ? JSON.parse(value) : null);
  } catch {
    throw new FollowUpError(400, 'Choose an earlier recording or saved moment for this follow-up.');
  }
  if (!parsed.success) throw new FollowUpError(400, 'Choose an earlier recording or saved moment and use a subject up to 160 characters.');
  const { entryId, file, momentId, subject } = parsed.data;
  const source = entryId ? sourceById(entryId, file) : readSource(file!);
  if (momentId) {
    try {
      openMoment({ entryId: source.json.entryId, id: momentId });
    } catch {
      throw new FollowUpError(409, 'The saved moment is unavailable. Reopen the recording to link the whole entry instead.');
    }
  }
  const existingId = source.json.entryId;
  if (typeof existingId === 'string' && existingId.trim()) {
    if (!stableId.safeParse(existingId).success) throw new FollowUpError(409, 'The earlier recording has an invalid entry identity.');
    const indexed = getJournalIndex()?.entryFilesById(existingId) || [];
    if (indexed.length > 1 || indexed.some(file => path.relative(file, source.file) !== '')) {
      throw new FollowUpError(409, 'Two recordings have this source identity. Resolve the duplicate before linking it.');
    }
    if (!indexed.length) indexSidecar(source.file);
  } else {
    try {
      assertEntryWritable(source.file);
    } catch {
      throw new FollowUpError(409, 'The earlier recording is moving. Try saving this follow-up after the move finishes.');
    }
    if (isWorkingStage(activity.find(source.file)?.stage || 'ready')) {
      throw new FollowUpError(409, 'The earlier recording is processing. Try saving this follow-up after it finishes.');
    }
    ensureEntryId(source.json);
    writeEntryJson(source.file, JSON.stringify(source.json, null, 2));
    indexSidecar(source.file);
  }
  return { entryId: source.json.entryId!, momentId, subject: subject?.replace(/\s+/g, ' ') || undefined };
}

export function resolveFollowUpTarget(value: unknown): FollowUpTarget {
  const parsed = target.safeParse(value);
  if (!parsed.success) throw new FollowUpError(400, 'Choose an earlier recording to open.');
  const { entryId, momentId } = parsed.data;
  let source: Entry;
  try {
    source = sourceById(entryId);
  } catch (error) {
    if (!(error instanceof FollowUpError)) throw error;
    if (error.status === 404) {
      let trashed = false;
      try { trashed = listTrash().some(item => item.entryId === entryId); } catch { /* Missing source remains explainable. */ }
      if (trashed) return { state: 'unavailable', reason: 'The earlier recording is in Trash. Restore it to open this link.' };
    }
    return { state: 'unavailable', reason: error.message };
  }
  const { file, title } = source;
  if (!momentId) return { state: 'current', file, title };
  let moment: ReturnType<typeof openMoment>;
  try {
    moment = openMoment({ entryId, id: momentId });
  } catch {
    return { state: 'stale', file, title, reason: 'The saved moment is gone. You can still open the earlier recording.' };
  }
  if (moment.stale) {
    return { state: 'stale', file, title, moment, reason: 'The saved passage or its audio changed. You can still open the earlier recording.' };
  }
  return { state: 'current', file, title, moment };
}

/** Install capture metadata once, so a retry also respects a later human rename. */
export function applyFollowUpCaptureMetadata(document: TranscriptionDocument, file: string) {
  if (document.followUp) return;
  const link = activity.find(file)?.followUp;
  if (!link) return;
  document.followUp = link;
  if (link.subject && !document.displayTitle?.trim()) document.displayTitle = link.subject;
}
