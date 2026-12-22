import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
import { changeJournalThread, listJournalThreads, openJournalBrief, openJournalThread } from '../src/lib/journalThreadLib.ts';
import { referenceForPassage } from '../src/lib/passageEvidenceLib.ts';
import { removeMoment, saveMoment } from '../src/lib/savedMomentLib.ts';
import type { JournalAnswerSource } from '../src/shared/journalAnswer.ts';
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
  function answerSource(file: string, id = 'S1'): JournalAnswerSource {
    const reference = referenceForPassage(file, read(file), 'original', 0);
    assert.ok(reference);
    return { id, file, reference, title: 'Client title', day: '1900-02-03' };
  }
  return { root, library, index, save, read, answerSource, threads: path.join(root, '.dictawhisper', 'threads.json') };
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
  const { answerSource, save, threads } = fixture(t);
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

  const source = answerSource(save('2026-12-03_Drain'));
  const requestId = randomUUID();
  const claims = [{ text: 'Review the drainage plan.', sourceIds: [source.id] }];
  const briefSave = await post({ action: 'create-brief', revision: created.revision, threadId: created.thread.id,
    requestId, title: 'Plans', claims, sources: [source] });
  assert.equal(briefSave.status, 200);
  const briefResult = await briefSave.json();
  assert.equal(briefResult.thread.briefs[0].title, 'Plans');
  const briefURL = `${endpoint}/brief?threadId=${created.thread.id}&briefId=${requestId}`;
  const briefResponse = await fetch(briefURL);
  assert.equal(briefResponse.status, 200);
  assert.equal(briefResponse.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await briefResponse.json()).brief.claims, claims);
  assert.equal((await fetch(`${briefURL}&briefId=${requestId}`)).status, 400);

  fs.writeFileSync(threads, 'unreadable fixture');
  const repair = await post({ action: 'create', revision: 'empty', title: 'Three' });
  assert.equal(repair.status, 500);
  assert.equal(fs.readFileSync(threads, 'utf8'), 'unreadable fixture');
});

test('a selected Ask citation creates a durable brief and retry keeps later editorial changes', t => {
  const { library, save, read, answerSource, threads } = fixture(t);
  const file = save('2026/12/2026-12-03_Field notes', { displayTitle: 'Field notes' });
  const unselected = save('Unselected recording');
  const source = answerSource(file);
  const other = answerSource(unselected, 'S2');
  const requestId = randomUUID();
  const claims = [{ text: 'Review the latest measurements.', sourceIds: ['S1'] }];
  const request = { action: 'create-brief', revision: 'empty', requestId, newThreadTitle: 'Field work',
    title: ' Follow-up ', claims, sources: [source, other] };
  const stored = changeJournalThread(request);
  const threadId = stored.thread?.id;
  assert.ok(threadId);
  assert.equal(stored.briefId, requestId);
  assert.deepEqual(stored.thread?.items, []);
  assert.equal(stored.thread?.itemCount, 0);
  assert.equal(stored.threads[0].briefCount, 1);
  assert.equal(stored.thread?.briefs[0].sourceCount, 1);
  assert.equal(read(unselected).entryId, undefined);
  const savedJson = fs.readFileSync(threads, 'utf8');
  assert.equal(savedJson.includes(library), false);
  assert.equal(savedJson.includes('Client title'), false);
  assert.equal(savedJson.includes('1900-02-03'), false);

  const initial = openJournalBrief(threadId, requestId);
  assert.equal(initial.brief.title, 'Follow-up');
  assert.deepEqual(initial.brief.claims, claims);
  assert.equal(initial.brief.sources.length, 1);
  assert.equal(initial.brief.sources[0].title, 'Field notes');
  assert.equal(initial.brief.sources[0].day, '2026-12-03');
  assert.equal(initial.brief.sources[0].reference?.entryId, read(file).entryId);
  assert.equal(initial.brief.sources[0].start, source.reference.start);

  const edit = { action: 'edit-brief', threadId, briefId: requestId, revision: initial.revision, title: 'Reviewed',
    claims: [{ text: 'Review the plan and measurements.', sourceIds: ['S1'] }, { text: 'Bring the notebook.', sourceIds: [] }] };
  assert.throws(() => changeJournalThread({ ...edit, claims: [{ text: 'Missing source.', sourceIds: ['S2'] }] }), { status: 400 });
  const edited = changeJournalThread(edit);
  assert.notEqual(edited.revision, stored.revision);
  const reopened = openJournalBrief(threadId, requestId).brief;
  assert.deepEqual(reopened.claims, edit.claims);
  assert.equal(reopened.title, 'Reviewed');
  assert.deepEqual(reopened.sources, initial.brief.sources);
  const retry = changeJournalThread(request);
  assert.equal(retry.revision, edited.revision);
  assert.equal(retry.thread?.briefs.length, 1);
  assert.equal(retry.thread?.briefs[0].title, 'Reviewed');
  assert.throws(() => changeJournalThread({ ...request, title: 'Changed replay' }), { status: 409 });
  assert.throws(() => changeJournalThread(edit), { status: 409 });
});

test('brief creation verifies all selected passages and their audio before assigning a legacy identity', t => {
  const { root, save, read, answerSource, threads } = fixture(t);
  const first = save('First recording');
  const second = save('Second recording');
  const sources = [answerSource(first), answerSource(second, 'S2')];
  const request = { action: 'create-brief', revision: 'empty', requestId: randomUUID(), newThreadTitle: 'Shared work',
    title: 'The plan', claims: [{ text: 'Confirm the plans.', sourceIds: ['S1', 'S2'] }], sources };
  assert.throws(() => changeJournalThread({ ...request, sources: [sources[0], {
    ...sources[1], reference: { ...sources[1].reference, quote: 'Fabricated excerpt.' },
  }] }), { status: 409 });
  assert.throws(() => changeJournalThread({ ...request, sources: [sources[0], {
    ...sources[1], file: path.join(root, 'outside.json'),
  }] }), { status: 403 });
  fs.appendFileSync(second.slice(0, -5) + '.wav', 'changed');
  assert.throws(() => changeJournalThread(request), { status: 409 });
  assert.equal(read(first).entryId, undefined);
  assert.equal(read(second).entryId, undefined);
  assert.equal(fs.existsSync(threads), false);
  assert.deepEqual(listJournalThreads(), { revision: 'empty', threads: [] });
});

test('a brief follows its recording and keeps the old quote when a jump or playback is unavailable', async t => {
  const { library, index, save, read, answerSource } = fixture(t);
  const file = save('2026-12-03_Drain');
  const source = answerSource(file);
  const requestId = randomUUID();
  const created = changeJournalThread({ action: 'create-brief', revision: 'empty', requestId, newThreadTitle: 'Drain work',
    title: 'Decision', claims: [{ text: 'Review the drainage plan.', sourceIds: ['S1'] }], sources: [source] });
  const threadId = created.thread?.id;
  assert.ok(threadId);
  const open = () => openJournalBrief(threadId, requestId).brief.sources[0];
  const moved = path.join(library, '2026-12-03_Drain relocated.json');
  await moveEntryBundle(file, moved);
  assert.equal(open().file, moved);
  assert.equal(open().state, 'current');
  assert.equal(open().reference?.quote, source.reference.quote);

  const current = read(moved);
  const text = 'Reprocessed words from the same original audio.';
  fs.writeFileSync(moved, JSON.stringify({ ...current, text, segments: [{ start: 40, end: 44, text }] }));
  index.upsertSidecar(moved);
  const stale = open();
  assert.equal(stale.state, 'stale');
  assert.equal(stale.reference, null);
  assert.equal(stale.start, source.reference.start);
  assert.equal(stale.audioRevision, source.reference.audioRevision);
  assert.equal(stale.quote, source.reference.quote);

  fs.appendFileSync(moved.slice(0, -5) + '.wav', 'a different audio revision');
  const changed = open();
  assert.equal(changed.state, 'stale');
  assert.equal(changed.start, null);
  assert.equal(changed.audioRevision, null);
  assert.equal(changed.file, moved);
  assert.equal(changed.quote, source.reference.quote);

  fs.writeFileSync(moved, JSON.stringify(current));
  index.upsertSidecar(moved);
  const exactTextChangedAudio = open();
  assert.equal(exactTextChangedAudio.state, 'stale');
  assert.equal(exactTextChangedAudio.reference?.quote, source.reference.quote);
  assert.equal(exactTextChangedAudio.reference?.start, null);
  assert.equal(exactTextChangedAudio.reference?.audioRevision, null);
  assert.equal(exactTextChangedAudio.start, null);
  assert.equal(exactTextChangedAudio.audioRevision, null);

  await moveToTrash(moved);
  const unavailable = open();
  assert.equal(unavailable.state, 'unavailable');
  assert.equal(unavailable.file, undefined);
  assert.equal(unavailable.quote, source.reference.quote);
});
