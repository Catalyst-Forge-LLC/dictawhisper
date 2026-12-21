import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import express from 'express';
import { config } from '../src/config.ts';
import { EntryCursorError, getJournalIndex, JournalIndex, setJournalIndex } from '../src/lib/journalIndexLib.ts';
import { listMayDoDuplicates, listMayDoWorklist, resolveMayDoWorkItem } from '../src/lib/mayDoWorklistLib.ts';
import { mayDoSourceHash, MAY_DO_VERSION } from '../src/lib/mayDoLib.ts';
import { mayDoWorklistRoutes } from '../src/mayDoWorklistRoutes.ts';
import { mayDoSourceUrl, parseMayDoSourceOrigin, parseMayDoSourceParams } from '../src/shared/mayDoSource.ts';
import type { MayDo, MayDoStatus, TranscriptionDocument } from '../src/types/transcription.ts';

const day = '2025-03-21';
const recording = 'I need to call the appliance repair supplier tomorrow.';

function action(id: string, title: string, status: MayDoStatus = 'suggested'): MayDo {
  return { id, title, status, verb: title.split(' ')[0].toLowerCase(), sourceQuote: recording,
    start: 90, end: 96, createdAt: `${day}T12:00:00.000Z`, updatedAt: `${day}T12:00:00.000Z` };
}

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-maydo-list-'));
  const root = path.join(dir, 'journal');
  const old = { index: getJournalIndex(), roots: config.watch.roots, drop: config.watch.browserDropFolder };
  const index = new JournalIndex(path.join(dir, 'journal.sqlite'));
  config.watch.roots = [root];
  config.watch.browserDropFolder = root;
  setJournalIndex(index);
  t.after(() => {
    setJournalIndex(old.index);
    config.watch.roots = old.roots;
    config.watch.browserDropFolder = old.drop;
    index.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  function put(name: string, actions: MayDo[], options: Partial<TranscriptionDocument> = {}, audio = false) {
    const file = path.join(root, name + '.json');
    const json: TranscriptionDocument = { entryId: randomUUID(), text: recording,
      segments: [{ text: recording, start: 45, end: 53 }], mayDos: actions, ...options };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (audio) fs.writeFileSync(file.slice(0, -5) + '.wav', 'synthetic audio');
    fs.writeFileSync(file, JSON.stringify(json));
    assert.ok(index.upsertSidecar(file));
    return { file, json };
  }
  return { put, index };
}

test('worklist applies date and tags before paging actions and counts each saved status across the full scope', t => {
  const { index, put } = fixture(t);
  for (let i = 0; i < 58; i++) {
    put(`${day} file ${String(i).padStart(2, '0')}`, [action(`selected-${i}`, `Call supplier ${i}`, 'selected'),
      action(`done-${i}`, `Open case ${i}`, 'done')], { tags: ['Repairs', 'Home'] });
  }
  put('2025-03-13 not recent', [action('old', 'Call the old supplier', 'selected')], { tags: ['Repairs', 'Home'] });
  put(`${day} unrelated tags`, [action('unrelated', 'Call another supplier', 'selected')], { tags: ['Repairs'] });
  const scope = { status: 'selected' as const, since: day, until: day, tags: ['repairs', 'HOME'], limit: 50 };
  const first = listMayDoWorklist(scope);
  assert.deepEqual(first.counts, { suggested: 0, selected: 58, done: 58, dismissed: 0 });
  assert.equal(first.total, 58);
  assert.equal(first.items.length, 50);
  assert.ok(first.nextCursor);
  const next = listMayDoWorklist({ ...scope, cursor: first.nextCursor });
  assert.equal(next.items.length, 8);
  assert.equal(next.nextCursor, null);
  assert.equal(new Set([...first.items, ...next.items].map(item => item.id)).size, 58);
  assert.throws(() => listMayDoWorklist({ ...scope, status: 'done', cursor: first.nextCursor! }),
    (error: unknown) => error instanceof EntryCursorError && error.code === 'invalid_cursor');
  index.removeSidecar(first.items[0].file);
  assert.throws(() => listMayDoWorklist({ ...scope, cursor: first.nextCursor! }),
    (error: unknown) => error instanceof EntryCursorError && error.code === 'cursor_expired');
});

test('duplicate suggestions compare whole archive cross-recording statuses and keep source sidecars read-only', t => {
  const { put } = fixture(t);
  const original = action('a', 'Call appliance repair supplier');
  const anchor = put(`${day} anchor`, [original, { ...original, id: 'same-entry' }]);
  const exact = put('2024-11-05 exact', [action('b', 'Call appliance repair supplier', 'done')]);
  put('2025-03-10 related', [action('c', 'Call local appliance repair supplier', 'dismissed')]);
  put('2025-03-19 contradictory', [{ ...action('d', 'Cancel appliance repair supplier'), verb: 'cancel' }]);
  put('2025-03-19 with different amount', [action('e', 'Call appliance repair supplier for 400')]);
  const before = fs.readFileSync(anchor.file);
  const { candidates } = listMayDoDuplicates({ file: anchor.file, id: original.id });
  assert.deepEqual(candidates.map(item => [item.id, item.status, item.reason]), [
    ['b', 'done', 'Same action title'], ['c', 'dismissed', 'Same action verb and similar wording'],
  ]);
  assert.equal(candidates[0].file, exact.file);
  assert.deepEqual(fs.readFileSync(anchor.file), before);
});

test('worklist derives playable cues from verified current passages and handles changed and legacy evidence safely', t => {
  const { put } = fixture(t);
  const original = action('a', 'Call appliance repair supplier');
  const extraction = { version: MAY_DO_VERSION, sourceKind: 'original' as const, sourceHash: mayDoSourceHash(recording),
    createdAt: `${day}T15:00:00.000Z` };
  const current = put(`${day} current`, [original], {
    mayDoExtraction: extraction,
    segments: [{ text: 'I need to call', start: 45, end: 47 }, { text: 'the appliance repair supplier tomorrow.', start: 47, end: 53 }],
  }, true);
  const verified = resolveMayDoWorkItem({ entryId: current.json.entryId, file: 'old path', id: original.id });
  assert.equal(verified?.reference?.start, 45);
  assert.equal(verified?.reference?.quote, 'I need to call');
  assert.equal(verified?.reference?.timing, 'exact');
  const stale = put(`${day} changed`, [original], { mayDoExtraction: { ...extraction, sourceHash: mayDoSourceHash('Earlier revision.') } }, true);
  const staleAction = resolveMayDoWorkItem({ file: stale.file, id: original.id });
  assert.equal(staleAction?.sourceQuote, recording);
  assert.equal(staleAction?.reference, null);
  const legacy = put(`${day} legacy`, [original], {}, true);
  const legacyAction = resolveMayDoWorkItem({ file: legacy.file, id: original.id });
  assert.equal(legacyAction?.reference?.quote, recording);
  assert.equal(legacyAction?.reference?.start, null);
  const repeat = put(`${day} repeated`, [original], {
    mayDoExtraction: { ...extraction, sourceHash: mayDoSourceHash(`${recording} ${recording}`) }, text: `${recording} ${recording}`,
    segments: [{ text: recording, start: 5, end: 11 }, { text: recording, start: 50, end: 58 }],
  }, true);
  assert.equal(resolveMayDoWorkItem({ file: repeat.file, id: original.id })?.reference, null);
});

test('MayDo source URLs round trip opaque identities and accept only a bare HTTP(S) origin', () => {
  const identity = { entryId: 'a+b/é', id: 'do & return # soon? 徐' };
  const url = new URL(mayDoSourceUrl(' https://journal.local:7777/ ', identity)!);
  assert.equal(url.origin, 'https://journal.local:7777');
  assert.equal(url.pathname, '/');
  assert.deepEqual(parseMayDoSourceParams(url.searchParams), identity);
  assert.equal(url.searchParams.get('view'), 'maydos');
  assert.equal(url.searchParams.has('file'), false);
  url.searchParams.append('sourceMayDo', 'duplicate');
  assert.equal(parseMayDoSourceParams(url.searchParams), null);
  assert.equal(parseMayDoSourceParams(new URLSearchParams('sourceEntry=missing')), null);
  assert.equal(mayDoSourceUrl('http://localhost:7777', { ...identity, id: 'contains\nline break' }), null);
  for (const invalid of ['file:///tmp/note', 'javascript:alert(1)', '//journal.local', 'https://u:p@journal.local', 'https://@journal.local',
    'https://journal.local/new', 'https://journal.local/?', 'https://journal.local/#', 'https://journal.local\\']) {
    assert.equal(parseMayDoSourceOrigin(invalid), null, invalid);
  }
  assert.equal(parseMayDoSourceOrigin('http://[::1]:7777'), 'http://[::1]:7777');
});

test('source lookup follows a moved recording, ignores action status, and drops stale or missing passage cues', async t => {
  const { put, index } = fixture(t);
  const selected = action('source-anchor', 'Call appliance repair supplier', 'selected');
  const entry = put(`${day} source`, [selected], { mayDoExtraction: { version: MAY_DO_VERSION, sourceKind: 'original',
    sourceHash: mayDoSourceHash(recording), createdAt: `${day}T15:00:00.000Z` } }, true);
  const app = express();
  const source = mayDoWorklistRoutes.find(route => route.path === '/notes/may-dos/source')!;
  app.get(source.path, source.handler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}${source.path}`;
  const query = new URLSearchParams({ entryId: entry.json.entryId!, id: selected.id });
  const open = () => fetch(`${base}?${query}`);

  const initial = await open();
  assert.equal(initial.headers.get('Cache-Control'), 'no-store');
  const opened = await initial.json();
  assert.equal(opened.file, entry.file);
  assert.equal(opened.reference.start, 45);
  assert.equal(opened.issue, null);

  const moved = entry.file.replace('source.json', 'relocated.json');
  fs.renameSync(entry.file, moved);
  fs.renameSync(entry.file.replace(/\.json$/, '.wav'), moved.replace(/\.json$/, '.wav'));
  index.removeSidecar(entry.file);
  const refresh = (json: TranscriptionDocument) => {
    fs.writeFileSync(moved, JSON.stringify(json));
    assert.ok(index.upsertSidecar(moved));
  };
  const completed = { ...entry.json, mayDos: [{ ...selected, status: 'done' as const }] };
  refresh(completed);
  const relocated = await (await open()).json();
  assert.equal(relocated.file, moved);
  assert.equal(relocated.reference.start, 45);

  const rewrite = 'I already called the supplier recently.';
  refresh({ ...completed, text: rewrite, segments: [{ text: rewrite, start: 100, end: 104 }] });
  assert.deepEqual(await (await open()).json(), { file: moved, reference: null, issue: 'passage_unavailable' });
  refresh({ ...completed, mayDos: [] });
  assert.deepEqual(await (await open()).json(), { file: moved, reference: null, issue: 'maydo_unavailable' });

  index.removeSidecar(moved);
  assert.equal((await open()).status, 404);
  assert.equal((await fetch(`${base}?${query}&file=injected.json`)).status, 400);
});
