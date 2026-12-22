import fs from 'node:fs';
import path from 'node:path';
import type { TranscriptionDocument } from '../types/transcription.ts';
import { activity, isWorkingStage } from './activityLib.ts';
import { writeEntryJson } from './entryBundleLib.ts';
import { ensureEntryId } from './entryIdentityLib.ts';
import { assertEntryWritable } from './entryOperationLib.ts';
import { isSkippedWatchPath } from './fileSettleLib.ts';
import { getJournalIndex, indexSidecar } from './journalService.ts';
import { resolveAllowedPath } from './pathAllowLib.ts';

export type JournalLinkEntry = { file: string; relative: string; title: string; json: TranscriptionDocument };

export class JournalEntryLinkError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'JournalEntryLinkError';
    this.status = status;
  }
}

function journal() {
  const index = getJournalIndex();
  if (!index) throw new JournalEntryLinkError(503, 'The library is still loading. Try again shortly.');
  return index;
}

export function readJournalLinkEntry(file: string): JournalLinkEntry {
  if (!path.isAbsolute(file) || !/\.json$/i.test(file) || isSkippedWatchPath(file)) {
    throw new JournalEntryLinkError(400, 'Choose a recording from the library.');
  }
  const allowed = resolveAllowedPath(file);
  if (!allowed.ok) throw new JournalEntryLinkError(403, 'That recording is outside the journal library.');
  if (isSkippedWatchPath(allowed.path) || !/\.json$/i.test(allowed.path)) {
    throw new JournalEntryLinkError(404, 'This recording is no longer in the library.');
  }
  let json: TranscriptionDocument;
  try {
    json = JSON.parse(fs.readFileSync(allowed.path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new JournalEntryLinkError(404, 'This recording is no longer in the library.');
    }
    throw new JournalEntryLinkError(409, 'This recording is temporarily unreadable. Try again after syncing finishes.');
  }
  if (!json || typeof json !== 'object' || Array.isArray(json) || !(typeof json.text === 'string'
    || typeof json.cleanedTranscription === 'string' || Array.isArray(json.segments) || json.audioError)) {
    throw new JournalEntryLinkError(404, 'This file is not a recording transcript.');
  }
  const title = String(json.displayTitle || '').trim() || path.basename(allowed.path, path.extname(allowed.path));
  return { file: allowed.path, relative: allowed.relative, title: title.slice(0, 240), json };
}

function entryFiles(entryId: string) {
  const files = journal().entryFilesById(entryId);
  if (files.length > 1) throw new JournalEntryLinkError(409, 'Two recordings have this identity. Resolve the duplicate before linking.');
  return files;
}

export function findJournalLinkEntry(entryId: string, fallbackFile?: string) {
  const file = entryFiles(entryId)[0] || fallbackFile;
  if (!file) throw new JournalEntryLinkError(404, 'This recording is no longer in the library.');
  const entry = readJournalLinkEntry(file);
  if (entry.json.entryId !== entryId) {
    throw new JournalEntryLinkError(409, 'This recording changed. Reopen it before linking.');
  }
  return entry;
}

export function assertLegacyJournalLinkWritable(file: string) {
  try { assertEntryWritable(file); }
  catch { throw new JournalEntryLinkError(409, 'This recording is moving. Try again when it finishes.'); }
  if (isWorkingStage(activity.find(file)?.stage || 'ready')) {
    throw new JournalEntryLinkError(409, 'This recording is processing. Try again when it finishes.');
  }
}

/** Assign a stable identity only for an explicit link action. */
export function ensureLinkableEntryIdentity(entry: JournalLinkEntry): string {
  journal();
  // Re-read the sidecar before writing to avoid overwriting a newer transcript snapshot.
  const { file, json } = readJournalLinkEntry(entry.file);
  if (json.entryId !== entry.json.entryId) throw new JournalEntryLinkError(409, 'This recording changed. Reopen it before linking.');
  const existing = json.entryId;
  if (typeof existing === 'string' && existing.trim()) {
    if (existing.length > 128 || /\p{Cc}/u.test(existing)) throw new JournalEntryLinkError(409, 'This recording has an invalid identity.');
    const indexed = entryFiles(existing)[0];
    if (indexed && path.relative(indexed, file)) {
      throw new JournalEntryLinkError(409, 'Two recordings have this identity. Resolve the duplicate before linking.');
    }
    if (!indexed) indexSidecar(file);
  } else {
    assertLegacyJournalLinkWritable(file);
    ensureEntryId(json);
    writeEntryJson(file, JSON.stringify(json, null, 2));
    indexSidecar(file);
  }
  const [indexed] = entryFiles(json.entryId!);
  if (!indexed || path.relative(indexed, file)) {
    throw new JournalEntryLinkError(409, 'The recording has yet to appear in the library. Refresh and try again.');
  }
  return json.entryId!;
}
