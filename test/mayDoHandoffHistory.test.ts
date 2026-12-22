import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express from 'express';
import { config } from '../src/config.ts';
import { getJournalIndex, JournalIndex, setJournalIndex } from '../src/lib/journalIndexLib.ts';
import { listMayDoHandoffHistory, recordMayDoHandoffReceipt } from '../src/lib/mayDoHandoffHistoryLib.ts';
import { mayDoHandoffHistoryRoutes } from '../src/mayDoHandoffHistoryRoutes.ts';
import type { MayDo, MayDoStatus, TranscriptionDocument } from '../src/types/transcription.ts';

const first = '2026-12-21T10:00:00.000Z';
const second = '2026-12-21T10:01:00.000Z';
const third = '2026-12-21T10:02:00.000Z';
const quote = 'The source excerpt remains in the journal only.';
const demo = { origin: 'http://localhost:12380', archiveId: 'demo', archiveLabel: 'Demo' };
const personal = { ...demo, archiveId: 'personal', archiveLabel: 'Personal' };

function action(id: string, status: MayDoStatus = 'selected'): MayDo {
  return { id, title: `Action ${id}`, verb: 'visit', status, sourceQuote: quote, createdAt: first, updatedAt: first, start: 1, end: 4 };
}

function receipt(destination: typeof demo, entryId: string, actions: MayDo[], exportedAt = first) {
  const items = actions.map(({ id, status, title }) => ({ entryId, id, status, title, recordingTitle: 'First recording' }));
  return { destination, sent: { exportedAt, items }, snapshots: items.map(({ entryId, id, status }) => ({ entryId, id, status, exportedAt })) };
}

function journal(t: TestContext) {
  const temp = fs.realpathSync(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(temp, 'dw-handoff-history-'));
  const root = path.join(directory, 'journal');
  const previous = { roots: config.watch.roots, index: config.journal.index, active: getJournalIndex() };
  fs.mkdirSync(root);
  config.watch.roots = [root];
  config.journal.index = path.join(directory, 'index.sqlite');
  const index = new JournalIndex(config.journal.index);
  let clock = Date.parse(first);
  setJournalIndex(index);
  t.after(() => {
    config.watch.roots = previous.roots;
    config.journal.index = previous.index;
    setJournalIndex(previous.active);
    index.close();
    assert.equal(path.dirname(fs.realpathSync(directory)), temp);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  function put(entryId: string, actions: MayDo[], name = entryId) {
    const file = path.join(root, `${name}.json`);
    const json: TranscriptionDocument = { entryId, text: quote, displayTitle: name, mayDos: actions, segments: [{ start: 1, end: 4, text: quote }] };
    fs.writeFileSync(file, JSON.stringify(json));
    const changedAt = new Date(clock += 1000);
    fs.utimesSync(file, changedAt, changedAt);
    assert.ok(index.upsertSidecar(file));
    return file;
  }
  const savedFile = path.join(directory, '.dictawhisper', 'maydo-handoff-history.json');
  return { root, index, put, savedFile };
}

test('history follows recording identity, retains unavailable receipts, and compares separately per archive', t => {
  const { root, index, put, savedFile } = journal(t);
  assert.deepEqual(listMayDoHandoffHistory({}), { destinations: [], items: [], nextCursor: null, total: 0 });
  assert.equal(fs.existsSync(savedFile), false);
  const sent = action('buy');
  const current = { ...sent, status: 'done' as const };
  const file = put('first', [current]);
  const bytesBefore = fs.readFileSync(file, 'utf8');
  assert.deepEqual(recordMayDoHandoffReceipt(receipt(demo, 'first', [sent])), { recorded: 1 });
  assert.deepEqual(recordMayDoHandoffReceipt(receipt({ ...demo, origin: `${demo.origin}/` }, 'first', [sent])), { recorded: 0 });
  assert.deepEqual(recordMayDoHandoffReceipt(receipt(personal, 'first', [current])), { recorded: 1 });
  assert.deepEqual(recordMayDoHandoffReceipt(receipt({ ...demo, origin: 'https://other.example' }, 'first', [sent])), { recorded: 1 });
  assert.equal(fs.readFileSync(file, 'utf8'), bytesBefore);
  const savedBytes = fs.readFileSync(savedFile, 'utf8');
  assert.equal(savedBytes.includes(quote), false);
  assert.equal(savedBytes.includes(root), false);

  const moved = path.join(root, 'moved.json');
  fs.renameSync(file, moved);
  index.removeSidecar(file);
  assert.ok(index.upsertSidecar(moved));
  const page = listMayDoHandoffHistory({ state: 'changed' });
  assert.equal(page.destinations.length, 3);
  assert.equal(page.total, 2);
  assert.ok(page.items.every(row => row.current?.file === moved && row.current?.status === 'done' && row.sentStatus === 'selected'));
  const personalDestination = page.destinations.find(item => item.archiveId === personal.archiveId)!;
  assert.equal(personalDestination.changed, 0);
  assert.equal(listMayDoHandoffHistory({ destination: personalDestination.id, state: 'current' }).total, 1);

  index.removeSidecar(moved);
  const missing = listMayDoHandoffHistory({ state: 'unavailable' });
  assert.equal(missing.total, 3);
  assert.ok(missing.items.every(row => row.current === null && row.title === sent.title && row.recordingTitle === 'First recording'));
  assert.equal(fs.readFileSync(savedFile, 'utf8'), savedBytes);
});

test('receipt validation is atomic and newer archive snapshots cannot be overwritten by a late acknowledgment', t => {
  const { put, savedFile } = journal(t);
  const sent = action('a');
  put('recording', [sent]);
  const initial = receipt(demo, 'recording', [sent]);
  const withNewerArchiveSnapshot = { ...initial, snapshots: [{ ...initial.snapshots[0], status: 'dismissed', exportedAt: second }] };
  assert.deepEqual(recordMayDoHandoffReceipt(withNewerArchiveSnapshot), { recorded: 1 });
  assert.deepEqual(recordMayDoHandoffReceipt(initial), { recorded: 0 });
  const newer = receipt(demo, 'recording', [sent], third);
  assert.deepEqual(recordMayDoHandoffReceipt(newer), { recorded: 1 });
  assert.deepEqual(recordMayDoHandoffReceipt(withNewerArchiveSnapshot), { recorded: 0 });
  assert.equal(listMayDoHandoffHistory({}).items[0].sentStatus, 'selected');
  const bytes = fs.readFileSync(savedFile, 'utf8');

  for (const value of [
    { ...initial, snapshots: [] },
    { ...initial, snapshots: [{ ...initial.snapshots[0], id: 'b' }] },
    { ...initial, snapshots: [initial.snapshots[0], initial.snapshots[0]] },
    { ...initial, snapshots: [{ ...initial.snapshots[0], status: 'done' }] },
    { ...newer, snapshots: initial.snapshots },
    { ...initial, destination: { ...demo, origin: 'javascript:alert(1)' } },
    { ...initial, destination: { ...demo, origin: 'http://user:pass@localhost' } },
  ]) assert.throws(() => recordMayDoHandoffReceipt(value), { status: 400, code: 'invalid_receipt' });
  assert.throws(() => recordMayDoHandoffReceipt({ ...initial, snapshots: [{ ...initial.snapshots[0], status: 'done', exportedAt: third }] }), { status: 409, code: 'receipt_conflict' });
  assert.equal(fs.readFileSync(savedFile, 'utf8'), bytes);
});

test('paging covers the tracked scope and rejects a cursor after a status change', t => {
  const { put } = journal(t);
  const sent = Array.from({ length: 55 }, (_, i) => action(`action-${i}`));
  const current = sent.map(row => ({ ...row, status: 'done' as const }));
  put('many', current);
  recordMayDoHandoffReceipt(receipt(demo, 'many', sent.slice(0, 50)));
  recordMayDoHandoffReceipt(receipt(demo, 'many', sent.slice(50)));
  const destination = listMayDoHandoffHistory({}).destinations[0].id;
  const scope = { destination, state: 'changed', limit: '50' };
  const page = listMayDoHandoffHistory(scope);
  assert.equal(page.total, 55);
  assert.equal(page.destinations[0].changed, 55);
  assert.equal(page.items.length, 50);
  assert.ok(page.nextCursor);
  assert.equal(listMayDoHandoffHistory({ ...scope, cursor: page.nextCursor }).items.length, 5);
  assert.throws(() => listMayDoHandoffHistory({ ...scope, state: 'unavailable', cursor: page.nextCursor }), { code: 'invalid_cursor' });
  // Change the real status and make the notes revision advance beyond the existing page.
  put('many', [sent[0], ...current.slice(1)]);
  assert.throws(() => listMayDoHandoffHistory({ ...scope, cursor: page.nextCursor }), { code: 'cursor_expired' });
  assert.equal(listMayDoHandoffHistory(scope).total, 54);

  // Ambiguous action IDs remain in history without being eligible for resend.
  put('many', [sent[0], current[0], ...current.slice(1)]);
  const ambiguous = listMayDoHandoffHistory({ destination, state: 'unavailable' });
  assert.equal(ambiguous.total, 1);
  assert.equal(ambiguous.items[0].id, sent[0].id);
  assert.equal(ambiguous.items[0].current, null);
});

test('history endpoints opt into uncached queries and preserve unreadable disk data', async t => {
  const { put, savedFile } = journal(t);
  const sent = action('sample');
  put('recording', [sent]);
  const server = express().use(express.json());
  for (const route of mayDoHandoffHistoryRoutes) {
    if (route.method === 'GET') server.get(route.path, route.handler);
    else server.post(route.path, route.handler);
  }
  const app = server.listen(0, '127.0.0.1');
  t.after(() => {
    app.closeAllConnections();
    return new Promise<void>(resolve => app.close(() => resolve()));
  });
  await new Promise<void>((resolve, reject) => app.once('listening', resolve).once('error', reject));
  const address = app.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}/notes/may-dos/handoff/`;
  const postReceipt = () => fetch(`${base}receipt`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(receipt(demo, 'recording', [sent])),
  });
  const posted = await postReceipt();
  assert.equal(posted.status, 200);
  assert.deepEqual(await posted.json(), { recorded: 1 });
  const list = await fetch(`${base}history?state=current`);
  assert.equal(list.headers.get('cache-control'), 'no-store');
  assert.equal((await list.json()).total, 1);
  fs.writeFileSync(savedFile, '{broken');
  const blocked = await postReceipt();
  assert.equal(blocked.status, 500);
  assert.equal((await blocked.json()).code, 'tracking_unreadable');
  assert.equal(fs.readFileSync(savedFile, 'utf8'), '{broken');
});
