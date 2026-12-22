import { randomUUID } from 'node:crypto';
import z from 'zod';
import { transcriptCorrectionProjection } from '../shared/passageReference.ts';
import {
  buildTranscriptCorrection, MAX_TRANSCRIPT_CORRECTIONS, MAX_TRANSCRIPT_CORRECTION_TEXT, type TranscriptCorrection,
} from '../shared/transcriptCorrections.ts';
import { ensurePlaybackCues } from './alignLib.ts';
import { writeEntryJson } from './entryBundleLib.ts';
import { ensureEntryId } from './entryIdentityLib.ts';
import { entryOperationPending } from './entryOperationLib.ts';
import { readJournalLinkEntry, type JournalLinkEntry } from './journalEntryLinkLib.ts';
import { mayDoExtractionState } from './mayDoLib.ts';
import { audioRevisionFor, passageRevisionsFor, passagesForSource, sourceRevision } from './passageEvidenceLib.ts';
import { emitTranscription } from './transcriptionLib.ts';

const requestBase = z.object({ file: z.string().min(1).max(4096), expectedRevision: z.string().max(128) });
const saveRequest = requestBase.extend({
  source: z.enum(['readable', 'original']),
  cueIndex: z.number().int().nonnegative(),
  transcriptRevision: z.string().regex(/^[a-f0-9]{64}$/),
  audioRevision: z.string().regex(/^[a-f0-9]{64}$/).nullable().optional(),
  replacement: z.string().trim().min(1).max(MAX_TRANSCRIPT_CORRECTION_TEXT),
}).strict();
const removeRequest = requestBase.extend({ id: z.string().uuid() }).strict();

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

function writeCorrections(entry: JournalLinkEntry, rows: TranscriptCorrection[], correction: TranscriptCorrection | null) {
  const revision = randomUUID();
  const { file, json } = entry;
  ensureEntryId(json);
  json.transcriptCorrections = rows;
  json.transcriptCorrectionsRevision = revision;
  ensurePlaybackCues(json);
  const passageContext = passageRevisionsFor(file, json);
  const { corrections } = transcriptCorrectionProjection(json);
  writeEntryJson(file, JSON.stringify(json, null, 2));
  emitTranscription(null, file);
  return {
    note: { jsonFile: file, transcriptionJson: { ...json, mayDoState: mayDoExtractionState(json) }, passageContext },
    corrections, correction, revision,
  };
}

export function saveTranscriptCorrection(input: unknown) {
  const parsed = saveRequest.safeParse(input);
  if (!parsed.success) {
    throw new TranscriptCorrectionError(400, 'invalid_correction', 'Choose a passage and enter the corrected words.');
  }
  const { file, source, cueIndex, transcriptRevision, audioRevision, replacement, expectedRevision } = parsed.data;
  const { entry, corrections } = openForCorrection(file, expectedRevision);
  const passages = passagesForSource(entry.json, source);
  const cue = passages[cueIndex];
  if (!cue || sourceRevision(passages, source) !== transcriptRevision
    || (audioRevision !== undefined && audioRevisionFor(entry.file, entry.json) !== audioRevision)) {
    throw new TranscriptCorrectionError(409, 'stale_passage', 'This passage or its audio changed. Reopen the recording before saving.');
  }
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
