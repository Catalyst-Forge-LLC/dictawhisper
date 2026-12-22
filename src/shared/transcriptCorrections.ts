import type { PlaybackCue } from '../types/transcription.ts';
import type { PassageSource } from './passageReference.ts';

export const MAX_TRANSCRIPT_CORRECTION_TEXT = 12_000;
export const MAX_TRANSCRIPT_CORRECTIONS = 200;
const CONTEXT_SIZE = 64;
const MATCH_CONTEXT = 32;
const TIMING_TOLERANCE_SECONDS = 2;
const WORD = /[\p{L}\p{M}\p{N}\p{Pc}]/u;

type ConfirmedCorrectionPlacement = {
  cueIndex: number;
  text: string;
  replacement: string;
  previous: string | null;
  next: string | null;
};

export type TranscriptCorrection = {
  id: string;
  source: PassageSource;
  before: string;
  after: string;
  prefix: string;
  suffix: string;
  start: number | null;
  end: number | null;
  createdAt: string;
  placement?: ConfirmedCorrectionPlacement;
};

export type TranscriptCorrectionReapplyUndo = {
  revision: string;
  index: number;
  previous: TranscriptCorrection;
};

export type TranscriptCorrectionState = {
  id: string;
  state: 'applied' | 'present' | 'needs_review';
  cueIndex: number | null;
};

function finiteTime(value: number | null): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function word(value: string | undefined) { return Boolean(value && WORD.test(value)); }

function wordCut(text: string[], at: number) { return word(text[at - 1]) && word(text[at]); }

function pointAt(text: string, at: number) {
  const point = text.codePointAt(at);
  return point === undefined ? undefined : String.fromCodePoint(point);
}

function beforePoint(text: string, at: number) {
  const last = text.charCodeAt(at - 1);
  return at > 1 && last >= 0xdc00 && last <= 0xdfff ? text.slice(at - 2, at) : text[at - 1];
}

/** Capture the changed wording and its nearest unchanged context. */
export function buildTranscriptCorrection(source: PassageSource, cue: PlaybackCue, replacement: string): Omit<TranscriptCorrection, 'id' | 'createdAt'> | null {
  const original = cue.text.trim();
  const edited = replacement.trim();
  if (!original || canonical(original) === canonical(edited) || original.length > MAX_TRANSCRIPT_CORRECTION_TEXT || edited.length > MAX_TRANSCRIPT_CORRECTION_TEXT) return null;

  const before = [...original];
  const after = [...edited];
  let prefix = 0;
  while (prefix < Math.min(before.length, after.length) && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < Math.min(before.length, after.length) - prefix && before.at(-suffix - 1) === after.at(-suffix - 1)) suffix++;

  // Keep full words, including names whose correction changes only one letter.
  while (prefix > 0 && (wordCut(before, prefix) || wordCut(after, prefix))) prefix--;
  while (suffix > 0 && (wordCut(before, before.length - suffix) || wordCut(after, after.length - suffix))) suffix--;

  // An insertion or deletion needs surrounding words as an anchor.
  if (!before.slice(prefix, before.length - suffix).join('').trim() || !after.slice(prefix, after.length - suffix).join('').trim()) {
    if (prefix) {
      prefix--;
      while (prefix && !word(before[prefix])) prefix--;
      while (prefix && wordCut(before, prefix)) prefix--;
    } else if (suffix) {
      suffix--;
      while (suffix && !word(before[before.length - suffix - 1])) suffix--;
      while (suffix && wordCut(before, before.length - suffix)) suffix--;
    }
  }

  return {
    source,
    before: before.slice(prefix, before.length - suffix).join(''),
    after: after.slice(prefix, after.length - suffix).join(''),
    prefix: before.slice(Math.max(0, prefix - CONTEXT_SIZE), prefix).join(''),
    suffix: before.slice(before.length - suffix, before.length - suffix + CONTEXT_SIZE).join(''),
    start: finiteTime(cue.start), end: typeof cue.end === 'number' && cue.end >= (cue.start ?? 0) ? finiteTime(cue.end) : null,
  };
}

type Span = { index: number; from: number; to: number };
type CueView = { text: string; spans: Span[] };
type Match = { start: number; end: number; first: Span; last: Span; score: number };

function canonical(text: string) { return text.replace(/\s+/gu, ' '); }

function adjacentContext(cue: PlaybackCue | undefined, preceding: boolean) {
  if (!cue || typeof cue.text !== 'string') return null;
  const text = cue.text.trim();
  return JSON.stringify([finiteTime(cue.start), finiteTime(cue.end), preceding ? text.slice(-CONTEXT_SIZE) : text.slice(0, CONTEXT_SIZE)]);
}

/** Preserve the user's exact placement while the reviewed cue and surrounding context still match. */
export function confirmedCorrectionPlacement(passages: PlaybackCue[], cueIndex: number, replacement: string): ConfirmedCorrectionPlacement {
  return {
    cueIndex, text: passages[cueIndex].text, replacement,
    previous: adjacentContext(passages[cueIndex - 1], true), next: adjacentContext(passages[cueIndex + 1], false),
  };
}

/** Join neighboring cues with the same normalized separator as within a cue. */
function readableView(passages: PlaybackCue[]): CueView {
  const parts: string[] = [];
  const spans: Span[] = [];
  let next = 0;
  for (const [index, cue] of passages.entries()) {
    const text = canonical(String(cue?.text || '').trim());
    if (!text) continue;
    spans.push({ index, from: next, to: next + text.length });
    parts.push(text);
    next += text.length + 1;
  }
  return { text: parts.join(' '), spans };
}

/** Convert a display match back to the source cue's UTF-16 offset. */
function rawOffset(text: string, offset: number) {
  let raw = text.length - text.trimStart().length;
  const trimmed = text.trim();
  let at = 0;
  for (const { 0: part } of trimmed.matchAll(/\s+|\S+/gu)) {
    const width = /\s/u.test(part[0]) ? 1 : part.length;
    if (offset < at + width) return raw + offset - at;
    at += width;
    raw += part.length;
  }
  return raw;
}

function location(spans: Span[], offset: number): Span | undefined {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid].to < offset) lo = mid + 1;
    else hi = mid;
  }
  return spans[lo];
}

function timeRelation(correction: TranscriptCorrection, first: PlaybackCue, last: PlaybackCue) {
  const start = finiteTime(correction.start);
  const end = finiteTime(correction.end) ?? start;
  if (start === null || end === null) return 'unknown';
  const firstTime = finiteTime(first.start);
  const lastTime = finiteTime(last.end) ?? finiteTime(last.start);
  const tolerance = TIMING_TOLERANCE_SECONDS;
  if (firstTime !== null && firstTime > end + tolerance) return 'outside';
  if (finiteTime(last.end) !== null && lastTime !== null && lastTime < start - tolerance) return 'outside';
  if (firstTime !== null && lastTime !== null && firstTime <= end + tolerance && lastTime >= start - tolerance) return 'near';
  return 'unknown';
}

function distinctPhrase(text: string) { return text.trim().length >= 24 && text.trim().split(/\s+/u).length >= 3; }

function locate(view: CueView, passages: PlaybackCue[], correction: TranscriptCorrection, pattern: string) {
  if (!pattern.trim()) return { match: null, tied: false };
  const prefix = canonical(correction.prefix).slice(-MATCH_CONTEXT);
  const suffix = canonical(correction.suffix).slice(0, MATCH_CONTEXT);
  let strongest: Match | null = null;
  let tied = false;
  for (let start = view.text.indexOf(pattern); start >= 0; start = view.text.indexOf(pattern, start + 1)) {
    const end = start + pattern.length;
    if (word(pointAt(pattern, 0)) && word(beforePoint(view.text, start))) continue;
    if (word(beforePoint(pattern, pattern.length)) && word(pointAt(view.text, end))) continue;
    const first = location(view.spans, start);
    const last = location(view.spans, end);
    if (!first || !last || last.index < first.index) continue;
    const time = timeRelation(correction, passages[first.index], passages[last.index]);
    if (time === 'outside') continue;

    const prefixMatch = prefix.trim().length >= 3 && view.text.slice(start - prefix.length, start) === prefix;
    const suffixMatch = suffix.trim().length >= 3 && view.text.slice(end, end + suffix.length) === suffix;
    const wholeCue = !prefix && !suffix && first.index === last.index && start === first.from && end === last.to;
    const duration = (passages[last.index].end ?? passages[last.index].start ?? 0) - (passages[first.index].start ?? 0);
    const earlierDuration = (correction.end ?? correction.start ?? 0) - (correction.start ?? 0);
    const localTiming = time === 'near' && duration <= Math.max(12, earlierDuration + 2 * TIMING_TOLERANCE_SECONDS);
    if (!localTiming && !prefixMatch && !suffixMatch && !wholeCue && !distinctPhrase(pattern)) continue;
    // Surrounding words distinguish repeated names within the same timestamp.
    const score = Number(prefixMatch) * 2 + Number(suffixMatch) * 2 + Number(time === 'near');
    if (!strongest || score > strongest.score) {
      strongest = { start, end, first, last, score };
      tied = false;
    } else if (score === strongest.score) tied = true;
  }
  return { match: strongest, tied };
}

function applyMatch(passages: PlaybackCue[], match: Match, after: string) {
  const { first, last, start, end } = match;
  const before = passages[first.index];
  const tail = passages[last.index];
  const headText = before.text.slice(0, rawOffset(before.text, start - first.from));
  const tailText = tail.text.slice(rawOffset(tail.text, end - last.from));
  if (first.index === last.index) {
    passages[first.index] = { ...before, text: headText + after + tailText };
  } else {
    passages[first.index] = { ...before, text: headText + after };
    for (let index = first.index + 1; index < last.index; index++) passages[index] = { ...passages[index], text: '' };
    passages[last.index] = { ...tail, text: tailText };
  }
}

function usableCorrection(value: TranscriptCorrection) {
  return value && typeof value.id === 'string' && typeof value.before === 'string' && typeof value.after === 'string'
    && typeof value.prefix === 'string' && typeof value.suffix === 'string';
}

function covers(outer: Match, inner: Match) {
  return outer.start <= inner.start && outer.end >= inner.end && outer.score >= inner.score;
}

function applyConfirmedPlacement(view: CueView, passages: PlaybackCue[], correction: TranscriptCorrection): number | null {
  const placement = correction.placement;
  if (!placement || !Number.isSafeInteger(placement.cueIndex) || placement.cueIndex < 0
    || typeof placement.replacement !== 'string' || !placement.replacement.trim()
    || placement.replacement.length > MAX_TRANSCRIPT_CORRECTION_TEXT) return null;
  const { cueIndex } = placement;
  const index = view.spans[cueIndex]?.index;
  if (index === undefined) return null;
  const cue = passages[index];
  const previous = passages[view.spans[cueIndex - 1]?.index ?? -1];
  const next = passages[view.spans[cueIndex + 1]?.index ?? -1];
  if (cue.text !== placement.text || finiteTime(cue.start) !== correction.start || finiteTime(cue.end) !== correction.end
    || adjacentContext(previous, true) !== placement.previous || adjacentContext(next, false) !== placement.next) return null;
  passages[index] = { ...cue, text: placement.replacement };
  return index;
}

/** Project human edits in order, with no mutation of the model's saved passages. */
export function projectTranscriptCorrections(base: PlaybackCue[], saved?: TranscriptCorrection[]) {
  const corrections: TranscriptCorrectionState[] = [];
  if (!Array.isArray(saved) || !saved.length) return { passages: base, corrections };
  const passages = [...base];
  let view = readableView(passages);
  for (const correction of saved) {
    if (!usableCorrection(correction)) continue;
    const placed = applyConfirmedPlacement(view, passages, correction);
    if (placed !== null) {
      view = readableView(passages);
      corrections.push({ id: correction.id, state: 'applied', cueIndex: placed });
      continue;
    }
    const original = locate(view, passages, correction, canonical(correction.before));
    const corrected = locate(view, passages, correction, canonical(correction.after));
    const before = original.match;
    const after = corrected.match;
    if (after && !corrected.tied && (!before || after.score > before.score || (!original.tied && covers(after, before)))) {
      corrections.push({ id: correction.id, state: 'present', cueIndex: after.first.index });
    } else if (before && !original.tied && (!after || before.score > after.score || (!corrected.tied && covers(before, after)))) {
      applyMatch(passages, before, correction.after);
      view = readableView(passages);
      corrections.push({ id: correction.id, state: 'applied', cueIndex: before.first.index });
    } else {
      corrections.push({ id: correction.id, state: 'needs_review', cueIndex: null });
    }
  }
  const indices = new Map<number, number>();
  const current = passages.filter((cue, index) => {
    if (!cue?.text?.trim()) return false;
    indices.set(index, indices.size);
    return true;
  });
  return { passages: current, corrections: corrections.map(correction => ({
    ...correction, cueIndex: correction.cueIndex === null ? null : indices.get(correction.cueIndex) ?? null,
  })) };
}
