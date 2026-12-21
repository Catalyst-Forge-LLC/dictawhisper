import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.ts';
import type { MayDoGroup, MayDoWorkItem } from '../shared/mayDoWorklist.ts';
import { ensureLinkableEntryIdentity, readJournalLinkEntry } from './journalEntryLinkLib.ts';
import { resolveMayDoWorkItem } from './mayDoWorklistLib.ts';

const MAX_MEMBERS = 100;
const identifier = (max: number) => z.string().min(1).max(max).refine(value => Boolean(value.trim()) && !/\p{Cc}/u.test(value));
const itemIdentity = z.object({ entryId: identifier(128), id: identifier(300) }).strict();
const selector = itemIdentity.extend({
  entryId: itemIdentity.shape.entryId.optional(),
  file: z.string().min(1).max(4096).optional(),
}).refine(value => Boolean(value.entryId || value.file));
const revision = z.union([z.literal('empty'), z.string().uuid()]);
const baseChange = z.object({ revision, anchor: selector }).strict();
const changeSchema = z.discriminatedUnion('action', [
  baseChange.extend({ action: z.literal('save'), members: z.array(selector).min(2).max(MAX_MEMBERS) }),
  baseChange.extend({ action: z.literal('ungroup') }),
]);
const savedMember = itemIdentity.extend({
  title: z.string().min(1).max(300),
  recordingTitle: z.string().min(1).max(240),
});
const savedGroup = z.object({ id: z.string().uuid(), members: z.array(savedMember).min(2).max(MAX_MEMBERS) }).strict();
const savedFile = z.object({ version: z.literal(1), revision: z.string().uuid(), groups: z.array(savedGroup) }).strict();
type GroupStore = Omit<z.infer<typeof savedFile>, 'version'>;
type StoredGroup = z.infer<typeof savedGroup>;
type StoredMember = z.infer<typeof savedMember>;
type Selector = z.infer<typeof selector>;
type Identity = z.infer<typeof itemIdentity>;

export class MayDoGroupsError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'MayDoGroupsError';
    this.status = status;
    this.code = code;
  }
}

function storagePath() {
  return path.join(path.dirname(config.journal.index), '.dictawhisper', 'maydo-groups.json');
}

function key({ entryId, id }: Identity) {
  return JSON.stringify([entryId, id]);
}

function hasDistinctRecordings(rows: Identity[]) {
  return new Set(rows.map(row => row.entryId)).size >= 2;
}

function readStore(file = storagePath()): GroupStore {
  try {
    const { revision, groups } = savedFile.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    const members = groups.flatMap(group => group.members);
    if (new Set(groups.map(group => group.id)).size !== groups.length
      || new Set(members.map(key)).size !== members.length
      || groups.some(group => !hasDistinctRecordings(group.members))) throw new Error('Invalid MayDo groups');
    return { revision, groups };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { revision: 'empty', groups: [] };
    throw new MayDoGroupsError(500, 'groups_unreadable', 'MayDo groups could not be read. Saved groups were kept.');
  }
}

function writeStore(file: string, store: GroupStore) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, ...store }, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, file);
  } catch {
    throw new MayDoGroupsError(500, 'groups_unwritable', 'MayDo groups could not be saved. Check journal storage and try again.');
  } finally {
    try { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); } catch { /* The last published snapshot is authoritative. */ }
  }
}

function groupFor(store: GroupStore, input: { entryId?: string; id: string }) {
  if (!input.entryId) return undefined;
  return store.groups.find(group => group.members.some(member => member.entryId === input.entryId && member.id === input.id));
}

export function describeMayDoGroups(items: MayDoWorkItem[]): MayDoWorkItem[] {
  if (!items.some(item => item.entryId)) return items;
  let store: GroupStore;
  try { store = readStore(); }
  catch (error) {
    // Worklist status remains usable if the separate grouping file needs recovery.
    if (error instanceof MayDoGroupsError && error.code === 'groups_unreadable') return items;
    throw error;
  }
  const sizes = new Map(store.groups.flatMap(group => group.members.map(member => [key(member), group.members.length] as const)));
  return items.map(item => {
    const groupSize = item.entryId && sizes.get(key({ entryId: item.entryId, id: item.id }));
    return groupSize ? { ...item, groupSize } : item;
  });
}

function result(store: GroupStore, group?: StoredGroup): { revision: string; group: MayDoGroup | null } {
  return {
    revision: store.revision,
    group: group ? {
      id: group.id,
      members: group.members.map(({ entryId, id, title, recordingTitle }) => {
        const item = resolveMayDoWorkItem({ entryId, id });
        return { entryId, id, title: item?.title || title, recordingTitle: item?.recordingTitle || recordingTitle, item };
      }),
    } : null,
  };
}

function unavailable() {
  return new MayDoGroupsError(409, 'maydo_unavailable', 'A selected MayDo changed or became unavailable. Refresh the comparison before adding it.');
}

export function openMayDoGroup(value: unknown) {
  const parsed = selector.safeParse(value);
  if (!parsed.success) throw new MayDoGroupsError(400, 'invalid_request', 'Choose a MayDo from the worklist.');
  const store = readStore();
  const input = parsed.data;
  const saved = groupFor(store, input);
  if (saved) return result(store, saved);
  const item = resolveMayDoWorkItem(input);
  if (!item) throw unavailable();
  return result(store, groupFor(store, item));
}

type Candidate = { item: MayDoWorkItem; stored?: never } | { stored: StoredMember; item?: never };

function selectMember(input: Selector, current?: StoredGroup): Candidate {
  const item = resolveMayDoWorkItem(input);
  if (item) return { item };
  const stored = current?.members.find(member => member.entryId === input.entryId && member.id === input.id);
  if (!stored) throw unavailable();
  return { stored };
}

function sameItem(a: MayDoWorkItem, b: MayDoWorkItem) {
  return a.file === b.file && a.id === b.id;
}

function snapshot(candidate: Candidate, assigned: Map<string, string>): StoredMember {
  if (candidate.stored) return candidate.stored;
  const { file, id, title, recordingTitle } = candidate.item;
  let entryId = candidate.item.entryId || assigned.get(file);
  if (!entryId) {
    entryId = ensureLinkableEntryIdentity(readJournalLinkEntry(file));
    assigned.set(file, entryId);
  }
  return {
    entryId, id, title: title.trim().slice(0, 300) || 'Untitled MayDo',
    recordingTitle: recordingTitle.trim().slice(0, 240) || 'Recording',
  };
}

/** Group edits never update a MayDo. Only a legacy recording's missing entry ID may be filled in. */
export function changeMayDoGroup(value: unknown) {
  const parsed = changeSchema.safeParse(value);
  if (!parsed.success) throw new MayDoGroupsError(400, 'invalid_request', 'Choose a valid MayDo group action and its members.');
  const change = parsed.data;
  const file = storagePath();
  const store = readStore(file);
  if (store.revision !== change.revision) {
    throw new MayDoGroupsError(409, 'stale_groups', 'MayDo groups changed. Refresh the comparison and try again.');
  }
  const anchor = resolveMayDoWorkItem(change.anchor);
  const group = groupFor(store, anchor || change.anchor);
  if (change.action === 'ungroup') {
    if (!group) return result(store);
    store.groups = store.groups.filter(candidate => candidate.id !== group.id);
    store.revision = randomUUID();
    writeStore(file, store);
    return result(store);
  }

  if (!anchor) throw unavailable();
  const selected = change.members.map(member => selectMember(member, group));
  if (!selected.some(member => member.item && sameItem(member.item, anchor))) {
    throw new MayDoGroupsError(400, 'invalid_request', 'Keep the MayDo you opened in this group.');
  }
  // Validate the whole selection before assigning any missing recording IDs.
  const provisional = selected.map(({ item, stored }) => ({
    entryId: stored ? `id:${stored.entryId}` : item.entryId ? `id:${item.entryId}` : `file:${item.file}`,
    id: (stored || item).id,
  }));
  if (!hasDistinctRecordings(provisional) || new Set(provisional.map(key)).size !== provisional.length) {
    throw new MayDoGroupsError(400, 'invalid_request', 'Select different MayDos from at least two recordings.');
  }
  if (selected.some(({ item, stored }) => {
    const owningGroup = groupFor(store, stored || item);
    return owningGroup && owningGroup.id !== group?.id;
  })) {
    throw new MayDoGroupsError(409, 'group_conflict', 'A selected MayDo belongs to another group. Open that group to remove it first.');
  }

  const assigned = new Map<string, string>();
  const members = selected.map(candidate => snapshot(candidate, assigned));
  if (group && group.members.length === members.length) {
    const priorKeys = new Set(group.members.map(key));
    if (members.every(member => priorKeys.has(key(member)))) return result(store, group);
  }
  const updated = { id: group?.id || randomUUID(), members };
  if (group) store.groups = store.groups.map(candidate => candidate.id === group.id ? updated : candidate);
  else store.groups.push(updated);
  store.revision = randomUUID();
  writeStore(file, store);
  return result(store, updated);
}
