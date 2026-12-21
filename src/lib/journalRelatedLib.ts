import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import z from 'zod';
import { config } from '../config.ts';
import type { RelatedDismissal, RelatedRecording } from '../shared/journalRelated.ts';
import type { PassageReference } from '../shared/passageReference.ts';
import { readEvidenceEntry } from './journalAnswerEvidenceLib.ts';
import { ensureLinkableEntryIdentity, readJournalLinkEntry } from './journalEntryLinkLib.ts';
import { getJournalIndex } from './journalIndexLib.ts';
import { knownRecordingDay } from './journalQueryLib.ts';
import { passageQuoteRange, passagesForSource, referenceForPassage } from './passageEvidenceLib.ts';
import { openMoment, SavedMomentError } from './savedMomentLib.ts';

const SUGGESTION_LIMIT = 5;
const RECORDINGS_TO_CHECK = 24;
const PHRASE_LIMIT = 48;
const DISMISSAL_LIMIT = 5_000;
const COMMON_WORDS = new Set(
  ('about above across after again almost alone along already also although always another answer anything anyway away back because before being below between both bring called came can cannot come coming could days does doing done down during each else enough even every everything exactly feel find first focus following forward from getting give going gone good got great have having hear help here high home hour indeed inside just keep kind know last later leave left less life like little long look looked looking made many matter maybe mean might minute more most move much must name near need never next note nothing now often once only onto open other ours outside over part people place point pretty probably put rather read ready really recording remember right said same saying says second seem seen show since some somebody someone something sometimes sounds start started still stop stuff such sure take talk talking tell than that their them then there these they thing things think this those though thought three through time today together tomorrow took toward tried true turn under until upon user used using very want wanted week well went were what when where whether which while whole will with without words work working would year yesterday your yours').split(' '),
);

type EvidenceEntry = NonNullable<ReturnType<typeof readEvidenceEntry>>;
type Phrase = { key: string; text: string; score: number };
type PhraseMatch = { phrase: Phrase; from: number; to: number };

const entryIdSchema = z.string().min(1).max(128).refine(id => Boolean(id.trim()));
const fileSchema = z.string().min(1).max(4096);
const dismissalSchema = z.object({ sourceId: entryIdSchema, relatedId: entryIdSchema }).strict()
  .refine(({ sourceId, relatedId }) => sourceId !== relatedId);
const changeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('dismiss'), file: fileSchema, relatedFile: fileSchema }).strict(),
  z.object({ action: z.literal('restore'), dismissal: dismissalSchema }).strict(),
]);
const storeSchema = z.object({ version: z.literal(1), items: z.array(dismissalSchema).max(DISMISSAL_LIMIT) });

export class JournalRelatedError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'JournalRelatedError';
    this.status = status;
  }
}

function journal() {
  const index = getJournalIndex();
  if (!index) throw new JournalRelatedError(503, 'The journal index is still loading. Try again shortly.');
  return index;
}

function dismissalPath() {
  return path.join(path.dirname(config.journal.index), '.dictawhisper', 'related-dismissals.json');
}

function readDismissals(): RelatedDismissal[] {
  try {
    return storeSchema.parse(JSON.parse(fs.readFileSync(dismissalPath(), 'utf8'))).items;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new JournalRelatedError(500, 'Hidden suggestions could not be read. The saved list was kept.');
  }
}

function writeDismissals(items: RelatedDismissal[]) {
  const file = dismissalPath();
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, items }) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, file);
  } catch {
    throw new JournalRelatedError(500, 'Could not save hidden suggestions. Try again after checking journal storage.');
  } finally {
    try { fs.unlinkSync(temporary); } catch { /* The temporary file is normally gone after replacement. */ }
  }
}

function sameDismissal(a: RelatedDismissal, b: RelatedDismissal) {
  return a.sourceId === b.sourceId && a.relatedId === b.relatedId;
}

/** Assign stable recording IDs only after an explicit hide request. */
export function updateRelatedDismissal(input: unknown) {
  const parsed = changeSchema.safeParse(input);
  if (!parsed.success) throw new JournalRelatedError(400, 'Choose a related recording to hide or restore.');
  const change = parsed.data;
  const items = readDismissals();
  if (change.action === 'restore') {
    const remaining = items.filter(item => !sameDismissal(item, change.dismissal));
    if (remaining.length !== items.length) writeDismissals(remaining);
    return { restored: true };
  }
  journal();
  const source = readJournalLinkEntry(change.file);
  const related = readJournalLinkEntry(change.relatedFile);
  if (!path.relative(source.file, related.file) || (source.json.entryId && source.json.entryId === related.json.entryId)) {
    throw new JournalRelatedError(400, 'A recording cannot be related to itself.');
  }
  const known = items.find(item => item.sourceId === source.json.entryId && item.relatedId === related.json.entryId);
  if (known) return { dismissal: known };
  if (items.length >= DISMISSAL_LIMIT) throw new JournalRelatedError(409, 'The journal has reached its limit for hidden suggestions.');
  const dismissal = { sourceId: ensureLinkableEntryIdentity(source), relatedId: ensureLinkableEntryIdentity(related) };
  writeDismissals([...items, dismissal]);
  return { dismissal };
}

function* phraseSpans(text: string): Generator<PhraseMatch> {
  let previous: { key: string; from: number; to: number } | undefined;
  for (const match of text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
    const first = previous;
    const last = { key: match[0].normalize('NFKC').toLowerCase(), from: match.index!, to: match.index! + match[0].length };
    if (last.key.length < 3 || last.key.length > 24 || COMMON_WORDS.has(last.key) || !/\p{L}/u.test(last.key)) {
      previous = undefined;
      continue;
    }
    previous = last;
    if (!first || first.key === last.key || !/^[\p{Zs}\u002d\u2010\u2011]+$/u.test(text.slice(first.to, last.from))) continue;
    const score = Math.min(first.key.length, 10) + Math.min(last.key.length, 10);
    yield { phrase: { key: `${first.key} ${last.key}`, text: text.slice(first.from, last.to), score }, from: first.from, to: last.to };
  }
}

function spaced<T>(values: T[], limit: number): T[] {
  if (values.length <= limit) return values;
  return Array.from({ length: limit }, (_, i) => values[Math.round(i * (values.length - 1) / (limit - 1))]);
}

function relatedPhrases(entry: EvidenceEntry) {
  const groups = spaced(passagesForSource(entry.json, 'original'), 24).flatMap(({ text }) => {
    if (typeof text !== 'string' || !text.trim()) return [];
    const excerpts = text.length <= 1600 ? [text] : [text.slice(0, 1200),
      text.slice(Math.floor(text.length / 2) - 600, Math.floor(text.length / 2) + 600), text.slice(-1200)];
    return excerpts.map(excerpt => [...new Map([...phraseSpans(excerpt)].map(({ phrase }) => [phrase.key, phrase])).values()]
      .sort((a, b) => b.score - a.score));
  });
  const phrases = new Map<string, Phrase>();
  for (let i = 0; phrases.size < PHRASE_LIMIT && groups.some(group => group.length > i); i += 1) {
    for (const group of groups) {
      const phrase = group[i];
      if (phrase) phrases.set(phrase.key, phrase);
      if (phrases.size === PHRASE_LIMIT) break;
    }
  }
  return phrases;
}

function relatedExcerpt(entry: EvidenceEntry, phrases: Map<string, Phrase>) {
  const passages = passagesForSource(entry.json, 'original');
  let best: { match: PhraseMatch; cueIndex: number } | undefined;
  for (const [cueIndex, passage] of passages.entries()) {
    if (typeof passage.text !== 'string') continue;
    for (const match of phraseSpans(passage.text)) {
      const phrase = phrases.get(match.phrase.key);
      if (phrase && (!best || match.phrase.score > best.match.phrase.score)) best = { match, cueIndex };
    }
  }
  if (!best) return null;
  const { cueIndex, match } = best;
  const reference = referenceForPassage(entry.file, entry.json, 'original', cueIndex,
    passageQuoteRange(passages[cueIndex].text, match.from, match.to), passages);
  return reference && { reference, reason: `Both recordings mention “${match.phrase.text}”.` };
}

function linkedExcerpt(entry: EvidenceEntry, momentId?: string): PassageReference | null {
  if (momentId && entry.json.entryId) {
    try {
      const moment = openMoment({ entryId: entry.json.entryId, id: momentId });
      if (moment.reference && !moment.stale) return moment.reference;
    } catch (error) {
      if (!(error instanceof SavedMomentError)) throw error;
    }
  }
  const passages = passagesForSource(entry.json, 'original');
  const first = passages.findIndex(passage => typeof passage.text === 'string' && passage.text.trim());
  return referenceForPassage(entry.file, entry.json, 'original', first, undefined, passages);
}

export function relatedRecordings(input: unknown): { items: RelatedRecording[] } {
  const parsed = fileSchema.safeParse(input);
  if (!parsed.success) throw new JournalRelatedError(400, 'Choose a recording to find related recordings.');
  const index = journal();
  const source = readEvidenceEntry(parsed.data);
  if (!source) throw new JournalRelatedError(404, 'This recording is unavailable. Reopen it after the library updates.');
  const sourceId = source.json.entryId;
  if (sourceId && index.entryFilesById(sourceId).length !== 1) {
    throw new JournalRelatedError(409, 'Two recordings share this identity. Resolve the duplicate to find related recordings.');
  }
  const dismissed = new Set(readDismissals().filter(item => item.sourceId === sourceId).map(item => item.relatedId));
  const seen = new Set([source.file]);
  const items: RelatedRecording[] = [];
  const eligible = (file: string) => {
    if (items.length >= SUGGESTION_LIMIT || seen.has(file)) return null;
    seen.add(file);
    const candidate = readEvidenceEntry(file);
    const id = candidate?.json.entryId;
    if (id && (dismissed.has(id) || index.entryFilesById(id).length !== 1)) return null;
    return candidate;
  };
  const add = (entry: EvidenceEntry, reason: string, reference: PassageReference | null) => {
    items.push({ file: entry.file, entryId: entry.json.entryId || undefined, title: entry.title,
      day: knownRecordingDay(path.basename(entry.file), entry.json) || '', reason, reference });
  };

  if (source.json.followUp?.entryId) {
    const files = index.entryFilesById(source.json.followUp.entryId);
    const earlier = files.length === 1 ? eligible(files[0]) : null;
    if (earlier?.json.entryId === source.json.followUp.entryId) {
      add(earlier, 'This recording follows up on that one.', linkedExcerpt(earlier, source.json.followUp.momentId));
    }
  }
  if (sourceId) {
    for (const file of index.followUpFiles(sourceId, RECORDINGS_TO_CHECK)) {
      const following = eligible(file);
      if (following?.json.followUp?.entryId === sourceId) {
        add(following, 'A follow-up recorded from this entry.', linkedExcerpt(following));
      }
    }
  }
  if (items.length < SUGGESTION_LIMIT) {
    const phrases = relatedPhrases(source);
    for (const file of index.relatedPhraseFiles(source.file, [...phrases.keys()], RECORDINGS_TO_CHECK)) {
      const candidate = eligible(file);
      if (!candidate) continue;
      const evidence = relatedExcerpt(candidate, phrases);
      if (evidence) add(candidate, evidence.reason, evidence.reference);
    }
  }
  return { items };
}
