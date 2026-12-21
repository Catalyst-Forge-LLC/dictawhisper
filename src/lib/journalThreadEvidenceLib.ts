import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import type { JournalAnswerSource } from '../shared/journalAnswer.ts';
import type { JournalThreadChangeScope } from '../shared/journalThreadChanges.ts';
import type { PassageReference } from '../shared/passageReference.ts';
import { validSavedMoments, type SavedMoment } from '../shared/savedMomentState.ts';
import { JournalAnswerEvidenceError, readEvidenceEntry } from './journalAnswerEvidenceLib.ts';
import { getJournalIndex } from './journalIndexLib.ts';
import { knownRecordingDay } from './journalQueryLib.ts';
import { prioritizeReviewWindows, reviewPassages } from './journalReviewEvidenceLib.ts';
import { JournalThreadError, readJournalThreadSelection } from './journalThreadLib.ts';
import { referenceForPassage, resolvePassageReference } from './passageEvidenceLib.ts';

const MAX_SOURCES = 12;
const CHANGE_CUE = /\b(?:changed (?:my|our) mind|resolved|ruled out|reversed|settled|switched|instead|worked out)\b/i;

type ThreadMember = ReturnType<typeof readJournalThreadSelection>['items'][number];
type EvidenceEntry = NonNullable<ReturnType<typeof readEvidenceEntry>>;
type Candidate = { itemId: string; reference: () => PassageReference | null };
type EvidenceGroup = { entry: EvidenceEntry; day: string; candidates: Candidate[]; passageCount: number };

function groupMembers(items: ThreadMember[]) {
  const group = new Map<string, ThreadMember[]>();
  for (const item of items) {
    const members = group.get(item.entryId);
    if (members) members.push(item);
    else group.set(item.entryId, [item]);
  }
  return group;
}

function recordingDay(entry: EvidenceEntry) {
  return knownRecordingDay(path.basename(entry.file), entry.json);
}

function momentReference(entry: EvidenceEntry, moment: SavedMoment) {
  const current = resolvePassageReference(entry.file, entry.json, moment.reference);
  if (!current) return null;
  const saved = moment.reference;
  if (saved.audioRevision && saved.audioRevision === current.audioRevision && saved.start !== null) {
    return { ...current, start: saved.start, end: saved.end, timing: saved.timing };
  }
  return { ...current, start: null, end: null, timing: 'unavailable' as const };
}

function selectedMoments(entry: EvidenceEntry) {
  return new Map(validSavedMoments(entry.json.savedMoments)
    .filter(moment => moment.reference.entryId === entry.json.entryId)
    .map(moment => [moment.id, moment]));
}

function prepareGroup(entry: EvidenceEntry, day: string, members: ThreadMember[]): EvidenceGroup {
  const moments = selectedMoments(entry);
  const bookmarked: Candidate[] = [];
  for (const { id, momentId } of members) {
    if (!momentId) continue;
    const moment = moments.get(momentId);
    const reference = moment && momentReference(entry, moment);
    if (reference) bookmarked.push({ itemId: id, reference: () => reference });
    if (bookmarked.length === MAX_SOURCES) break;
  }
  const recording = members.find(member => !member.momentId);
  if (!recording) return { entry, day, candidates: bookmarked, passageCount: bookmarked.length };
  const { passages, windows } = reviewPassages(entry);
  const ranked = prioritizeReviewWindows(windows);
  const changes = windows.filter(window => CHANGE_CUE.test(window.text));
  const latestChange = changes.at(-1);
  const prioritized = latestChange ? [...new Set([latestChange, ranked[0], changes[0], ...ranked])] : ranked;
  const excerpts = prioritized.slice(0, MAX_SOURCES).map(window => ({
    itemId: recording.id,
    reference: () => referenceForPassage(entry.file, entry.json, 'original', window.cueIndex, window, passages),
  }));
  return { entry, day, candidates: [...bookmarked, ...excerpts], passageCount: bookmarked.length + windows.length };
}

function sampleAcrossTimeline<T>(rows: T[]): T[] {
  if (rows.length <= MAX_SOURCES) return rows;
  const positions = new Set(Array.from({ length: MAX_SOURCES }, (_, index) =>
    Math.round(index * (rows.length - 1) / (MAX_SOURCES - 1))));
  return [...[...positions].map(position => rows[position]), ...rows.filter((_row, index) => !positions.has(index))];
}

function locationKey(file: string, reference: PassageReference) {
  return JSON.stringify([file, reference.source, reference.cueIndex, reference.from, reference.to]);
}

/** Build a bounded before/after sample using only the selected thread membership. */
export async function selectThreadChangeEvidence(scope: JournalThreadChangeScope, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const selection = readJournalThreadSelection(scope);
  const index = getJournalIndex();
  if (!index) throw new JournalAnswerEvidenceError('index_unavailable', 'The journal index is still loading. Try again shortly.');
  let undatedItemCount = 0;
  const dated = [...groupMembers(selection.items)].flatMap(([entryId, members]) => {
    const files = index.entryFilesById(entryId);
    if (files.length !== 1) return [];
    const file = files[0];
    const metadata = index.passageEntry(file);
    if (!metadata) return [];
    if (!metadata.recordingDay) {
      undatedItemCount += members.length;
      return [];
    }
    return [{ entryId, file, day: metadata.recordingDay, members }];
  }).sort((a, b) => a.day.localeCompare(b.day) || a.file.localeCompare(b.file));

  const groups: EvidenceGroup[] = [];
  const days = new Set<string>();
  if (dated.length > 1 && dated[0].day !== dated.at(-1)!.day) {
    for (const { entryId, file, day, members } of sampleAcrossTimeline(dated)) {
      // Reserve the last slot for evidence on a different day if every other usable member shares one day.
      if (groups.length === MAX_SOURCES - 1 && days.size === 1 && days.has(day)) continue;
      await nextTurn(undefined, { signal });
      const entry = readEvidenceEntry(file);
      if (!entry || entry.json.entryId !== entryId || recordingDay(entry) !== day) continue;
      const batch = prepareGroup(entry, day, members);
      if (!batch.candidates.length) continue;
      groups.push(batch);
      days.add(day);
      if (groups.length === MAX_SOURCES) break;
    }
  }

  const sources = new Map<string, JournalAnswerSource>();
  const reviewedItems = new Set<string>();
  if (days.size > 1) {
    // Take one passage from each selected recording before spending the remaining budget.
    for (let rank = 0; sources.size < MAX_SOURCES && groups.some(group => group.candidates.length > rank); rank += 1) {
      for (const { entry, day, candidates } of groups) {
        signal?.throwIfAborted();
        const candidate = candidates[rank];
        const reference = candidate?.reference();
        if (!reference) continue;
        reviewedItems.add(candidate.itemId);
        const key = locationKey(entry.file, reference);
        if (!sources.has(key)) sources.set(key, { id: '', file: entry.file, title: entry.title, day, reference });
        if (sources.size === MAX_SOURCES) break;
      }
    }
  }
  const ordered = [...sources.values()].sort((a, b) => a.day.localeCompare(b.day) || a.file.localeCompare(b.file)
    || (a.reference.start ?? Infinity) - (b.reference.start ?? Infinity)
    || a.reference.cueIndex - b.reference.cueIndex || a.reference.from - b.reference.from);
  return {
    threadTitle: selection.title,
    itemCount: selection.items.length,
    reviewedItemCount: reviewedItems.size,
    reviewedRecordingCount: new Set(ordered.map(source => source.file)).size,
    undatedItemCount,
    narrowed: reviewedItems.size < selection.items.length || sources.size < groups.reduce((sum, group) => sum + group.passageCount, 0),
    sources: ordered.map((source, index) => ({ ...source, id: `S${index + 1}` })),
  };
}

function matchesSource(expected: PassageReference, current: PassageReference | null) {
  return current && expected.source === current.source && expected.cueIndex === current.cueIndex
    && expected.from === current.from && expected.to === current.to && expected.transcriptRevision === current.transcriptRevision
    && expected.quote === current.quote && expected.quoteFingerprint === current.quoteFingerprint
    && expected.audioRevision === current.audioRevision && expected.start === current.start
    && expected.end === current.end && expected.timing === current.timing;
}

/** Recheck every supplied source and its allowed scope after model work. */
export function revalidateThreadChangeEvidence(scope: JournalThreadChangeScope, sources: JournalAnswerSource[]): boolean {
  let selection;
  try { selection = readJournalThreadSelection(scope); }
  catch (error) {
    if (error instanceof JournalThreadError) return false;
    throw error;
  }
  const index = getJournalIndex();
  if (!index) return false;
  const groups = groupMembers(selection.items);
  const entries = new Map<string, EvidenceEntry | null>();
  return sources.every(source => {
    const entryId = source.reference.entryId;
    const members = entryId && groups.get(entryId);
    if (!entryId || !members) return false;
    if (!entries.has(source.file)) {
      const files = index.entryFilesById(entryId);
      entries.set(source.file, files.length === 1 && files[0] === source.file ? readEvidenceEntry(source.file) : null);
    }
    const entry = entries.get(source.file);
    if (!entry || entry.json.entryId !== entryId || recordingDay(entry) !== source.day) return false;
    if (source.reference.source === 'original' && members.some(member => !member.momentId)
      && matchesSource(source.reference, resolvePassageReference(entry.file, entry.json, source.reference))) return true;
    const moments = selectedMoments(entry);
    return members.some(({ momentId }) => {
      const moment = momentId && moments.get(momentId);
      return moment && moment.reference.quoteFingerprint === source.reference.quoteFingerprint
        && matchesSource(source.reference, momentReference(entry, moment));
    });
  });
}
