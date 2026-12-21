import type { JournalAnswerClaim, JournalAnswerDestination, JournalAnswerSource } from './journalAnswer.ts';

export type JournalThreadChangeScope = {
  threadId: string;
  revision: string;
  itemIds?: string[];
};

export type JournalThreadChange = {
  text: string;
  before: JournalAnswerClaim;
  after: JournalAnswerClaim;
};

export type JournalThreadChanges = JournalAnswerDestination & {
  threadId: string;
  revision: string;
  threadTitle: string;
  status: 'reviewed' | 'insufficient';
  itemCount: number;
  reviewedItemCount: number;
  reviewedRecordingCount: number;
  undatedItemCount: number;
  passageCount: number;
  narrowed: boolean;
  decisionChanges: JournalThreadChange[];
  questionChanges: JournalThreadChange[];
  sources: JournalAnswerSource[];
};
