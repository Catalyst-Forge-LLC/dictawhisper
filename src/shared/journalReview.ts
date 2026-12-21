import type { JournalAnswerClaim, JournalAnswerDestination, JournalAnswerSource } from './journalAnswer.ts';
import type { PassageReference } from './passageReference.ts';

export type JournalReviewRange = { since: string; until: string };

export type JournalReviewMoment = Pick<PassageReference, 'start' | 'end' | 'timing' | 'audioRevision' | 'quote'> & {
  id: string;
  entryId: string;
  file: string;
  title: string;
  label: string;
  day: string;
  stale: boolean;
};

export type JournalReviewOverview = {
  range: JournalReviewRange;
  recordingCount: number;
  savedMoments: JournalReviewMoment[];
  hasMoreMoments: boolean;
};

export type JournalReviewResult = JournalAnswerDestination & {
  range: JournalReviewRange;
  recordingCount: number;
  reviewedRecordingCount: number;
  passageCount: number;
  narrowed: boolean;
  decisions: JournalAnswerClaim[];
  openQuestions: JournalAnswerClaim[];
  sources: JournalAnswerSource[];
};

export function isJournalReviewDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

export function isJournalReviewRange(range: { since: unknown; until: unknown }): range is JournalReviewRange {
  return isJournalReviewDay(range.since) && isJournalReviewDay(range.until) && range.since <= range.until;
}
