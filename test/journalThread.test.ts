import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express from 'express';
import { config } from '../src/config.ts';
import { journalThreadRoutes } from '../src/journalThreadRoutes.ts';
import { ActivityStore, activity, setActivityStore } from '../src/lib/activityLib.ts';
import { moveEntryBundle, moveToTrash, restoreTrash } from '../src/lib/entryBundleLib.ts';
import { JournalIndex, getJournalIndex, setJournalIndex } from '../src/lib/journalIndexLib.ts';
import { changeJournalThread, listJournalThreads, openJournalThread } from '../src/lib/journalThreadLib.ts';
import { referenceForPassage } from '../src/lib/passageEvidenceLib.ts';
import { removeMoment, saveMoment } from '../src/lib/savedMomentLib.ts';
import type { TranscriptionDocument } from '../src/types/transcription.ts';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-thread-'));
  const library = path.join(root, 'library');
  const db = path.join(root, 'journal.sqlite');
  fs.mkdirSync(library);
  const original = { roots: config.watch.roots, drop: config.watch.browserDropFolder, db: config.journal.index, index: getJournalIndex(), activity };
  config.watch.roots = [library];
  config.watch.browserDropFolder = library;
  config.journal.index = db;
  const index = new JournalIndex(db);
  setJournalIndex(index);
  setActivityStore(new ActivityStore());
  t.after(() => {
    config.watch.roots = original.roots;
    config.watch.browserDropFolder = original.drop;
    config.journal.index = original.db;
    setActivityStore(original.activity);
    setJournalIndex(original.index);
    index.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function save(name: string, json: Partial<TranscriptionDocument> = {}) {
    const file = path.join(library, name + '.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const text = 'Check the drainage plan and review the last measurements.';
    fs.writeFileSync(file, JSON.stringify({ text, segments: [{ start: 10, end: 16, text }], ...json }));
    fs.writeFileSync(file.slice(0, -5) + '.wav', 'synthetic audio');
    index.upsertSidecar(file);
    return file;
  }
  const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as TranscriptionDocument;
  return { root, library, index, save, read, threads: path.join(root, '.dictawhisper', 'threads.json') };
}

test('manual thread edits use durable IDs and revisions and keep recording date precision', t => {
  const { root, save, read, threads } = fixture(t);
  const named = save('2026-12-14_Field notes');
  const partial = save('2026/12/Notes with month only');
  const unknown = save('Notes with unknown date');
  const outside = path.join(root, 'outside.json');
  fs.writeFileSync(outside, JSON.stringify({ text: 'Outside this library.' }));
  assert.deepEqual(listJournalThreads(), { revision: 'empty', threads: [] });
  assert.equal(fs.existsSync(threads), false);
  assert.throws(() => changeJournalThread({ action: 'create', revision: 'empty', title: 'Gardens', item: { file: outside } }), { status: 403 });
  assert.equal(fs.existsSync(threads), false);
  assert.equal(read(unknown).entryId, undefined);

  const created = changeJournalThread({ action: 'create', revision: 'empty', title: ' Gardens ', item: { file: unknown } });
  assert.ok(created.thread);
  const threadId = created.thread.id;
  assert.equal(created.thread.title, 'Gardens');
  assert.equal(created.thread.items[0].entryId, read(unknown).entryId);
  assert.equal(created.thread.items[0].day, null);
  assert.equal(created.thread.items[0].month, null);
  assert.throws(() => changeJournalThread({ action: 'add', revision: 'empty', threadId, item: { file: named } }), { status: 409 });
  assert.equal(read(named).entryId, undefined);
  const first = changeJournalThread({ action: 'add', revision: created.revision, threadId, item: { file: named } });
  const second = changeJournalThread({ action: 'add', revision: first.revision, threadId, item: { file: partial } });
  assert.ok(second.thread);
  assert.deepEqual(second.thread.items.map(item => [item.file, item.day, item.month]), [
    [named, '2026-12-14', null], [partial, null, '2026-12'], [unknown, null, null],
  ]);
  const duplicate = changeJournalThread({ action: 'add', revision: second.revision, threadId, item: { entryId: read(named).entryId } });
  assert.equal(duplicate.revision, second.revision);
  assert.equal(duplicate.thread?.itemCount, 3);
  assert.throws(() => changeJournalThread({ action: 'create', revision: second.revision, title: 'gardens' }), { status: 409 });
  const renamed = changeJournalThread({ action: 'rename', revision: second.revision, threadId, title: 'Workshop' });
  assert.equal(openJournalThread(threadId).thread.title, 'Workshop');
  const removed = changeJournalThread({ action: 'remove', revision: renamed.revision, threadId, itemId: second.thread.items[0].id });
  assert.equal(removed.thread?.itemCount, 2);
  const savedRecording = fs.readFileSync(named, 'utf8');
  const deleted = changeJournalThread({ action: 'delete', revision: removed.revision, threadId });
  assert.deepEqual(deleted.threads, []);
  assert.deepEqual(listJournalThreads(), deleted);
  assert.equal(fs.readFileSync(named, 'utf8'), savedRecording);
  assert.throws(() => openJournalThread(threadId), { status: 404 });
  assert.deepEqual(fs.readdirSync(path.dirname(threads)), ['threads.json']);
});

test('recording and moment links follow a bundle move and retain recovery after Trash or removal', async t => {
  const { library, index, save, read, threads } = fixture(t);
  const file = save('2026-12-03_Drain');
  const reference = referenceForPassage(file, read(file), 'original', 0);
  assert.ok(reference);
  const moment = saveMoment({ file, passage: reference, label: 'Decide on the drain' });
  const create = changeJournalThread({ action: 'create', revision: 'empty', title: 'Drain work', item: { entryId: moment.entryId, momentId: moment.id } });
  assert.ok(create.thread);
  const id = create.thread.id;
  const add = changeJournalThread({ action: 'add', revision: create.revision, threadId: id, item: { file } });
  assert.equal(add.thread?.items.find(item => item.momentId)?.moment?.start, 10);
  const tags = fs.readFileSync(threads, 'utf8');
  assert.equal(tags.includes(library), false);
  assert.equal(tags.includes(reference.quote), false);

  const moved = path.join(library, '2026-12-03_Renamed.json');
  await moveEntryBundle(file, moved);
  assert.ok(openJournalThread(id).thread.items.every(item => item.file === moved && item.state === 'current'));
  const current = read(moved);
  const text = 'Different recorded speech here.';
  fs.writeFileSync(moved, JSON.stringify({ ...current, text, segments: [{ start: 10, end: 16, text }] }));
  index.upsertSidecar(moved);
  const stale = openJournalThread(id).thread.items.find(item => item.momentId);
  assert.equal(stale?.state, 'stale');
  assert.equal(stale?.moment?.start, 10);
  assert.equal(stale?.moment?.reference, null);

  const deleted = await moveToTrash(moved);
  assert.ok(openJournalThread(id).thread.items.every(item => item.state === 'unavailable' && item.reason?.includes('in Trash') && !item.file));
  await restoreTrash(deleted.trashId);
  removeMoment({ entryId: moment.entryId, id: moment.id });
  const restored = openJournalThread(id).thread.items.find(item => item.momentId);
  assert.equal(restored?.state, 'stale');
  assert.equal(restored?.file, moved);
  assert.match(restored?.reason || '', /saved moment was removed/i);
  assert.equal(fs.readFileSync(threads, 'utf8'), tags);
});

test('thread endpoints reject stale edits and preserve unreadable thread storage', async t => {
  const { threads } = fixture(t);
  const app = express();
  app.use(express.json());
  for (const route of journalThreadRoutes) {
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
  const endpoint = `http://127.0.0.1:${address.port}/notes/threads`;
  const post = (value: object) => fetch(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value),
  });
  const first = await post({ action: 'create', revision: 'empty', title: 'One' });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  const created = await first.json();
  const concurrent = await post({ action: 'rename', revision: 'empty', threadId: created.thread.id, title: 'Two' });
  assert.equal(concurrent.status, 409);
  assert.match((await concurrent.json()).error, /refresh/i);
  const saved = await fetch(`${endpoint}/open?id=${created.thread.id}`);
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).thread.title, 'One');
  assert.equal((await fetch(`${endpoint}/open?id=${created.thread.id}&id=${created.thread.id}`)).status, 400);

  fs.writeFileSync(threads, 'unreadable fixture');
  const repair = await post({ action: 'create', revision: 'empty', title: 'Three' });
  assert.equal(repair.status, 500);
  assert.equal(fs.readFileSync(threads, 'utf8'), 'unreadable fixture');
});
