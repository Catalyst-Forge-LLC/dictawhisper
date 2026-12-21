import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express from 'express';
import { config } from '../src/config.ts';
import { mayDoHandoffRoutes } from '../src/mayDoHandoffRoutes.ts';
import { ActivityStore, activity, setActivityStore } from '../src/lib/activityLib.ts';
import { getJournalIndex, JournalIndex, setJournalIndex } from '../src/lib/journalIndexLib.ts';
import { buildMayDoHandoff } from '../src/lib/mayDoHandoffLib.ts';
import { MAY_DO_VERSION, mayDoSourceHash } from '../src/lib/mayDoLib.ts';
import { MAX_MAY_DO_HANDOFF_ITEMS } from '../src/shared/mayDoHandoff.ts';
import type { MayDo, MayDoStatus, TranscriptionDocument } from '../src/types/transcription.ts';

const origin = 'http://127.0.0.1:7777';
const day = '2026-12-21';
const now = `${day}T10:00:00.000Z`;
const quote = 'Call the supplier about the bracket.';
const unrelated = 'Other transcript words should remain in the journal.';
const text = `${quote} ${unrelated}`;

function action(id: string, status: MayDoStatus): MayDo {
  return { id, status, title: `Call the supplier ${id}`, verb: 'call', sourceQuote: quote,
    start: 10, end: 25, createdAt: now, updatedAt: now };
}

function fixture(t: TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-maydo-handoff-'));
  const root = path.join(directory, 'journal');
  fs.mkdirSync(root);
  const before = { roots: config.watch.roots, drop: config.watch.browserDropFolder, index: getJournalIndex(), activity };
  config.watch.roots = [root];
  config.watch.browserDropFolder = root;
  const index = new JournalIndex(path.join(directory, 'journal.sqlite'));
  setJournalIndex(index);
  setActivityStore(new ActivityStore());
  t.after(() => {
    config.watch.roots = before.roots;
    config.watch.browserDropFolder = before.drop;
    setJournalIndex(before.index);
    setActivityStore(before.activity);
    index.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const read = (file: string): TranscriptionDocument => JSON.parse(fs.readFileSync(file, 'utf8'));
  const write = (file: string, json: TranscriptionDocument) => {
    fs.writeFileSync(file, JSON.stringify(json));
    assert.ok(index.upsertSidecar(file));
  };
  function put(name: string, actions: MayDo[], options: Partial<TranscriptionDocument> = {}) {
    const file = path.join(root, `${day} ${name}.json`);
    write(file, { text, displayTitle: name, mayDos: actions, segments: [{ start: 10, end: 25, text }], mayDoExtraction: {
      version: MAY_DO_VERSION, sourceKind: 'original', sourceHash: mayDoSourceHash(text), createdAt: now,
    }, ...options });
    return file;
  }
  return { put, read, write, directory, index, root };
}

test('handoff exports only reviewed actions and stable source links, with the saved status of each action', t => {
  const { put, read, write, root, index } = fixture(t);
  const reviewed = [action('selected', 'selected'), action('ignored', 'suggested')];
  const source = put('Source', reviewed);
  const done = action('done & reviewed', 'done');
  const followUp = put('Follow-up', [done], { entryId: 'follow-up', mayDoExtraction: {
    version: MAY_DO_VERSION, sourceKind: 'original', sourceHash: mayDoSourceHash('Old source words.'), createdAt: now,
  } });
  const before = fs.readFileSync(followUp, 'utf8');
  const input = { origin, items: [
    { file: source, id: reviewed[0].id, expectedStatus: 'selected' },
    { entryId: 'follow-up', id: done.id, expectedStatus: 'done' },
  ] };
  const bundle = buildMayDoHandoff(input);
  assert.equal(bundle.schema, 'dictawhisper.maydo-handoff');
  assert.equal(bundle.version, 1);
  assert.equal(bundle.exportedAt, new Date(bundle.exportedAt).toISOString());
  const entryId = read(source).entryId;
  assert.ok(entryId);
  assert.deepEqual(bundle.items, [
    { entryId, id: reviewed[0].id, title: reviewed[0].title, status: 'selected', recordingTitle: 'Source', day, sourceQuote: quote,
      sourceUrl: `${origin}/?view=maydos&sourceEntry=${entryId}&sourceMayDo=selected`, sourceKind: 'passage' },
    { entryId: 'follow-up', id: done.id, title: done.title, status: 'done', recordingTitle: 'Follow-up', day, sourceQuote: quote,
      sourceUrl: `${origin}/?view=maydos&sourceEntry=follow-up&sourceMayDo=done+%26+reviewed`, sourceKind: 'entry' },
  ]);
  assert.equal(JSON.stringify(bundle).includes(unrelated), false);
  assert.equal(JSON.stringify(bundle).includes(root), false);
  assert.deepEqual(read(source).mayDos, reviewed);
  assert.equal(fs.readFileSync(followUp, 'utf8'), before);
  assert.deepEqual(buildMayDoHandoff(input).items, bundle.items);

  const moved = path.join(root, `${day} Moved.json`);
  fs.renameSync(source, moved);
  index.removeSidecar(source);
  assert.ok(index.upsertSidecar(moved));
  const updated = read(moved);
  write(moved, { ...updated, mayDos: updated.mayDos?.map(item => item.id === 'selected' ? { ...item, status: 'dismissed' } : item) });
  const afterMove = buildMayDoHandoff({ origin, items: [{ file: source, entryId, id: reviewed[0].id, expectedStatus: 'dismissed' }] });
  assert.equal(afterMove.items[0].status, 'dismissed');
  assert.equal(afterMove.items[0].sourceUrl, bundle.items[0].sourceUrl);
});

test('handoff rejects a stale or invalid selection before assigning missing identities', t => {
  const { put, read, directory } = fixture(t);
  const legacy = put('Legacy', [action('legacy', 'suggested')]);
  const reviewed = put('Reviewed', [action('reviewed', 'done')]);
  const input = { file: legacy, id: 'legacy', expectedStatus: 'suggested' };
  const stale = { file: reviewed, id: 'reviewed', expectedStatus: 'selected' };
  const outside = path.join(directory, 'outside.json');
  fs.writeFileSync(outside, fs.readFileSync(legacy));
  assert.throws(() => buildMayDoHandoff({ origin, items: [input, stale] }), { status: 409, code: 'stale_maydo' });
  assert.throws(() => buildMayDoHandoff({ origin, items: [input, { ...input, file: outside }] }), { status: 409, code: 'stale_maydo' });
  assert.throws(() => buildMayDoHandoff({ origin, items: [input, input] }), { status: 400, code: 'invalid_request' });
  assert.throws(() => buildMayDoHandoff({ origin, items: Array(MAX_MAY_DO_HANDOFF_ITEMS + 1).fill(input) }), { status: 400 });
  for (const invalid of ['javascript:alert(1)', 'http://name:pass@127.0.0.1:7777', `${origin}/pathname`, `${origin}/?token=private`]) {
    assert.throws(() => buildMayDoHandoff({ origin: invalid, items: [input] }), { status: 400, code: 'invalid_request' });
  }
  assert.equal(read(legacy).entryId, undefined);
  assert.equal(read(reviewed).entryId, undefined);
  assert.equal(read(outside).entryId, undefined);
});

test('handoff endpoint returns uncached JSON and requires an explicit POST selection', async t => {
  const { put } = fixture(t);
  put('Source', [action('first', 'selected')], { entryId: 'source' });
  const app = express();
  app.use(express.json());
  for (const route of mayDoHandoffRoutes) app.post(route.path, route.handler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject));
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const endpoint = `http://127.0.0.1:${address.port}/notes/may-dos/handoff`;
  const post = (value: object) => fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  assert.equal((await fetch(endpoint)).status, 404);
  assert.equal((await post({ origin, items: [] })).status, 400);
  assert.equal((await post({ origin, items: [{ entryId: 'source', id: 'first' }] })).status, 400);
  const response = await post({ origin, items: [{ entryId: 'source', id: 'first', expectedStatus: 'selected' }] });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).items[0].status, 'selected');
});
