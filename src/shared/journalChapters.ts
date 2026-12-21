import type { JournalAnswerDestination } from './journalAnswer.ts';
import type { PassageReference } from './passageReference.ts';

export type ChapterDetail = { text: string; reference: PassageReference };
export type JournalChapter = {
  title: string;
  reference: PassageReference;
  decisions?: ChapterDetail[];
  openQuestions?: ChapterDetail[];
};

export type ChapterSet = JournalAnswerDestination & {
  items: JournalChapter[];
  generatedAt: string;
};

export type ChapterStatus = {
  chapters: ChapterSet | null;
  destination: JournalAnswerDestination | null;
  available: boolean;
  reason?: string;
  stale?: true;
};
