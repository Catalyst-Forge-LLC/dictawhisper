import type { PassageReference, PassageSource } from './passageReference.ts';

type AnswerCueSelector = {
  source: PassageSource;
  cueIndex: number;
  transcriptRevision: string;
};

export type AnswerPassageSelector = AnswerCueSelector & (
  | { entryId?: never; from?: never; to?: never; quoteFingerprint?: never; audioRevision?: never }
  | Pick<PassageReference, 'entryId' | 'from' | 'to' | 'quoteFingerprint' | 'audioRevision'>
);

export type JournalAnswerScope =
  | { kind: 'recording'; file: string; passages?: AnswerPassageSelector[] }
  | { kind: 'results'; search: string };

export type JournalAnswerSource = {
  id: string;
  file: string;
  title: string;
  day: string;
  reference: PassageReference;
};

export type JournalAnswerClaim = { text: string; sourceIds: string[] };
export type JournalAnswerDestination = { model: string; host: string };

export type JournalAnswer = JournalAnswerDestination & {
  status: 'answered' | 'insufficient';
  claims: JournalAnswerClaim[];
  sources: JournalAnswerSource[];
  entryCount: number;
  reviewedEntryCount: number;
  passageCount: number;
  narrowed: boolean;
};
