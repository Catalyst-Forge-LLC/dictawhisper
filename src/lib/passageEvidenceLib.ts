import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PlaybackCue, TranscriptionDocument } from '../types/transcription.ts';
import {
  displayedTranscriptPassages, transcriptCorrectionProjection, type PassageReference, type PassageRevisions, type PassageSource,
} from '../shared/passageReference.ts';
import { ensurePlaybackCues } from './alignLib.ts';
import { findAudioForSidecar } from './audioLib.ts';
import { resolveAllowedPath } from './pathAllowLib.ts';

export const MAX_PASSAGE_QUOTE = 360;
const CONTEXT_SIZE = 48;

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function readablePassageProjection(json: TranscriptionDocument) {
  // /note regenerates word alignment before the reader displays a saved entry.
  // Align the model text before projecting corrections, without rewriting a sidecar in search.
  const aligned = { ...json };
  ensurePlaybackCues(aligned);
  return transcriptCorrectionProjection(aligned);
}

export function passagesForSource(json: TranscriptionDocument, source: PassageSource): PlaybackCue[] {
  if (source === 'original') return displayedTranscriptPassages(json, true);
  if (!String(json.cleanedTranscription || '').trim() && !json.transcriptCorrections?.length) return [];
  return readablePassageProjection(json).passages;
}

export function readableSearchContent(json: TranscriptionDocument): { readable: string; pending: { id: string; text: string }[] } {
  const cleaned = String(json.cleanedTranscription || '').trim();
  if (!json.transcriptCorrections?.length) return { readable: cleaned, pending: [] };
  const projection = readablePassageProjection(json);
  const review = new Set(projection.corrections.filter(row => row.state === 'needs_review').map(row => row.id));
  const pending = json.transcriptCorrections.flatMap(row => {
    const text = row && review.has(row.id) && row.after.trim();
    return text ? [{ id: row.id, text }] : [];
  });
  const readable = projection.corrections.some(row => row.state !== 'needs_review')
    ? projection.passages.map(passage => typeof passage.text === 'string' ? passage.text.trim() : '').filter(Boolean).join('\n\n')
    : cleaned;
  return { readable, pending };
}

function timingValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function sourceRevision(passages: PlaybackCue[], source: PassageSource): string {
  return hash(JSON.stringify([
    'passages-v1', source,
    ...passages.map(cue => [cue.text || '', timingValue(cue.start), timingValue(cue.end)]),
  ]));
}

export function audioRevisionFor(file: string, json: TranscriptionDocument): string | null {
  if (json.audioError) return null;
  const audio = findAudioForSidecar(file, json);
  if (!audio) return null;
  const allowed = resolveAllowedPath(audio);
  if (!allowed.ok) return null;
  try {
    const stat = fs.statSync(allowed.path);
    if (!stat.isFile() || stat.size <= 0) return null;
    // Path-independent and cheap to obtain in search. Includes the chosen
    // enhancement's revision so missing enhanced audio cannot select an older file.
    return hash(JSON.stringify([
      path.extname(audio).toLowerCase(), stat.size, Math.floor(stat.mtimeMs), json.audioEnhancement?.versionId || '',
    ]));
  } catch {
    return null;
  }
}

export function passageRevisionsFor(file: string, json: TranscriptionDocument): PassageRevisions {
  const original = passagesForSource(json, 'original');
  const readable = passagesForSource(json, 'readable');
  return {
    original: sourceRevision(original, 'original'),
    readable: readable.length ? sourceRevision(readable, 'readable') : null,
    audioRevision: audioRevisionFor(file, json),
  };
}

/** Keep the exact matched span in a bounded contiguous excerpt. */
export function passageQuoteRange(text: string, start = 0, end = 0): { from: number; to: number } {
  if (text.length <= MAX_PASSAGE_QUOTE && start <= CONTEXT_SIZE) return { from: 0, to: text.length };
  const from = Math.max(0, end - MAX_PASSAGE_QUOTE, start - CONTEXT_SIZE);
  const to = Math.min(text.length, from + MAX_PASSAGE_QUOTE);
  // A source excerpt should never display half of a Unicode surrogate pair.
  const splitPair = (at: number) => /[\uDC00-\uDFFF]/.test(text[at] || '');
  return { from: from + Number(splitPair(from)), to: to - Number(splitPair(to)) };
}

export function referenceForPassage(
  file: string, json: TranscriptionDocument, source: PassageSource, cueIndex: number,
  range?: { from: number; to: number },
  passages = passagesForSource(json, source),
): PassageReference | null {
  if (!Number.isSafeInteger(cueIndex) || cueIndex < 0) return null;
  const passage = passages[cueIndex];
  if (!passage || typeof passage.text !== 'string') return null;
  const { from, to } = range ?? passageQuoteRange(passage.text);
  if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)
    || from < 0 || to <= from || to > passage.text.length || to - from > MAX_PASSAGE_QUOTE) return null;
  const quote = passage.text.slice(from, to);
  if (!quote.trim()) return null;
  const audioRevision = audioRevisionFor(file, json);
  const start = audioRevision ? timingValue(passage.start) : null;
  const end = start === null ? null : timingValue(passage.end);
  const asr = json.asr ?? json.asrExperiment;
  const estimated = source === 'readable' || asr?.engine === 'bark-pro' || /estimate|approx/i.test(asr?.timing || '');
  return {
    entryId: json.entryId || undefined,
    source, transcriptRevision: sourceRevision(passages, source), cueIndex, from, to, quote,
    quoteFingerprint: hash(quote),
    start, end: end !== null && start !== null && end > start ? end : null,
    timing: start === null ? 'unavailable' : estimated ? 'estimated' : 'exact',
    audioRevision,
  };
}

/** Re-read the quote and cue from the current sidecar. Callers compare audio revisions before playing. */
export function resolvePassageReference(
  file: string, json: TranscriptionDocument,
  reference: Pick<PassageReference, 'source' | 'cueIndex' | 'from' | 'to' | 'transcriptRevision' | 'quoteFingerprint' | 'entryId'>,
): PassageReference | null {
  if (!reference || !['original', 'readable'].includes(reference.source)) return null;
  if (reference.entryId && reference.entryId !== json.entryId) return null;
  const current = referenceForPassage(file, json, reference.source, reference.cueIndex, reference);
  return current && current.transcriptRevision === reference.transcriptRevision
    && current.quoteFingerprint === reference.quoteFingerprint ? current : null;
}
