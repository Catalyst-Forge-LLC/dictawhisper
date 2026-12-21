import type { ActionStatus } from './mayDoState.ts';
import type { PassageReference } from './passageReference.ts';

export type MayDoWorkIdentity = { file?: string; entryId?: string; id: string };

export type MayDoWorkItem = MayDoWorkIdentity & {
  file: string;
  title: string;
  status: ActionStatus;
  recordingTitle: string;
  day: string | null;
  sourceQuote: string;
  reference: PassageReference | null;
  reason?: string;
  groupSize?: number;
};

export type MayDoWorklistPage = {
  items: MayDoWorkItem[];
  total: number;
  counts: Record<ActionStatus, number>;
  nextCursor: string | null;
};

export type MayDoGroupMember = {
  entryId: string;
  id: string;
  title: string;
  recordingTitle: string;
  item: MayDoWorkItem | null;
};

export type MayDoGroup = { id: string; members: MayDoGroupMember[] };
export type MayDoGroupResult = { revision: string; group: MayDoGroup | null };
