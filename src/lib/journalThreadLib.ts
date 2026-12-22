import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.ts';
import type { JournalBriefDetail } from '../shared/journalBrief.ts';
import { isJournalReviewDay } from '../shared/journalReview.ts';
import type { JournalThreadChangeScope } from '../shared/journalThreadChanges.ts';
import {
  JOURNAL_THREAD_TITLE_LIMIT, type JournalThread, type JournalThreadChangeResult,
  type JournalThreadDetail, type JournalThreadItem, type JournalThreadList,
} from '../shared/journalThread.ts';
import { savedMomentDatePattern, savedMomentIdPattern } from '../shared/savedMomentState.ts';
import { listTrash } from './entryBundleLib.ts';
import {
  briefClaimsInput, briefSourcesInput, briefTitleInput, hasBriefSources, MAX_THREAD_BRIEFS, openBrief,
  snapshotBriefSources, storedBrief, summarizeBrief,
} from './journalBriefLib.ts';
import {
  ensureLinkableEntryIdentity, findJournalLinkEntry, JournalEntryLinkError,
  readJournalLinkEntry, type JournalLinkEntry,
} from './journalEntryLinkLib.ts';
import { knownRecordingDay } from './journalQueryLib.ts';
import { openMoment, SavedMomentError } from './savedMomentLib.ts';

const MAX_THREADS = 100;
const MAX_ITEMS = 200;
const uuid = z.string().uuid();
const revision = z.union([z.literal('empty'), uuid]);
const title = z.string().trim().min(1).max(JOURNAL_THREAD_TITLE_LIMIT).refine(value => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value));
const entryId = z.string().min(1).max(128).refine(value => Boolean(value.trim()) && !/\p{Cc}/u.test(value));
const momentId = z.string().regex(savedMomentIdPattern);
const timestamp = z.string().regex(savedMomentDatePattern);
const monthPattern = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const itemInput = z.object({
  file: z.string().min(1).max(4096).optional(),
  entryId: entryId.optional(),
  momentId: momentId.optional(),
}).strict().refine(value => Boolean(value.file || value.entryId) && (!value.momentId || Boolean(value.entryId)));
const changeBase = z.object({ revision }).strict();
const existingChange = changeBase.extend({ threadId: uuid });
const createBriefChange = changeBase.extend({
  action: z.literal('create-brief'), requestId: uuid, threadId: uuid.optional(), newThreadTitle: title.optional(),
  title: briefTitleInput, claims: briefClaimsInput, sources: briefSourcesInput,
});
const changeSchema = z.discriminatedUnion('action', [
  changeBase.extend({ action: z.literal('create'), title, item: itemInput.optional() }),
  existingChange.extend({ action: z.literal('add'), item: itemInput }),
  existingChange.extend({ action: z.literal('remove'), itemId: uuid }),
  existingChange.extend({ action: z.literal('rename'), title }),
  existingChange.extend({ action: z.literal('delete') }),
  createBriefChange,
  existingChange.extend({ action: z.literal('edit-brief'), briefId: uuid, title: briefTitleInput, claims: briefClaimsInput }),
]);
const savedItem = z.object({
  id: uuid,
  entryId,
  momentId: momentId.optional(),
  title: z.string().min(1).max(240),
  day: z.string().refine(isJournalReviewDay).nullable(),
  month: z.string().regex(monthPattern).nullable(),
  addedAt: timestamp,
}).strict();
const savedThread = z.object({
  id: uuid, title, updatedAt: timestamp, items: z.array(savedItem).max(MAX_ITEMS),
  briefs: z.array(storedBrief).max(MAX_THREAD_BRIEFS).optional(),
}).strict();
const savedFile = z.object({ version: z.literal(1), revision: uuid, threads: z.array(savedThread).max(MAX_THREADS) }).strict();
type StoredThread = z.infer<typeof savedThread>;
type StoredItem = z.infer<typeof savedItem>;
type ThreadStore = Omit<z.infer<typeof savedFile>, 'version'>;

export class JournalThreadError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'JournalThreadError';
    this.status = status;
  }
}

function storagePath() {
  return path.join(path.dirname(config.journal.index), '.dictawhisper', 'threads.json');
}

function titleKey(text: string) {
  return text.normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
}

function memberKey(item: { entryId: string; momentId?: string }) {
  return JSON.stringify([item.entryId, item.momentId]);
}

function readStore(file = storagePath()): ThreadStore {
  try {
    const { revision, threads } = savedFile.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    const briefIds = threads.flatMap(({ briefs }) => briefs?.map(brief => brief.id) ?? []);
    if (new Set(threads.map(thread => thread.id)).size !== threads.length
      || new Set(threads.map(thread => titleKey(thread.title))).size !== threads.length
      || new Set(briefIds).size !== briefIds.length
      || threads.some(({ items }) => new Set(items.map(item => item.id)).size !== items.length
        || new Set(items.map(memberKey)).size !== items.length)) throw new Error('Invalid thread identities');
    return { revision, threads };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { revision: 'empty', threads: [] };
    throw new JournalThreadError(500, 'Threads could not be read. Saved threads were kept.');
  }
}

function writeStore(file: string, store: ThreadStore) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, ...store }, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, file);
  } catch {
    throw new JournalThreadError(500, 'Threads could not be saved. Check journal storage and try again.');
  } finally {
    try { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); } catch { /* The published snapshot remains authoritative. */ }
  }
}

function sourceDate({ file, relative, json }: JournalLinkEntry) {
  const filename = path.basename(file);
  const day = knownRecordingDay(filename, json);
  const namedMonth = /^([1-9]\d{3}-(?:0[1-9]|1[0-2]))(?!\d|-\d)/.exec(filename)?.[1];
  const folder = /(?:^|\/)([1-9]\d{3})\/(0[1-9]|1[0-2])\//.exec(relative.replace(/\\/g, '/'));
  const month = day ? null : namedMonth ?? (folder ? `${folder[1]}-${folder[2]}` : null);
  return { day, month };
}

function sourceTitle(entry: JournalLinkEntry, moment?: ReturnType<typeof openMoment>) {
  return moment?.label.trim().slice(0, 240) || entry.title;
}

function summary({ id, title, updatedAt, items, briefs }: StoredThread) {
  return { id, title, updatedAt, itemCount: items.length, ...(briefs?.length && { briefCount: briefs.length }) };
}

function list(store: ThreadStore): JournalThreadList {
  return {
    revision: store.revision,
    threads: store.threads.map(summary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title)),
  };
}

function detail(thread: StoredThread): JournalThread {
  let trashed: Set<unknown> | undefined;
  const entries = new Map<string, JournalLinkEntry | JournalEntryLinkError>();
  function source(id: string) {
    if (!entries.has(id)) {
      try { entries.set(id, findJournalLinkEntry(id)); }
      catch (error) {
        if (!(error instanceof JournalEntryLinkError)) throw error;
        entries.set(id, error);
      }
    }
    return entries.get(id)!;
  }
  const items = thread.items.map((item): JournalThreadItem => {
    const entry = source(item.entryId);
    if (entry instanceof JournalEntryLinkError) {
      if (entry.status === 404 && !trashed) {
        try { trashed = new Set(listTrash().map(row => row.entryId)); }
        catch { trashed = new Set(); }
      }
      const reason = entry.status === 404 && trashed?.has(item.entryId)
        ? 'This recording is in Trash. Restore it to open this thread item.' : entry.message;
      return { ...item, state: 'unavailable', reason };
    }
    const base = { ...item, ...sourceDate(entry), file: entry.file };
    if (!item.momentId) return { ...base, state: 'current', title: entry.title };
    try {
      const moment = openMoment({ entryId: item.entryId, id: item.momentId });
      return { ...base, title: sourceTitle(entry, moment), moment, state: moment.stale ? 'stale' : 'current',
        ...(moment.stale && { reason: 'The saved passage or its audio changed. You can still open the recording.' }) };
    } catch (error) {
      if (!(error instanceof SavedMomentError)) throw error;
      const reason = error.status === 404 ? 'The saved moment was removed. You can still open the recording.' : error.message;
      return { ...base, state: 'stale', reason };
    }
  });
  items.sort((a, b) => (b.day ?? b.month ?? '').localeCompare(a.day ?? a.month ?? '')
    || b.addedAt.localeCompare(a.addedAt) || a.title.localeCompare(b.title));
  const briefs = (thread.briefs ?? []).map(summarizeBrief)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.title.localeCompare(b.title));
  return { ...summary(thread), items, briefs };
}

export function listJournalThreads(): JournalThreadList {
  return list(readStore());
}

export function openJournalThread(value: unknown): JournalThreadDetail {
  const id = uuid.safeParse(value);
  if (!id.success) throw new JournalThreadError(400, 'Choose a thread from the library.');
  const store = readStore();
  const thread = store.threads.find(row => row.id === id.data);
  if (!thread) throw new JournalThreadError(404, 'This thread was deleted. Refresh the thread list.');
  return { revision: store.revision, thread: detail(thread) };
}

export function openJournalBrief(threadValue: unknown, briefValue: unknown): JournalBriefDetail {
  const threadId = uuid.safeParse(threadValue);
  const briefId = uuid.safeParse(briefValue);
  if (!threadId.success || !briefId.success) throw new JournalThreadError(400, 'Choose a saved brief from a thread.');
  const store = readStore();
  const thread = store.threads.find(row => row.id === threadId.data);
  const brief = thread?.briefs?.find(row => row.id === briefId.data);
  if (!brief) throw new JournalThreadError(404, 'This brief is no longer in the thread. Refresh the thread list.');
  return { revision: store.revision, brief: openBrief(brief) };
}

/** Resolve recorded membership without loading unrelated thread item sidecars. */
export function readJournalThreadSelection(scope: JournalThreadChangeScope) {
  const id = uuid.safeParse(scope.threadId);
  if (!id.success) throw new JournalThreadError(400, 'Choose a thread from the library.');
  const store = readStore();
  if (store.revision !== scope.revision) throw new JournalThreadError(409, 'Threads changed since you opened them. Refresh and try again.');
  const thread = store.threads.find(row => row.id === id.data);
  if (!thread) throw new JournalThreadError(404, 'This thread was deleted. Refresh the thread list.');
  if (!scope.itemIds) return { title: thread.title, items: thread.items };
  const ids = new Set(scope.itemIds);
  const items = thread.items.filter(item => ids.has(item.id));
  if (!ids.size || ids.size !== scope.itemIds.length || ids.size !== items.length) {
    throw new JournalThreadError(400, 'Choose current items from this thread.');
  }
  return { title: thread.title, items };
}

function threadItem(input: z.infer<typeof itemInput>, addedAt: string): StoredItem {
  const entry = input.entryId ? findJournalLinkEntry(input.entryId, input.file) : readJournalLinkEntry(input.file!);
  const entryId = ensureLinkableEntryIdentity(entry);
  const moment = input.momentId ? openMoment({ entryId, id: input.momentId }) : undefined;
  return { id: randomUUID(), entryId, momentId: input.momentId, title: sourceTitle(entry, moment), ...sourceDate(entry), addedAt };
}

function checkTitle(threads: StoredThread[], title: string, id?: string) {
  if (threads.some(thread => thread.id !== id && titleKey(thread.title) === titleKey(title))) {
    throw new JournalThreadError(409, 'A thread already has this title. Choose it or enter a different title.');
  }
}

function requireRevision(store: ThreadStore, expected: string) {
  if (store.revision !== expected) throw new JournalThreadError(409, 'Threads changed since you opened them. Refresh and try again.');
}

function createJournalBrief(change: z.infer<typeof createBriefChange>, store: ThreadStore, file: string): JournalThreadChangeResult {
  if (Boolean(change.threadId) === Boolean(change.newThreadTitle)) {
    throw new JournalThreadError(400, 'Choose an existing thread or enter a title for a new one.');
  }
  if (change.claims.some(claim => !claim.sourceIds.length) || !hasBriefSources(change.claims, change.sources)) {
    throw new JournalThreadError(400, 'Choose claims with their cited passages before saving the brief.');
  }
  const usedSourceIds = new Set(change.claims.flatMap(claim => claim.sourceIds));
  const sources = change.sources.filter(source => usedSourceIds.has(source.id));
  const creationFingerprint = createHash('sha256').update(JSON.stringify({
    threadId: change.threadId, newThreadTitle: change.newThreadTitle, title: change.title, claims: change.claims,
    sources: [...sources].sort((a, b) => a.id.localeCompare(b.id)),
  })).digest('hex');
  for (const thread of store.threads) {
    const brief = thread.briefs?.find(row => row.id === change.requestId);
    if (!brief) continue;
    if (brief.creationFingerprint !== creationFingerprint) {
      throw new JournalThreadError(409, 'This save already created a different brief. Open it from the thread or start a new save.');
    }
    // A lost response can be retried even if the thread or brief has since been edited.
    return { ...list(store), thread: detail(thread), briefId: brief.id };
  }

  requireRevision(store, change.revision);
  const now = new Date().toISOString();
  let thread = store.threads.find(row => row.id === change.threadId);
  if (change.newThreadTitle) {
    if (store.threads.length >= MAX_THREADS) throw new JournalThreadError(409, `The library can hold up to ${MAX_THREADS} threads.`);
    checkTitle(store.threads, change.newThreadTitle);
    thread = { id: randomUUID(), title: change.newThreadTitle, updatedAt: now, items: [] };
    store.threads.push(thread);
  }
  if (!thread) throw new JournalThreadError(404, 'This thread was deleted. Refresh the thread list.');
  if ((thread.briefs?.length ?? 0) >= MAX_THREAD_BRIEFS) {
    throw new JournalThreadError(409, `A thread can hold up to ${MAX_THREAD_BRIEFS} briefs. Choose another thread.`);
  }

  const briefSources = snapshotBriefSources(sources, entry => {
    const { day, month } = sourceDate(entry);
    return day ?? month ?? '';
  });
  (thread.briefs ??= []).push({
    id: change.requestId, title: change.title, claims: change.claims, sources: briefSources,
    createdAt: now, updatedAt: now, creationFingerprint,
  });
  thread.updatedAt = now;
  store.revision = randomUUID();
  writeStore(file, store);
  return { ...list(store), thread: detail(thread), briefId: change.requestId };
}

/** Revision check and atomic replacement happen in one server turn. */
export function changeJournalThread(value: unknown): JournalThreadChangeResult {
  const parsed = changeSchema.safeParse(value);
  if (!parsed.success) throw new JournalThreadError(400, `Choose a valid thread action and use a title of up to ${JOURNAL_THREAD_TITLE_LIMIT} characters.`);
  const change = parsed.data;
  const file = storagePath();
  const store = readStore(file);
  if (change.action === 'create-brief') return createJournalBrief(change, store, file);
  requireRevision(store, change.revision);
  const now = new Date().toISOString();
  let thread: StoredThread | undefined;
  if (change.action === 'create') {
    if (store.threads.length >= MAX_THREADS) throw new JournalThreadError(409, `The library can hold up to ${MAX_THREADS} threads.`);
    checkTitle(store.threads, change.title);
    const items = change.item ? [threadItem(change.item, now)] : [];
    thread = { id: randomUUID(), title: change.title, updatedAt: now, items };
    store.threads.push(thread);
  } else {
    thread = store.threads.find(row => row.id === change.threadId);
    if (!thread) throw new JournalThreadError(404, 'This thread was deleted. Refresh the thread list.');
    const unchanged = () => ({ ...list(store), thread: detail(thread!) });
    switch (change.action) {
      case 'edit-brief': {
        const brief = thread.briefs?.find(row => row.id === change.briefId);
        if (!brief) throw new JournalThreadError(404, 'This brief is no longer in the thread. Refresh the thread list.');
        if (!hasBriefSources(change.claims, brief.sources)) {
          throw new JournalThreadError(400, 'Choose sources already saved with this brief.');
        }
        if (brief.title === change.title && JSON.stringify(brief.claims) === JSON.stringify(change.claims)) {
          return { ...unchanged(), briefId: brief.id };
        }
        brief.title = change.title;
        brief.claims = change.claims;
        brief.updatedAt = now;
        break;
      }
      case 'rename':
        if (thread.title === change.title) return unchanged();
        checkTitle(store.threads, change.title, thread.id);
        thread.title = change.title;
        break;
      case 'add': {
        const input = change.item;
        const contains = (entryId: string) => thread!.items.some(item => item.entryId === entryId && item.momentId === input.momentId);
        if (input.entryId && contains(input.entryId)) return unchanged();
        if (thread.items.length >= MAX_ITEMS) throw new JournalThreadError(409, `A thread can hold up to ${MAX_ITEMS} recordings and moments.`);
        const item = threadItem(input, now);
        if (contains(item.entryId)) return unchanged();
        thread.items.push(item);
        break;
      }
      case 'remove': {
        const index = thread.items.findIndex(item => item.id === change.itemId);
        if (index < 0) return unchanged();
        thread.items.splice(index, 1);
        break;
      }
      case 'delete':
        store.threads = store.threads.filter(row => row.id !== change.threadId);
        thread = undefined;
        break;
    }
    if (thread) thread.updatedAt = now;
  }
  store.revision = randomUUID();
  writeStore(file, store);
  return { ...list(store), ...(thread && { thread: detail(thread) }), ...(change.action === 'edit-brief' && { briefId: change.briefId }) };
}
