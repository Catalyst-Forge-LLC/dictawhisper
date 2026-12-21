import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express from 'express';
import { config } from '../src/config.ts';
import { mayDoGroupRoutes } from '../src/mayDoGroupRoutes.ts';
import { ActivityStore, activity, setActivityStore } from '../src/lib/activityLib.ts';
import { moveEntryBundle, moveToTrash, restoreTrash } from '../src/lib/entryBundleLib.ts';
import { JournalIndex, getJournalIndex, setJournalIndex } from '../src/lib/journalIndexLib.ts';
import { changeMayDoGroup, describeMayDoGroups, openMayDoGroup } from '../src/lib/mayDoGroupsLib.ts';
import { listMayDoWorklist } from '../src/lib/mayDoWorklistLib.ts';
import { patchTranscription } from '../src/lib/transcriptionLib.ts';
import type { MayDo, MayDoStatus, TranscriptionDocument } from '../src/types/transcription.ts';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-maydo-groups-'));
  const library = path.join(root, 'library');
  fs.mkdirSync(library);
  const previous = { roots: config.watch.roots, drop: config.watch.browserDropFolder, file: config.journal.index, index: getJournalIndex(), activity };
  config.watch.roots = [library];
  config.watch.browserDropFolder = library;
  config.journal.index = path.join(root, 'journal.sqlite');
  const index = new JournalIndex(config.journal.index);
  setJournalIndex(index);
  setActivityStore(new ActivityStore());
  t.after(() => {
    config.watch.roots = previous.roots;
    config.watch.browserDropFolder = previous.drop;
    config.journal.index = previous.file;
    setJournalIndex(previous.index);
    setActivityStore(previous.activity);
    index.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as TranscriptionDocument;
  const write = (file: string, json: TranscriptionDocument) => {
    fs.writeFileSync(file, JSON.stringify(json));
    index.upsertSidecar(file);
  };
  function save(name: string, status: MayDoStatus, entryId?: string): { file: string; id: string; entryId?: string } {
    const file = path.join(library, name + '.json');
    const text = 'Call the supplier about the new bracket.';
    const now = '2026-12-20T10:00:00.000Z';
    const item: MayDo = {
      id: 'action-1', title: 'Call the supplier', status, verb: 'call', sourceQuote: text,
      start: 6, end: 10, createdAt: now, updatedAt: now,
    };
    write(file, { entryId, text, displayTitle: name, mayDos: [item], segments: [{ start: 6, end: 10, text }] });
    return { file, id: item.id, entryId };
  }
  return { root, library, read, write, save, groups: path.join(root, '.dictawhisper', 'maydo-groups.json') };
}

test('group writes use stable identities, leave each decision intact and return its live status', t => {
  const { save, read, groups } = fixture(t);
  const left = save('2026-12-19_Field note', 'suggested');
  const right = save('2026-12-20_Call recap', 'done', 'recap');
  const other = save('2026-12-21_Supplier note', 'dismissed');
  const before = read(left.file).mayDos;
  const alreadyIdentified = fs.readFileSync(right.file, 'utf8');
  const initial = openMayDoGroup(left);
  assert.deepEqual(initial, { revision: 'empty', group: null });
  assert.equal(read(left.file).entryId, undefined);
  assert.equal(fs.existsSync(groups), false);
  assert.throws(() => changeMayDoGroup({ action: 'save', revision: 'empty', anchor: left, members: [right, other] }), { status: 400 });
  assert.equal(read(other.file).entryId, undefined);

  const created = changeMayDoGroup({ action: 'save', revision: initial.revision, anchor: left, members: [left, right] });
  assert.ok(created.group);
  assert.equal(created.group.members[0].entryId, read(left.file).entryId);
  assert.deepEqual(read(left.file).mayDos, before);
  assert.equal(fs.readFileSync(right.file, 'utf8'), alreadyIdentified);
  assert.deepEqual(created.group.members.map(member => member.item?.status), ['suggested', 'done']);
  assert.equal(describeMayDoGroups(listMayDoWorklist({ status: 'suggested' }).items)[0]?.groupSize, 2);
  assert.equal(openMayDoGroup(right).group?.id, created.group.id);
  assert.doesNotMatch(fs.readFileSync(groups, 'utf8'), /sourceQuote|status|Call the supplier about/);
  assert.deepEqual(changeMayDoGroup({ action: 'save', revision: created.revision, anchor: right, members: [right, left] }), created);
  assert.throws(() => changeMayDoGroup({ action: 'save', revision: 'empty', anchor: left, members: [left, other] }), { code: 'stale_groups' });
  assert.throws(() => changeMayDoGroup({ action: 'save', revision: created.revision, anchor: other, members: [other, right] }), { code: 'group_conflict' });
  assert.equal(read(other.file).entryId, undefined);

  patchTranscription(left.file, { mayDo: { id: left.id, status: 'selected', expectedStatus: 'suggested' } });
  assert.deepEqual(openMayDoGroup(right).group?.members.map(member => member.item?.status), ['selected', 'done']);
  const ungrouped = changeMayDoGroup({ action: 'ungroup', revision: created.revision, anchor: right });
  assert.equal(ungrouped.group, null);
  assert.equal(describeMayDoGroups(listMayDoWorklist({ status: 'selected' }).items)[0]?.groupSize, undefined);
  assert.equal(read(left.file).mayDos?.[0].status, 'selected');
  assert.equal(read(right.file).mayDos?.[0].status, 'done');
});

test('group links survive recording moves and unavailable members can be retained or removed', async t => {
  const { library, save, read, write } = fixture(t);
  const a = save('2026-12-18_Source', 'dismissed', 'source');
  const b = save('2026-12-19_Follow-up', 'selected', 'follow-up');
  const c = save('2026-12-20_Third', 'suggested', 'third');
  const saved = changeMayDoGroup({ action: 'save', revision: 'empty', anchor: a, members: [a, b, c] });
  const moved = path.join(library, '2026-12-19_Renamed.json');
  await moveEntryBundle(b.file, moved);
  assert.equal(openMayDoGroup(a).group?.members[1].item?.file, moved);
  const trashed = await moveToTrash(moved);
  assert.equal(openMayDoGroup(a).group?.members[1].item, null);
  assert.equal(openMayDoGroup(a).group?.members[1].title, 'Call the supplier');
  assert.equal(openMayDoGroup(b).group?.id, saved.group?.id);
  assert.equal(changeMayDoGroup({ action: 'save', revision: saved.revision, anchor: a, members: [a, b, c] }).revision, saved.revision);

  await restoreTrash(trashed.trashId);
  assert.equal(openMayDoGroup(a).group?.members[1].item?.status, 'selected');
  const original = read(moved);
  write(moved, { ...original, mayDos: original.mayDos?.map(item => ({ ...item, id: 'replacement', status: 'suggested' })) });
  assert.equal(openMayDoGroup(a).group?.members[1].item, null);
  const updated = changeMayDoGroup({ action: 'save', revision: saved.revision, anchor: a, members: [a, c] });
  assert.deepEqual(updated.group?.members.map(member => member.entryId), ['source', 'third']);
  assert.throws(() => changeMayDoGroup({ action: 'save', revision: updated.revision, anchor: a, members: [a, b] }), { code: 'maydo_unavailable' });
  assert.equal(read(moved).mayDos?.[0].status, 'suggested');
});

test('group routes reject malformed requests and preserve a damaged store', async t => {
  const { save, groups } = fixture(t);
  const a = save('2026-12-19_Field note', 'selected', 'field');
  const b = save('2026-12-20_Call recap', 'dismissed', 'recap');
  const app = express();
  app.use(express.json());
  for (const route of mayDoGroupRoutes) {
    if (route.method === 'GET') app.get(route.path, route.handler);
    else app.post(route.path, route.handler);
  }
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject));
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = `http://127.0.0.1:${address.port}/notes/may-dos/group`;
  const post = (value: object) => fetch(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value),
  });
  assert.equal((await fetch(`${endpoint}?entryId=field&id=action-1&id=action-2`)).status, 400);
  assert.equal((await post({ action: 'save', revision: 'empty', anchor: a, members: [a, a] })).status, 400);
  const response = await post({ action: 'save', revision: 'empty', anchor: a, members: [a, b] });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const first = await response.json();
  const stillOpen = await fetch(`${endpoint}?entryId=recap&id=action-1`);
  assert.deepEqual(await stillOpen.json(), first);
  fs.writeFileSync(groups, 'unreadable fixture');
  const rejected = await post({ action: 'ungroup', revision: first.revision, anchor: a });
  assert.equal(rejected.status, 500);
  assert.equal(fs.readFileSync(groups, 'utf8'), 'unreadable fixture');
});
