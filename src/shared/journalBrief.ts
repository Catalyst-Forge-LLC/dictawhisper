import type { JournalAnswerClaim } from './journalAnswer.ts';
import type { PassageReference } from './passageReference.ts';

export const JOURNAL_BRIEF_TITLE_LIMIT = 100;
export const JOURNAL_BRIEF_CLAIM_LIMIT = 4000;
export const JOURNAL_BRIEF_CLAIM_COUNT_LIMIT = 12;

export type JournalBriefClaim = JournalAnswerClaim;

export type JournalBriefSummary = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  claimCount: number;
  sourceCount: number;
};

export type JournalBriefSource = Pick<PassageReference, 'quote' | 'start' | 'end' | 'timing' | 'audioRevision'> & {
  id: string;
  entryId: string;
  title: string;
  day: string;
  file?: string;
  reference: PassageReference | null;
  state: 'current' | 'stale' | 'unavailable';
  reason?: string;
};

export type JournalBrief = Omit<JournalBriefSummary, 'claimCount' | 'sourceCount'> & {
  claims: JournalBriefClaim[];
  sources: JournalBriefSource[];
};

export type JournalBriefDetail = { revision: string; brief: JournalBrief };
