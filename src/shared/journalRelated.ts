import type { PassageReference } from './passageReference.ts';

export type RelatedRecording = {
  file: string;
  entryId?: string;
  title: string;
  day: string;
  reason: string;
  reference: PassageReference | null;
};

export type RelatedDismissal = { sourceId: string; relatedId: string };
