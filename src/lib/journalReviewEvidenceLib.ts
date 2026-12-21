import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { JournalAnswerSource } from '../shared/journalAnswer.ts';
import type { JournalReviewOverview, JournalReviewRange } from '../shared/journalReview.ts';
import { JournalAnswerEvidenceError, readEvidenceEntry, revalidateAnswerSources } from './journalAnswerEvidenceLib.ts';
import { getJournalIndex } from './journalIndexLib.ts';
import { passageWindows } from './journalPassageLib.ts';
import { knownRecordingDay } from './journalQueryLib.ts';
import { passagesForSource, referenceForPassage } from './passageEvidenceLib.ts';
import { listReviewMoments } from './savedMomentLib.ts';

const MAX_SOURCES = 12;
const MAX_RECORDINGS = 12;
const DECISION_CUE = /\b(?:decided|agreed|approved|confirmed|chose|settled on|ruled out|going with|made the call|called off)\b/i;
const QUESTION_CUE = /\?|\b(?:unresolved|undecided|open question|wonder(?:ing)?|still (?:need to|don't know)|need to (?:ask|find out|figure out)|haven't decided)\b/i;

type EvidenceEntry = NonNullable<ReturnType<typeof readEvidenceEntry>>;

function journal() {
  const index = getJournalIndex();
  if (!index) throw new JournalAnswerEvidenceError('index_unavailable', 'The journal index is still loading. Try again shortly.');
  return index;
}

function recordingDay(entry: EvidenceEntry) {
  return knownRecordingDay(path.basename(entry.file), entry.json);
}

export function journalReviewOverview(range: JournalReviewRange): JournalReviewOverview {
  return { range, recordingCount: journal().reviewRecordingCount(range), ...listReviewMoments(range) };
}

export function reviewPassages(entry: EvidenceEntry) {
  const passages = passagesForSource(entry.json, 'original');
  const windows = passages.flatMap((passage, cueIndex) => (
    [...passageWindows(passage.text || '')].map(window => ({ ...window, cueIndex }))
  ));
  return { passages, windows };
}

type ReviewWindow = ReturnType<typeof reviewPassages>['windows'][number];

export function prioritizeReviewWindows(windows: ReviewWindow[]): ReviewWindow[] {
  const decisions = windows.filter(({ text }) => DECISION_CUE.test(text));
  const questions = windows.filter(({ text }) => QUESTION_CUE.test(text));
  // Look throughout a long recording. Reserve space for chronological context when cue words are sparse.
  const preferred = [decisions[0], questions[0], decisions.at(-1), questions.at(-1), windows.at(-1), windows[0], windows[Math.floor(windows.length / 2)]];
  return [...new Set([...preferred.filter((window): window is ReviewWindow => Boolean(window)), ...windows])];
}

export async function selectReviewEvidence(range: JournalReviewRange, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const index = journal();
  const recordingCount = index.reviewRecordingCount(range);
  const selected = index.reviewRecordingRows(range, recordingCount, MAX_RECORDINGS);
  const groups = [];
  for (const { file, day } of selected) {
    await nextTurn(undefined, { signal });
    const entry = readEvidenceEntry(file);
    if (entry && recordingDay(entry) === day) groups.push({ entry, day, ...reviewPassages(entry) });
  }
  const windowCount = groups.reduce((count, group) => count + group.windows.length, 0);
  const ordered = groups.map(group => ({
    ...group,
    windows: windowCount > MAX_SOURCES ? prioritizeReviewWindows(group.windows) : group.windows,
  }));
  const sources: JournalAnswerSource[] = [];
  // Share the passage budget across the selected recordings before taking additional windows from one.
  for (let rank = 0; sources.length < MAX_SOURCES && ordered.some(group => group.windows.length > rank); rank += 1) {
    for (const { day, entry, passages, windows } of ordered) {
      signal?.throwIfAborted();
      const window = windows[rank];
      if (!window) continue;
      const reference = referenceForPassage(entry.file, entry.json, 'original', window.cueIndex, window, passages);
      if (reference) sources.push({ id: '', file: entry.file, title: entry.title, day, reference });
      if (sources.length === MAX_SOURCES) break;
    }
  }
  sources.sort((a, b) => a.day.localeCompare(b.day) || a.file.localeCompare(b.file)
    || a.reference.cueIndex - b.reference.cueIndex || a.reference.from - b.reference.from);
  return {
    sources: sources.map((source, i) => ({ ...source, id: `S${i + 1}` })),
    recordingCount,
    narrowed: new Set(sources.map(source => source.file)).size < recordingCount || sources.length < windowCount,
  };
}

export function revalidateReviewSources(sources: JournalAnswerSource[]): JournalAnswerSource[] {
  return revalidateAnswerSources(sources, recordingDay);
}
