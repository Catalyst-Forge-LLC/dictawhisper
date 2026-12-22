import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.ts';
import { MAX_MAY_DO_HANDOFF_ITEMS } from '../shared/mayDoHandoff.ts';
import {
  MAY_DO_HANDOFF_CHANGES, type MayDoHandoffChange, type MayDoHandoffDestination, type MayDoHandoffHistoryDestination,
  type MayDoHandoffHistoryPage,
} from '../shared/mayDoHandoffHistory.ts';
import { parseMayDoSourceOrigin } from '../shared/mayDoSource.ts';
import { MAY_DO_STATUSES, type ActionStatus } from '../shared/mayDoState.ts';
import { getJournalIndex } from './journalIndexLib.ts';
import { MayDoWorklistError, resolveMayDoWorkItems } from './mayDoWorklistLib.ts';

const timestamp = z.string().refine(value => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString() === value;
});
const origin = z.string().max(2048).transform(value => parseMayDoSourceOrigin(value)).pipe(z.string().max(2048));
const destination = z.object({ origin, archiveId: z.string().regex(/^[\w-]{1,128}$/), archiveLabel: z.string().trim().min(1).max(128) }).strict();
const identifier = (max: number) => z.string().min(1).max(max).refine(value => Boolean(value.trim()) && !/[\p{Cc}\p{Cs}]/u.test(value));
const identity = z.object({ entryId: identifier(128), id: identifier(200) }).strict();
const labels = { title: z.string().min(1).max(300), recordingTitle: z.string().min(1).max(240) };
const status = z.enum(MAY_DO_STATUSES);
const receiptSchema = z.object({
  destination,
  sent: z.object({
    exportedAt: timestamp,
    items: z.array(identity.extend({ ...labels, status })).min(1).max(MAX_MAY_DO_HANDOFF_ITEMS),
  }).strict(),
  snapshots: z.array(identity.extend({ status, exportedAt: timestamp })).min(1).max(MAX_MAY_DO_HANDOFF_ITEMS),
}).strict();
const storedRow = identity.extend({ ...labels, sentStatus: status, exportedAt: timestamp, confirmedAt: timestamp });
const storeSchema = z.object({
  version: z.literal(1), revision: z.string().uuid(),
  archives: z.array(destination.extend({ rows: z.array(storedRow).min(1) })),
}).strict();
const querySchema = z.object({
  destination: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  state: z.enum(MAY_DO_HANDOFF_CHANGES).optional(),
  cursor: z.string().min(1).max(2048).optional(),
  limit: z.string().regex(/^\d{1,2}$/).transform(Number).pipe(z.number().min(1).max(50)).optional(),
}).strict();

type StoredRow = z.infer<typeof storedRow>;
type Store = Omit<z.infer<typeof storeSchema>, 'version'>;

export class MayDoHandoffHistoryError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'MayDoHandoffHistoryError';
    this.status = status;
    this.code = code;
  }
}

function trackingFile() {
  return path.join(path.dirname(config.journal.index), '.dictawhisper', 'maydo-handoff-history.json');
}

function entryKey({ entryId, id }: { entryId: string; id: string }) {
  return JSON.stringify([entryId, id]);
}

function destinationId({ origin, archiveId }: MayDoHandoffDestination) {
  return createHash('sha256').update(JSON.stringify([origin, archiveId])).digest('base64url');
}

function readStore(file: string): Store {
  try {
    const { revision, archives } = storeSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (new Set(archives.map(destinationId)).size !== archives.length
      || archives.some(({ rows }) => new Set(rows.map(entryKey)).size !== rows.length)) throw new Error('Duplicate history identity');
    return { revision, archives };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { revision: 'empty', archives: [] };
    throw new MayDoHandoffHistoryError(500, 'tracking_unreadable', 'Handoff history could not be read. The saved file was kept.');
  }
}

function writeStore(file: string, store: Store) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, ...store }) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, file);
  } catch {
    throw new MayDoHandoffHistoryError(500, 'tracking_unwritable', 'Handoff history could not be saved. Check journal storage and retry recording the receipt.');
  } finally {
    try { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); } catch { /* Keep the last published history snapshot. */ }
  }
}

function invalidReceipt() {
  return new MayDoHandoffHistoryError(400, 'invalid_receipt', 'This archive receipt does not match the sent MayDos.');
}

/** The browser binds the direct receipt to its confirmed archive. Store only its precise item snapshots. */
export function recordMayDoHandoffReceipt(value: unknown): { recorded: number } {
  const parsed = receiptSchema.safeParse(value);
  if (!parsed.success) throw invalidReceipt();
  const { destination: target, sent, snapshots } = parsed.data;
  const requested = new Map(sent.items.map(item => [entryKey(item), item]));
  const acknowledged = new Map(snapshots.map(item => [entryKey(item), item]));
  if (requested.size !== sent.items.length || acknowledged.size !== snapshots.length || requested.size !== acknowledged.size) throw invalidReceipt();
  for (const [key, snapshot] of acknowledged) {
    const item = requested.get(key);
    if (!item || snapshot.exportedAt < sent.exportedAt
      || (snapshot.exportedAt === sent.exportedAt && snapshot.status !== item.status)) throw invalidReceipt();
  }

  const file = trackingFile();
  const store = readStore(file);
  const archive = store.archives.find(item => item.origin === target.origin && item.archiveId === target.archiveId);
  const rows = new Map((archive?.rows || []).map(row => [entryKey(row), row]));
  const confirmedAt = new Date().toISOString();
  let recorded = 0;
  for (const [key, snapshot] of acknowledged) {
    const previous = rows.get(key);
    if (previous?.exportedAt === snapshot.exportedAt && previous.sentStatus !== snapshot.status) {
      throw new MayDoHandoffHistoryError(409, 'receipt_conflict', 'This archive receipt disagrees with a saved receipt. Review the archive before sending again.');
    }
    if (previous && previous.exportedAt >= snapshot.exportedAt) continue;
    const { title, recordingTitle } = requested.get(key)!;
    const { entryId, id, status: sentStatus, exportedAt } = snapshot;
    rows.set(key, { entryId, id, title, recordingTitle, sentStatus, exportedAt, confirmedAt });
    recorded++;
  }
  if (!recorded) return { recorded };
  if (archive) {
    archive.archiveLabel = target.archiveLabel;
    archive.rows = [...rows.values()];
  } else {
    store.archives.push({ ...target, rows: [...rows.values()] });
  }
  store.revision = randomUUID();
  writeStore(file, store);
  return { recorded };
}

function changeOf(row: StoredRow, currentStatus?: ActionStatus): MayDoHandoffChange {
  if (!currentStatus) return 'unavailable';
  return currentStatus === row.sentStatus ? 'current' : 'changed';
}

export function listMayDoHandoffHistory(value: unknown): MayDoHandoffHistoryPage {
  const parsed = querySchema.safeParse(value);
  if (!parsed.success) throw new MayDoHandoffHistoryError(400, 'invalid_request', 'Choose a valid archive and handoff status filter.');
  const filters = parsed.data;
  const index = getJournalIndex();
  if (!index) throw new MayDoWorklistError(503, 'index_unavailable', 'The journal index is still loading. Try again shortly.');
  const { archives, revision } = readStore(trackingFile());
  const entryIds = [...new Set(archives.flatMap(({ rows }) => rows.map(({ entryId }) => entryId)))];
  const statuses = new Map(index.mayDoHistoryStatuses(entryIds).map(item => [entryKey(item), item.status]));
  const destinations: MayDoHandoffHistoryDestination[] = [];
  const matching: Array<StoredRow & { destinationId: string }> = [];
  for (const { rows, ...target } of archives) {
    const id = destinationId(target);
    let changed = 0;
    for (const row of rows) {
      const change = changeOf(row, statuses.get(entryKey(row)));
      if (change === 'changed') changed++;
      if ((!filters.destination || filters.destination === id) && (!filters.state || filters.state === change)) {
        matching.push({ ...row, destinationId: id });
      }
    }
    destinations.push({ ...target, id, total: rows.length, changed });
  }
  destinations.sort((a, b) => a.archiveLabel.localeCompare(b.archiveLabel) || a.origin.localeCompare(b.origin) || a.id.localeCompare(b.id));
  matching.sort((a, b) => b.confirmedAt.localeCompare(a.confirmedAt) || a.destinationId.localeCompare(b.destinationId)
    || a.entryId.localeCompare(b.entryId) || a.id.localeCompare(b.id));
  const page = index.mayDoHistoryPage(matching, { destination: filters.destination, state: filters.state }, revision, filters.limit || 24, filters.cursor);
  const identities = [...new Map(page.rows.map(row => [entryKey(row), row])).values()];
  const currentItems = resolveMayDoWorkItems(identities);
  const resolved = new Map(identities.map((item, index) => [entryKey(item), currentItems[index]]));
  const items = page.rows.map(row => {
    const current = resolved.get(entryKey(row)) || null;
    return { ...row, current, change: changeOf(row, current?.status) };
  });
  return { destinations, items, nextCursor: page.nextCursor, total: matching.length };
}
