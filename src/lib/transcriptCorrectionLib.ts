import { randomUUID } from 'node:crypto';
import z from 'zod';
import { transcriptCorrectionProjection, type PassageSource } from '../shared/passageReference.ts';
import {
  buildTranscriptCorrection, confirmedCorrectionPlacement, MAX_TRANSCRIPT_CORRECTIONS, MAX_TRANSCRIPT_CORRECTION_TEXT,
  type TranscriptCorrection, type TranscriptCorrectionReapplyUndo,
} from '../shared/transcriptCorrections.ts';
import { ensurePlaybackCues } from './alignLib.ts';
import { writeEntryJson } from './entryBundleLib.ts';
import { ensureEntryId } from './entryIdentityLib.ts';
import { entryOperationPending } from './entryOperationLib.ts';
import { readJournalLinkEntry, type JournalLinkEntry } from './journalEntryLinkLib.ts';
import { mayDoExtractionState } from './mayDoLib.ts';
import { audioRevisionFor, passageRevisionsFor, passagesForSource, readablePassageProjection, sourceRevision } from './passageEvidenceLib.ts';
import { emitTranscription } from './transcriptionLib.ts';

const requestBase = z.object({ file: z.string().min(1).max(4096), expectedRevision: z.string().max(128) });
const editPassage = {
  cueIndex: z.number().int().nonnegative(),
  transcriptRevision: z.string().regex(/^[a-f0-9]{64}$/),
  audioRevision: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  replacement: z.string().trim().min(1).max(MAX_TRANSCRIPT_CORRECTION_TEXT),
};
const saveRequest = requestBase.extend({
  ...editPassage,
  source: z.enum(['readable', 'original']),
  audioRevision: editPassage.audioRevision.optional(),
}).strict();
const removeRequest = requestBase.extend({ id: z.string().uuid() }).strict();
const reapplyRequest = removeRequest.extend(editPassage).strict();

export class TranscriptCorrectionError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'TranscriptCorrectionError';
    this.status = status;
    this.code = code;
  }
}

function openForCorrection(file: string, expectedRevision: string) {
  const entry = readJournalLinkEntry(file);
  if (entryOperationPending(entry.file)) {
    throw new TranscriptCorrectionError(409, 'entry_busy', 'This recording is being updated. Try again when it finishes.');
  }
  const { transcriptCorrections, transcriptCorrectionsRevision } = entry.json;
  if (transcriptCorrections !== undefined && !Array.isArray(transcriptCorrections)) {
    throw new TranscriptCorrectionError(409, 'corrections_unreadable', 'The saved corrections could not be read. The recording was kept.');
  }
  if ((transcriptCorrectionsRevision ?? '') !== expectedRevision) {
    throw new TranscriptCorrectionError(409, 'stale_corrections', 'The saved corrections changed. Reopen the recording before editing.');
  }
  return { entry, corrections: transcriptCorrections ?? [] };
}

function writeCorrections(entry: JournalLinkEntry, rows: TranscriptCorrection[], correction: TranscriptCorrection | null,
  undo?: Omit<TranscriptCorrectionReapplyUndo, 'revision'>) {
  const revision = randomUUID();
  const { file, json } = entry;
  ensureEntryId(json);
  json.transcriptCorrections = rows;
  json.transcriptCorrectionsRevision = revision;
  if (undo) json.transcriptCorrectionReapplyUndo = { ...undo, revision };
  else delete json.transcriptCorrectionReapplyUndo;
  ensurePlaybackCues(json);
  const passageContext = passageRevisionsFor(file, json);
  const { corrections } = transcriptCorrectionProjection(json);
  writeEntryJson(file, JSON.stringify(json, null, 2));
  emitTranscription(null, file);
  return {
    note: { jsonFile: file, transcriptionJson: { ...json, mayDoState: mayDoExtractionState(json) }, passageContext },
    corrections, correction, revision, canUndoReapply: Boolean(undo),
  };
}

function verifyPassage(entry: JournalLinkEntry, source: PassageSource,
  { cueIndex, transcriptRevision, audioRevision }: { cueIndex: number; transcriptRevision: string; audioRevision?: string | null },
  passages = passagesForSource(entry.json, source)) {
  const cue = passages[cueIndex];
  if (!cue || sourceRevision(passages, source) !== transcriptRevision
    || (audioRevision !== undefined && audioRevisionFor(entry.file, entry.json) !== audioRevision)) {
    throw new TranscriptCorrectionError(409, 'stale_passage', 'This passage or its audio changed. Reopen the recording before saving.');
  }
  return cue;
}

export function saveTranscriptCorrection(input: unknown) {
  const parsed = saveRequest.safeParse(input);
  if (!parsed.success) {
    throw new TranscriptCorrectionError(400, 'invalid_correction', 'Choose a passage and enter the corrected words.');
  }
  const { file, source, replacement, expectedRevision } = parsed.data;
  const { entry, corrections } = openForCorrection(file, expectedRevision);
  const cue = verifyPassage(entry, source, parsed.data);
  if (corrections.length >= MAX_TRANSCRIPT_CORRECTIONS) {
    throw new TranscriptCorrectionError(409, 'correction_limit', 'This recording has reached its correction limit.');
  }
  const edit = buildTranscriptCorrection(source, cue, replacement);
  if (!edit) {
    throw new TranscriptCorrectionError(400, 'invalid_correction', 'Change the passage text to save a correction.');
  }
  const correction = { ...edit, id: randomUUID(), createdAt: new Date().toISOString() };
  return writeCorrections(entry, [...corrections, correction], correction);
}

export function removeTranscriptCorrection(input: unknown) {
  const parsed = removeRequest.safeParse(input);
  if (!parsed.success) {
    throw new TranscriptCorrectionError(400, 'invalid_correction', 'Choose a saved transcript correction.');
  }
  const { file, id, expectedRevision } = parsed.data;
  const { entry, corrections } = openForCorrection(file, expectedRevision);
  const kept = corrections.filter(row => row?.id !== id);
  if (kept.length === corrections.length) {
    throw new TranscriptCorrectionError(404, 'correction_missing', 'This correction is no longer saved.');
  }
  return writeCorrections(entry, kept, null);
}

export function reapplyTranscriptCorrection(input: unknown) {
  const parsed = reapplyRequest.safeParse(input);
  if (!parsed.success) throw new TranscriptCorrectionError(400, 'invalid_correction', 'Choose a passage and enter the corrected words.');
  const { file, id, cueIndex, replacement, expectedRevision } = parsed.data;
  const { entry, corrections } = openForCorrection(file, expectedRevision);
  const index = corrections.findIndex(row => row?.id === id);
  if (index < 0) throw new TranscriptCorrectionError(404, 'correction_missing', 'This correction is no longer saved.');
  const current = readablePassageProjection(entry.json);
  const cue = verifyPassage(entry, 'readable', parsed.data, current.passages);
  if (current.corrections.find(row => row.id === id)?.state !== 'needs_review') {
    throw new TranscriptCorrectionError(409, 'correction_not_pending', 'This correction no longer needs review. Reopen the recording to see its current location.');
  }

  const edit = buildTranscriptCorrection('readable', cue, replacement);
  if (!edit) throw new TranscriptCorrectionError(400, 'invalid_correction', 'Change the passage text to reapply the correction.');
  const previous = corrections[index];
  const correction: TranscriptCorrection = { ...edit, id, createdAt: previous.createdAt,
    placement: confirmedCorrectionPlacement(current.passages, cueIndex, replacement) };
  // The selected text may include newer human edits. Apply this revision after them.
  const next = corrections.filter((_, i) => i !== index).concat(correction);
  const projected = readablePassageProjection({ ...entry.json, transcriptCorrections: next });
  const placement = projected.corrections.find(row => row.id === id);
  const unchangedOtherPassages = current.passages.length === projected.passages.length && current.passages.every((part, i) => {
    const next = projected.passages[i];
    return next.start === part.start && next.end === part.end && next.text === (i === cueIndex ? replacement : part.text);
  });
  if (!unchangedOtherPassages || placement?.state !== 'applied' || placement.cueIndex !== cueIndex) {
    throw new TranscriptCorrectionError(409, 'correction_ambiguous', 'The edit could not be placed exactly. Review the passage and try again.');
  }
  return writeCorrections(entry, next, correction, { index, previous });
}

export function undoReappliedTranscriptCorrection(input: unknown) {
  const parsed = removeRequest.safeParse(input);
  if (!parsed.success) throw new TranscriptCorrectionError(400, 'invalid_correction', 'Choose a saved transcript correction.');
  const { file, id, expectedRevision } = parsed.data;
  const { entry, corrections } = openForCorrection(file, expectedRevision);
  const undo = entry.json.transcriptCorrectionReapplyUndo;
  const at = corrections.findIndex(row => row?.id === id);
  if (at < 0 || undo?.revision !== expectedRevision || undo.previous?.id !== id
    || !Number.isSafeInteger(undo.index) || undo.index < 0 || undo.index >= corrections.length) {
    throw new TranscriptCorrectionError(409, 'stale_corrections', 'The correction changed since it was reapplied. Reopen the recording before editing again.');
  }
  const restored = corrections.filter((_, index) => index !== at);
  restored.splice(undo.index, 0, undo.previous);
  return writeCorrections(entry, restored, undo.previous);
}
