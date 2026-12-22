import type { ActionStatus } from './mayDoState.ts';
import type { MayDoWorkItem } from './mayDoWorklist.ts';

export const MAY_DO_HANDOFF_CHANGES = ['changed', 'current', 'unavailable'] as const;

export type MayDoHandoffChange = typeof MAY_DO_HANDOFF_CHANGES[number];

export type MayDoHandoffDestination = {
  origin: string;
  archiveId: string;
  archiveLabel: string;
};

export type MayDoHandoffSnapshot = {
  entryId: string;
  id: string;
  status: ActionStatus;
  exportedAt: string;
};

export type MayDoHandoffHistoryDestination = MayDoHandoffDestination & {
  id: string;
  total: number;
  changed: number;
};

export type MayDoHandoffHistoryEntry = {
  destinationId: string;
  entryId: string;
  id: string;
  title: string;
  recordingTitle: string;
  sentStatus: ActionStatus;
  exportedAt: string;
  confirmedAt: string;
  change: MayDoHandoffChange;
  current: MayDoWorkItem | null;
};

export type MayDoHandoffHistoryPage = {
  destinations: MayDoHandoffHistoryDestination[];
  items: MayDoHandoffHistoryEntry[];
  nextCursor: string | null;
  total: number;
};
