import { z } from 'zod';
import type { JournalAnswerSource } from '../shared/journalAnswer.ts';
import {
  JOURNAL_BRIEF_CLAIM_COUNT_LIMIT, JOURNAL_BRIEF_CLAIM_LIMIT, JOURNAL_BRIEF_TITLE_LIMIT,
  type JournalBrief, type JournalBriefClaim, type JournalBriefSource, type JournalBriefSummary,
} from '../shared/journalBrief.ts';
import type { PassageReference } from '../shared/passageReference.ts';
import { savedMomentDatePattern } from '../shared/savedMomentState.ts';
import {
  assertLegacyJournalLinkWritable, ensureLinkableEntryIdentity, findJournalLinkEntry, JournalEntryLinkError,
  readJournalLinkEntry, type JournalLinkEntry,
} from './journalEntryLinkLib.ts';
import { audioRevisionFor, MAX_PASSAGE_QUOTE, resolvePassageReference } from './passageEvidenceLib.ts';

export const MAX_THREAD_BRIEFS = 50;
const maxSources = 12;
const sourceId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const entryId = z.string().min(1).max(128).refine(value => Boolean(value.trim()) && !/\p{Cc}/u.test(value));
const revision = z.string().min(1).max(128);
const seconds = z.number().finite().nonnegative().nullable();
const timestamp = z.string().regex(savedMomentDatePattern);
const reference = z.object({
  entryId: entryId.optional(),
  source: z.enum(['original', 'readable']),
  transcriptRevision: revision,
  cueIndex: z.number().int().nonnegative(),
  from: z.number().int().nonnegative(),
  to: z.number().int().positive(),
  quote: z.string().max(MAX_PASSAGE_QUOTE).refine(value => Boolean(value.trim())),
  quoteFingerprint: revision,
  start: seconds,
  end: seconds,
  timing: z.enum(['exact', 'estimated', 'unavailable']),
  audioRevision: revision.nullable(),
}).strict();

const sourceSnapshot = z.object({
  id: sourceId,
  title: z.string().max(240),
  day: z.string().max(20),
}).strict();

export const briefTitleInput = z.string().trim().min(1).max(JOURNAL_BRIEF_TITLE_LIMIT)
  .refine(value => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value));
export const briefClaimsInput = z.array(z.object({
  text: z.string().trim().min(1).max(JOURNAL_BRIEF_CLAIM_LIMIT),
  sourceIds: z.array(sourceId).max(maxSources).refine(ids => new Set(ids).size === ids.length),
}).strict()).min(1).max(JOURNAL_BRIEF_CLAIM_COUNT_LIMIT);
export const briefSourcesInput = z.array(sourceSnapshot.extend({
  file: z.string().min(1).max(4096),
  reference,
})).min(1).max(maxSources).refine(sources => new Set(sources.map(source => source.id)).size === sources.length);

export const storedBrief = z.object({
  id: z.string().uuid(),
  title: briefTitleInput,
  createdAt: timestamp,
  updatedAt: timestamp,
  creationFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  claims: briefClaimsInput,
  sources: z.array(sourceSnapshot.extend({ reference: reference.extend({ entryId }) })).min(1).max(maxSources),
}).strict().refine(brief => new Set(brief.sources.map(source => source.id)).size === brief.sources.length
  && hasBriefSources(brief.claims, brief.sources));

type StoredBrief = z.infer<typeof storedBrief>;
type StoredSource = StoredBrief['sources'][number];

export function hasBriefSources(claims: JournalBriefClaim[], sources: { id: string }[]) {
  const ids = new Set(sources.map(source => source.id));
  return claims.every(claim => claim.sourceIds.every(id => ids.has(id)));
}

export function snapshotBriefSources(
  sources: JournalAnswerSource[], recordingDay: (entry: JournalLinkEntry) => string,
): StoredSource[] {
  const selections = new Map<string, JournalLinkEntry>();
  const records = new Map<string, JournalLinkEntry>();
  const verified = sources.map(({ id, file, reference }) => {
    const selectionKey = JSON.stringify([reference.entryId, file]);
    let entry = selections.get(selectionKey);
    if (!entry) {
      entry = reference.entryId ? findJournalLinkEntry(reference.entryId, file) : readJournalLinkEntry(file);
      selections.set(selectionKey, entry);
      records.set(entry.file, entry);
    }
    const current = resolvePassageReference(entry.file, entry.json, reference);
    if (!current || current.quote !== reference.quote || current.audioRevision !== reference.audioRevision
      || current.start !== reference.start || current.end !== reference.end || current.timing !== reference.timing) {
      throw new JournalEntryLinkError(409, 'A cited passage changed. Refresh the answer before saving this brief.');
    }
    return { id, entry, current };
  });

  // Check every citation and legacy entry before assigning any persistent identities.
  const identities = new Map<string, string>();
  for (const entry of records.values()) {
    if (typeof entry.json.entryId === 'string' && entry.json.entryId.trim()) {
      identities.set(entry.file, ensureLinkableEntryIdentity(entry));
    } else assertLegacyJournalLinkWritable(entry.file);
  }
  for (const entry of records.values()) {
    if (!identities.has(entry.file)) identities.set(entry.file, ensureLinkableEntryIdentity(entry));
  }
  return verified.map(({ id, entry, current }) => ({
    id, title: entry.title, day: recordingDay(entry), reference: { ...current, entryId: identities.get(entry.file)! },
  }));
}

export function summarizeBrief({ id, title, createdAt, updatedAt, claims }: StoredBrief): JournalBriefSummary {
  return { id, title, createdAt, updatedAt, claimCount: claims.length, sourceCount: new Set(claims.flatMap(row => row.sourceIds)).size };
}

const unavailableTiming = { start: null, end: null, timing: 'unavailable', audioRevision: null } as const;

function viewSource(source: StoredSource, entry: JournalLinkEntry | JournalEntryLinkError): JournalBriefSource {
  const stored = source.reference;
  const { id, title, day } = source;
  const base = { id, title, day, entryId: stored.entryId, quote: stored.quote };
  if (entry instanceof JournalEntryLinkError) {
    return { ...base, ...unavailableTiming, reference: null, state: 'unavailable', reason: entry.message };
  }

  const current = resolvePassageReference(entry.file, entry.json, stored);
  const currentAudio = current ? current.audioRevision : audioRevisionFor(entry.file, entry.json);
  const audioChanged = Boolean(stored.audioRevision && stored.audioRevision !== currentAudio);
  const canPlay = stored.start !== null && stored.audioRevision !== null && stored.audioRevision === currentAudio;
  const timing = canPlay ? { start: stored.start, end: stored.end, timing: stored.timing, audioRevision: stored.audioRevision }
    : unavailableTiming;
  const reason = !current && audioChanged ? 'This passage and its audio changed.'
    : !current ? 'This passage changed. The saved excerpt is shown here.'
    : audioChanged ? 'The audio for this excerpt changed.' : undefined;
  const exactReference: PassageReference | null = current ? { ...current, ...timing } : null;
  return {
    ...base, ...timing, file: entry.file, reference: exactReference,
    state: reason ? 'stale' : 'current', ...(reason && { reason }),
  };
}

export function openBrief({ id, title, createdAt, updatedAt, claims, sources }: StoredBrief): JournalBrief {
  const entries = new Map<string, JournalLinkEntry | JournalEntryLinkError>();
  const views = sources.map(source => {
    const { entryId } = source.reference;
    let entry = entries.get(entryId);
    if (!entry) {
      try { entry = findJournalLinkEntry(entryId); }
      catch (error) {
        if (!(error instanceof JournalEntryLinkError)) throw error;
        entry = error;
      }
      entries.set(entryId, entry);
    }
    return viewSource(source, entry);
  });
  return { id, title, createdAt, updatedAt, claims, sources: views };
}
