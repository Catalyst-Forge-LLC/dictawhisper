import { createHash } from 'node:crypto';
import type { PlaybackCue, TranscriptionDocument } from '../types/transcription.ts';
import type { PassageReference, PassageSource } from '../shared/passageReference.ts';
import { MAX_PASSAGE_QUOTE, passagesForSource, readablePassageProjection, sourceRevision } from './passageEvidenceLib.ts';
import { contentWords, flattenSegmentWords } from './alignLib.ts';

export const PASSAGE_CHUNK_VERSION = 'cue-window-v2';
const OVERLAP = 72;
const ALIGNMENT_COVERAGE = 0.75;

export type PassageLocator = Pick<PassageReference,
  'source' | 'cueIndex' | 'from' | 'to' | 'transcriptRevision' | 'quoteFingerprint'>;
export type SemanticChunk = { locator: PassageLocator; text: string };

function digest(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

/** Ignore tags, stars and other user edits that do not change reader passages. */
export function passageSourceFingerprint(json: TranscriptionDocument): string {
  return digest(JSON.stringify([
    PASSAGE_CHUNK_VERSION, json.audioError || '', json.text || '', json.cleanedTranscription || '',
    json.audioEnhancement?.versionId || '',
    ...(Array.isArray(json.segments) ? json.segments.map(cue => [
      cue?.text || '', cue?.start, cue?.end,
      ...(Array.isArray(cue?.words) ? cue.words.map(word => [word?.word, word?.start, word?.end]) : []),
    ]) : []),
    ...(json.transcriptCorrections?.length ? [['transcript-corrections-v1', json.transcriptCorrections]] : []),
  ]));
}

function splitPairAt(text: string, i: number): boolean {
  return /[\uDC00-\uDFFF]/.test(text[i] || '');
}

/**
 * Each vector represents the exact contiguous reader excerpt it names.
 * Long cues use overlapping windows, with no prefix cap on the note.
 */
export function* passageWindows(text: string): Generator<{ from: number; to: number; text: string }> {
  let offset = 0;
  while (offset < text.length) {
    let end = Math.min(text.length, offset + MAX_PASSAGE_QUOTE);
    if (end < text.length) {
      // Prefer a boundary around the end so a word is not split across windows.
      const floor = end - 40;
      while (end > floor && !/\s/u.test(text[end])) end -= 1;
      if (end === floor) end = Math.min(text.length, offset + MAX_PASSAGE_QUOTE);
    }
    if (splitPairAt(text, end)) end -= 1;
    const raw = text.slice(offset, end);
    const quote = raw.trim();
    if (quote) {
      const from = offset + raw.length - raw.trimStart().length;
      yield { text: quote, from, to: from + quote.length };
    }
    if (end >= text.length) return;
    let next = Math.max(offset + 1, end - OVERLAP);
    const ceiling = Math.min(end, next + 24);
    while (next < ceiling && !/\s/u.test(text[next - 1])) next += 1;
    if (splitPairAt(text, next)) next += 1;
    offset = next;
  }
}

function mostlyFragments(cues: PlaybackCue[]): boolean {
  const lengths = cues.flatMap(cue => {
    const text = typeof cue?.text === 'string' ? cue.text.trim() : '';
    return text ? [text.split(/\s+/).length] : [];
  });
  return lengths.length >= 6 && lengths.filter(n => n <= 7).length >= lengths.length * 2 / 3;
}

/** Accept cleaned context only when the current timed speech corroborates it. */
function alignedReadable(cues: PlaybackCue[], json: TranscriptionDocument): Set<number> {
  const words = flattenSegmentWords(json.segments).flatMap(({ word, start, end }) => {
    const [key] = contentWords(word);
    return key && Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end >= start ? [{ key, start, end }] : [];
  });
  const accepted = new Set<number>();
  let covered = 0;
  let rawIndex = 0;
  for (const [index, { start, end, text }] of cues.entries()) {
    if (start === null || end === null || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    while (rawIndex < words.length && words[rawIndex].start < start) rawIndex++;
    const rawStart = rawIndex;
    while (rawIndex < words.length && words[rawIndex].end <= end) rawIndex++;
    const rawEnd = rawIndex;
    const expected = contentWords(text);
    let cursor = rawStart;
    let matches = 0;
    for (const word of expected) {
      const lookahead = Math.min(rawEnd, cursor + 4);
      let found = cursor;
      while (found < lookahead && words[found].key !== word) found++;
      if (found < lookahead) {
        matches++;
        cursor = found + 1;
      }
    }
    if (matches >= 8 && matches >= Math.max(expected.length, rawEnd - rawStart) * ALIGNMENT_COVERAGE) {
      accepted.add(index);
      covered += matches;
    }
  }
  return covered >= words.length * ALIGNMENT_COVERAGE ? accepted : new Set();
}

function chunksForCues(cues: PlaybackCue[], source: PassageSource, indexes?: Set<number>): SemanticChunk[] {
  if (!cues.length || indexes?.size === 0) return [];
  const transcriptRevision = sourceRevision(cues, source);
  return cues.flatMap((cue, cueIndex) => {
    if (indexes && !indexes.has(cueIndex)) return [];
    return [...passageWindows(typeof cue?.text === 'string' ? cue.text : '')].map(({ text, from, to }) => ({
      text,
      locator: { source, cueIndex, from, to, transcriptRevision, quoteFingerprint: digest(text) },
    }));
  });
}

export function semanticChunksFor(json: TranscriptionDocument): SemanticChunk[] {
  if (json.audioError) return [];
  const original = passagesForSource(json, 'original');
  if (!original.some(cue => typeof cue?.text === 'string' && cue.text.trim())) {
    return chunksForCues(passagesForSource(json, 'readable'), 'readable');
  }
  const useAlignedReadable = Boolean(json.cleanedTranscription) && mostlyFragments(original);
  if (useAlignedReadable || json.transcriptCorrections?.length) {
    const { passages: readable, corrections } = readablePassageProjection(json);
    const indexes = useAlignedReadable ? alignedReadable(readable, json) : new Set<number>();
    for (const correction of corrections) {
      if (correction.state !== 'needs_review' && correction.cueIndex !== null) indexes.add(correction.cueIndex);
    }
    // Give genuinely aligned paragraphs priority on a tie. Keep every Original
    // cue so cleanup cannot hide omitted or altered details.
    return [
      ...chunksForCues(readable, 'readable', indexes),
      ...chunksForCues(original, 'original'),
    ];
  }
  return chunksForCues(original, 'original');
}
