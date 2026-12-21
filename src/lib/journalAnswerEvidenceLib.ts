import fs from 'node:fs';
import path from 'node:path';
import type { JournalAnswerScope, JournalAnswerSource, AnswerPassageSelector } from '../shared/journalAnswer.ts';
import type { PassageReference } from '../shared/passageReference.ts';
import type { TranscriptionDocument } from '../types/transcription.ts';
import { isSkippedWatchPath } from './fileSettleLib.ts';
import type { EntryPageOptions, IndexSearchHit } from './journalIndexLib.ts';
import { passageWindows, semanticChunksFor, type PassageLocator } from './journalPassageLib.ts';
import { getJournalIndex, searchJournalPage } from './journalService.ts';
import { MAX_PASSAGE_QUOTE, passagesForSource, referenceForPassage, resolvePassageReference } from './passageEvidenceLib.ts';
import { resolveAllowedPath } from './pathAllowLib.ts';

const MAX_SOURCES = 12;
const MAX_RESULT_RECORDINGS = 18;
const SHORT_RESULT_RECORDING = 4;

export type AnswerEvidenceScope = Extract<JournalAnswerScope, { kind: 'recording' }>
  | { kind: 'results'; search: EntryPageOptions };

type Evidence = { sources: JournalAnswerSource[]; entryCount: number; narrowed: boolean };
type Entry = Omit<JournalAnswerSource, 'id' | 'reference'> & { json: TranscriptionDocument };
type Candidate = { entry: Entry; locator: PassageLocator; rank: number; currentAudio?: string | null };
type EvidenceErrorCode = 'stale_sources' | 'recording_unavailable' | 'index_unavailable';

export class JournalAnswerEvidenceError extends Error {
  readonly code: EvidenceErrorCode;
  constructor(code: EvidenceErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function readEvidenceEntry(file: string): Entry | null {
  if (!path.isAbsolute(file) || !/\.json$/i.test(file) || isSkippedWatchPath(file)) return null;
  const index = getJournalIndex();
  const indexedFile = path.resolve(file);
  const metadata = index?.passageEntry(indexedFile);
  if (!metadata) return null;
  const allowed = resolveAllowedPath(indexedFile);
  if (!allowed.ok || isSkippedWatchPath(allowed.path)) return null;
  try {
    const before = fs.statSync(allowed.path);
    if (!before.isFile() || before.mtimeMs !== metadata.mtime) return null;
    const json = JSON.parse(fs.readFileSync(allowed.path, 'utf8')) as TranscriptionDocument;
    const after = fs.statSync(allowed.path);
    if (before.mtimeMs !== after.mtimeMs || before.size !== after.size
      || !json || typeof json !== 'object' || Array.isArray(json) || json.audioError
      || (json.entryId || '') !== metadata.entryId) return null;
    const basename = metadata.basename.replace(/\.json$/i, '');
    const filenameDate = /^\d{4}-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?(?![-\d])/.exec(basename)?.[0];
    const day = /^\d{4}-\d{2}-\d{2}$/.test(json.recordedDate || '') ? json.recordedDate! : filenameDate || '';
    const title = (metadata.title.trim() || basename).slice(0, 160);
    return { file: indexedFile, title, day, json };
  } catch {
    // A move, watcher update, or partially synced sidecar can race evidence selection.
    return null;
  }
}

function makeSource(entry: Entry, reference: PassageReference, id: string): JournalAnswerSource {
  return { id, file: entry.file, title: entry.title, day: entry.day, reference };
}

function locatorKey(reference: PassageLocator): string {
  return `${reference.source}:${reference.cueIndex}:${reference.from}:${reference.to}`;
}

function resolveSelection(entry: Entry, selector: AnswerPassageSelector) {
  if (selector.quoteFingerprint !== undefined) {
    const current = resolvePassageReference(entry.file, entry.json, selector);
    return current?.audioRevision === selector.audioRevision ? current : null;
  }
  const current = referenceForPassage(entry.file, entry.json, selector.source, selector.cueIndex);
  return current?.transcriptRevision === selector.transcriptRevision ? current : null;
}

function selectedEvidence(entry: Entry, requested: AnswerPassageSelector[], question: string): Evidence {
  const terms = queryWords(question);
  const selected = requested.map(selector => {
    const current = resolveSelection(entry, selector);
    if (!current) throw new JournalAnswerEvidenceError('stale_sources', 'A selected passage changed. Reopen the recording and select it again.');
    if (selector.quoteFingerprint !== undefined) return [() => current];
    const passages = passagesForSource(entry.json, selector.source);
    const cue = passages[selector.cueIndex];
    if (cue.text.length <= MAX_PASSAGE_QUOTE) return [() => current];
    // A checked cue can span several excerpts. Prefer a window related to the
    // question and retain the selected cue's actual reader offsets.
    const windows = [...passageWindows(cue.text)]
      .map(window => ({ window, rank: scoreWords(window.text, terms) }))
      .sort((a, b) => b.rank - a.rank)
      .slice(0, MAX_SOURCES);
    return windows.map(({ window }) => () => referenceForPassage(
      entry.file, entry.json, selector.source, selector.cueIndex, window, passages,
    ));
  });
  const unique = new Map<string, PassageReference>();
  for (let rank = 0; unique.size < MAX_SOURCES && selected.some(group => rank < group.length); rank += 1) {
    for (const group of selected) {
      const current = group[rank]?.();
      if (current) unique.set(locatorKey(current), current);
      if (unique.size === MAX_SOURCES) break;
    }
  }
  const sources = [...unique.values()].slice(0, MAX_SOURCES).map((reference, i) => makeSource(entry, reference, `S${i + 1}`));
  return { sources, entryCount: 1, narrowed: true };
}

const QUESTION_WORDS = new Set(
  'a about am an and are as at be been by can could did do does for from had has have how i in is it me my of on or our said say says should so than that the their them then there these they this those to us was we were what when where which who why will with would you your'
    .split(' '),
);

function words(text: string): Set<string> {
  return new Set(text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) || []);
}

function queryWords(query: string): string[] {
  return [...words(query)].filter(word => !QUESTION_WORDS.has(word));
}

function scoreWords(text: string, terms: string[]): number {
  const present = words(text);
  return terms.reduce((score, term) => score + Number(present.has(term)), 0);
}

function hintedPassage(entry: Entry, hit: IndexSearchHit | undefined, rank: number): Candidate[] {
  if (hit?.evidence?.kind !== 'passage') return [];
  const reference = hit.evidence.reference;
  return [{ entry, locator: reference, rank, currentAudio: reference.audioRevision }];
}

function chooseCandidates(
  entry: Entry,
  chunks: ReturnType<typeof semanticChunksFor>,
  terms: string[],
  resultHit: IndexSearchHit | undefined,
  questionHit: IndexSearchHit | undefined,
  shortLimit: number,
): Candidate[] {
  const phraseMatches = chunks.map(({ text, locator }) => ({
    entry, locator, rank: scoreWords(text, terms),
  }));
  const short = chunks.length <= shortLimit;
  const strong = phraseMatches.filter(candidate => candidate.rank > 0);
  const hints = [
    ...hintedPassage(entry, questionHit, 2),
    ...hintedPassage(entry, resultHit, 1),
  ];
  if (short) return [...strong.sort((a, b) => b.rank - a.rank), ...hints, ...phraseMatches];

  // A short matching cue can need its preceding or following sentence for context.
  // Include those real cues only when the transcript contains a relevant lead.
  const leads = [...strong, ...hints].sort((a, b) => b.rank - a.rank).slice(0, 3);
  const neighbors = phraseMatches.filter(({ locator }) => leads.some(({ locator: lead }) =>
    locator.source === lead.source && Math.abs(locator.cueIndex - lead.cueIndex) === 1));
  return [...strong, ...hints, ...neighbors].sort((a, b) => b.rank - a.rank);
}

function uniqueCandidates(candidates: Candidate[]): Candidate[] {
  const accepted: Candidate[] = [];
  const positions = new Map<string, PassageLocator[]>();
  for (const candidate of candidates) {
    const { locator } = candidate;
    const key = `${locator.source}:${locator.cueIndex}`;
    const current = positions.get(key) || [];
    if (current.some(other => other.from < locator.to && locator.from < other.to)) continue;
    current.push(locator);
    positions.set(key, current);
    accepted.push(candidate);
  }
  return accepted;
}

/** Capture a bounded corpus on the server. Client text is never a source passage. */
export async function selectAnswerEvidence(
  scope: AnswerEvidenceScope,
  question: string,
  signal?: AbortSignal,
): Promise<Evidence> {
  signal?.throwIfAborted();
  if (!getJournalIndex()) throw new JournalAnswerEvidenceError('index_unavailable', 'The journal index is still loading. Try again shortly.');

  let entries: Entry[];
  let entryCount: number;
  let narrowed = false;
  const resultHits = new Map<string, IndexSearchHit>();
  if (scope.kind === 'recording') {
    const entry = readEvidenceEntry(scope.file);
    if (!entry) throw new JournalAnswerEvidenceError('recording_unavailable', 'This recording is unavailable. Reopen it after the library updates.');
    if (scope.passages) return selectedEvidence(entry, scope.passages, question);
    entries = [entry];
    entryCount = 1;
  } else {
    const result = await searchJournalPage({ ...scope.search, cursor: undefined, limit: MAX_RESULT_RECORDINGS }, signal);
    entries = result.items.flatMap(hit => {
      const entry = readEvidenceEntry(hit.jsonFile);
      if (!entry || (hit.entryId || '') !== (entry.json.entryId || '')) return [];
      resultHits.set(entry.file, hit);
      return [entry];
    });
    entryCount = result.total;
    narrowed = result.countKind === 'ranked' || result.hasMore || entries.length < result.total;
  }
  const shortLimit = scope.kind === 'recording' ? MAX_SOURCES : SHORT_RESULT_RECORDING;
  const chunks = entries.map(entry => semanticChunksFor(entry.json));
  const large = entries.filter((_, i) => chunks[i].length > shortLimit);
  const questionHits = new Map<string, IndexSearchHit>();
  if (large.length && !(scope.kind === 'results' && scope.search.mode === 'lex')) {
    // Question retrieval cannot widen the captured result set, including during fallback.
    const result = await searchJournalPage({
      query: question, entryFiles: large.map(entry => entry.file), limit: large.length,
      sort: 'relevance',
    }, signal);
    for (const hit of result.items) questionHits.set(hit.jsonFile, hit);
  }

  const terms = queryWords(question);
  const ranked = entries.map((entry, i) => uniqueCandidates(chooseCandidates(
    entry, chunks[i], terms, resultHits.get(entry.file), questionHits.get(entry.file), shortLimit,
  )));
  const sources: JournalAnswerSource[] = [];
  // Take the best source from each recording before filling with additional context.
  for (let rank = 0; sources.length < MAX_SOURCES && ranked.some(list => rank < list.length); rank += 1) {
    signal?.throwIfAborted();
    for (const list of ranked) {
      const selected = list[rank];
      if (!selected) continue;
      const { entry, locator, currentAudio } = selected;
      const reference = resolvePassageReference(entry.file, entry.json, locator);
      if (!reference || (currentAudio !== undefined && reference.audioRevision !== currentAudio)) continue;
      sources.push(makeSource(entry, reference, `S${sources.length + 1}`));
      if (sources.length === MAX_SOURCES) break;
    }
  }
  narrowed ||= sources.length < chunks.reduce((count, note) => count + note.length, 0);
  return { sources, entryCount, narrowed };
}

/** Re-read the cited excerpts and their audio revisions after model generation. */
export function revalidateAnswerSources(sources: JournalAnswerSource[], recordingDay = (entry: Entry): string | null => entry.day): JournalAnswerSource[] {
  const entries = new Map<string, Entry | null>();
  return sources.flatMap(source => {
    if (!entries.has(source.file)) entries.set(source.file, readEvidenceEntry(source.file));
    const entry = entries.get(source.file);
    if (!entry || recordingDay(entry) !== source.day) return [];
    const reference = resolvePassageReference(entry.file, entry.json, source.reference);
    return reference && reference.audioRevision === source.reference.audioRevision
      ? [{ ...makeSource(entry, reference, source.id), day: source.day }]
      : [];
  });
}
