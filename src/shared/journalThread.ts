import type { PassageReference } from './passageReference.ts';
import type { JournalBriefSummary } from './journalBrief.ts';

export const JOURNAL_THREAD_TITLE_LIMIT = 100;

export type JournalThreadItemInput = {
  file?: string;
  entryId?: string;
  momentId?: string;
};

export type JournalThreadSummary = {
  id: string;
  title: string;
  itemCount: number;
  briefCount?: number;
  updatedAt: string;
};

export type JournalThreadMoment = Pick<PassageReference, 'quote' | 'start' | 'end' | 'timing' | 'audioRevision'> & {
  id: string;
  entryId: string;
  file: string;
  label: string;
  title: string;
  stale: boolean;
  textStale: boolean;
  audioStale: boolean;
  reference: PassageReference | null;
};

export type JournalThreadItem = {
  id: string;
  entryId: string;
  momentId?: string;
  title: string;
  addedAt: string;
  day: string | null;
  month: string | null;
  state: 'current' | 'stale' | 'unavailable';
  file?: string;
  moment?: JournalThreadMoment;
  reason?: string;
};

export type JournalThread = JournalThreadSummary & { items: JournalThreadItem[]; briefs: JournalBriefSummary[] };
export type JournalThreadList = { revision: string; threads: JournalThreadSummary[] };
export type JournalThreadDetail = { revision: string; thread: JournalThread };
export type JournalThreadChangeResult = JournalThreadList & { thread?: JournalThread; briefId?: string };
