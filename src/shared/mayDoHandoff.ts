import type { ActionStatus } from './mayDoState.ts';

export const MAY_DO_HANDOFF_SCHEMA = 'dictawhisper.maydo-handoff';
export const MAY_DO_HANDOFF_VERSION = 1;
export const MAX_MAY_DO_HANDOFF_ITEMS = 50;

export type HandoffMayDo = {
  entryId: string;
  id: string;
  title: string;
  status: ActionStatus;
  recordingTitle: string;
  day: string | null;
  sourceQuote: string;
  sourceUrl: string;
  sourceKind: 'passage' | 'entry';
};

export type MayDoHandoff = {
  schema: typeof MAY_DO_HANDOFF_SCHEMA;
  version: typeof MAY_DO_HANDOFF_VERSION;
  exportedAt: string;
  items: HandoffMayDo[];
};
