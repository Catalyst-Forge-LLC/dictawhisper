import { z } from 'zod';
import { MAX_MAY_DO_HANDOFF_ITEMS, MAY_DO_HANDOFF_SCHEMA, MAY_DO_HANDOFF_VERSION, type HandoffMayDo, type MayDoHandoff } from '../shared/mayDoHandoff.ts';
import { mayDoSourceUrl, parseMayDoSourceOrigin } from '../shared/mayDoSource.ts';
import { MAY_DO_STATUSES } from '../shared/mayDoState.ts';
import type { MayDoWorkItem } from '../shared/mayDoWorklist.ts';
import { activity, isWorkingStage } from './activityLib.ts';
import { entryOperationPending } from './entryOperationLib.ts';
import { ensureLinkableEntryIdentity, readJournalLinkEntry, type JournalLinkEntry } from './journalEntryLinkLib.ts';
import { resolveMayDoWorkItem } from './mayDoWorklistLib.ts';

const identifier = (max: number) => z.string().min(1).max(max).refine(value => Boolean(value.trim()) && !/[\p{Cc}\p{Cs}]/u.test(value));
const selection = z.object({
  entryId: identifier(128).optional(),
  file: z.string().min(1).max(4096).optional(),
  id: identifier(200),
  expectedStatus: z.enum(MAY_DO_STATUSES),
}).strict().refine(value => Boolean(value.entryId || value.file));
const requestSchema = z.object({
  origin: z.string().min(1).max(2048),
  items: z.array(selection).min(1).max(MAX_MAY_DO_HANDOFF_ITEMS),
}).strict();

export class MayDoHandoffError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'MayDoHandoffError';
    this.status = status;
    this.code = code;
  }
}

function invalidSelection(message: string) {
  return new MayDoHandoffError(400, 'invalid_request', message);
}

function staleSelection() {
  return new MayDoHandoffError(409, 'stale_maydo', 'A selected MayDo changed or is unavailable. Refresh the worklist and choose it again.');
}

function invalidSource(message: string) {
  return new MayDoHandoffError(409, 'invalid_source', message);
}

function sourceUrl(origin: string, entryId: string, id: string) {
  const href = mayDoSourceUrl(origin, { entryId, id });
  if (!href) throw invalidSource('A selected MayDo has an invalid source identity. Reopen its recording before exporting.');
  return href;
}

function exportItem(item: MayDoWorkItem, entryId: string, origin: string): HandoffMayDo {
  const { id, title, status, recordingTitle, day, sourceQuote, reference } = item;
  return { entryId, id, title, status, recordingTitle, day, sourceQuote,
    sourceUrl: sourceUrl(origin, entryId, id), sourceKind: reference ? 'passage' : 'entry' };
}

/** Export the explicitly reviewed actions. Existing action content and statuses remain in their sidecars. */
export function buildMayDoHandoff(input: unknown): MayDoHandoff {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) throw invalidSelection(`Choose between 1 and ${MAX_MAY_DO_HANDOFF_ITEMS} distinct MayDos to export.`);
  const origin = parseMayDoSourceOrigin(parsed.data.origin);
  if (!origin) throw invalidSelection('Use the DictaWhisper HTTP or HTTPS address without sign-in details, a path, or query parameters.');

  const selected = parsed.data.items.map(selection => {
    const item = resolveMayDoWorkItem(selection);
    if (!item || item.status !== selection.expectedStatus) throw staleSelection();
    return item;
  });
  const keys = selected.map(item => JSON.stringify([item.entryId || null, item.entryId ? null : item.file, item.id]));
  if (new Set(keys).size !== keys.length) throw invalidSelection('Choose each MayDo only once.');

  // Check every recording before writing the first legacy identity.
  const legacy = new Map<string, JournalLinkEntry>();
  for (const item of selected) {
    if (item.entryId) {
      sourceUrl(origin, item.entryId, item.id);
      continue;
    }
    if (legacy.has(item.file)) continue;
    if (entryOperationPending(item.file) || isWorkingStage(activity.find(item.file)?.stage || 'ready')) {
      throw invalidSource('A selected recording is moving or processing. Try again when it finishes.');
    }
    const source = readJournalLinkEntry(item.file);
    if (source.json.entryId) throw staleSelection();
    legacy.set(item.file, source);
  }

  const assigned = new Map<string, string>();
  for (const [file, source] of legacy) assigned.set(file, ensureLinkableEntryIdentity(source));
  const items = selected.map(item => {
    if (item.entryId) return exportItem(item, item.entryId, origin);
    const entryId = assigned.get(item.file)!;
    const current = resolveMayDoWorkItem({ entryId, id: item.id });
    if (!current || current.status !== item.status) throw staleSelection();
    return exportItem(current, entryId, origin);
  });
  return { schema: MAY_DO_HANDOFF_SCHEMA, version: MAY_DO_HANDOFF_VERSION, exportedAt: new Date().toISOString(), items };
}
