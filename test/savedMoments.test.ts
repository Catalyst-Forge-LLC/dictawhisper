import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express from 'express';
import { apiRoutes } from '../src/apiRoutes.ts';
import { config } from '../src/config.ts';
import { ActivityStore, setActivityStore } from '../src/lib/activityLib.ts';
import { moveEntryBundle, moveToTrash, restoreTrash } from '../src/lib/entryBundleLib.ts';
import { withEntryOperation } from '../src/lib/entryOperationLib.ts';
import { preserveHumanEdits } from '../src/lib/humanEditsLib.ts';
import { JournalIndex, setJournalIndex } from '../src/lib/journalIndexLib.ts';
import { passageRevisionsFor, referenceForPassage } from '../src/lib/passageEvidenceLib.ts';
import { listMoments, openMoment, removeMoment, saveMoment } from '../src/lib/savedMomentLib.ts';
import { patchTranscription } from '../src/lib/transcriptionLib.ts';
import type { TranscriptionDocument } from '../src/types/transcription.ts';

const speech = 'Cedar planning happened by the garage.';
function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dicta-moments-'));
  config.watch.roots = [root];
  config.watch.browserDropFolder = root;
  config.journal.search = 'lex';
  config.journal.embedModel = '';
  config.ollanet.machine = '';
  const index = new JournalIndex(path.join(root, 'journal.sqlite'));
  setJournalIndex(index);
  setActivityStore(new ActivityStore(path.join(root, '.dictawhisper', 'activity.json')));
  t.after(() => {
    setJournalIndex(null);
    index.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function make(name: string, audio = true) {
    const file = path.join(root, name + '.json');
    const json: TranscriptionDocument = {
      text: speech,
      tags: ['planning'],
      segments: [{
        text: speech, start: 29.5, end: 32,
        words: speech.split(' ').map((word, i) => ({ word, start: 29.5 + i * 0.25, end: 29.75 + i * 0.25 })),
      }],
      cleanedTranscription: speech,
    };
    fs.writeFileSync(file, JSON.stringify(json));
    // These bytes are a local audio identity fixture, never sent to a decoder.
    if (audio) fs.writeFileSync(file.slice(0, -5) + '.wav', 'fixture audio');
    index.upsertSidecar(file);
    return { file, json };
  }
  return { root, index, make };
}

test('search saves a canonical bounded passage without trusting client text or times', (t) => {
  const { make } = fixture(t);
  const { file, json } = make('legacy');
  const evidence = referenceForPassage(file, json, 'original', 0, { from: 0, to: 14 })!;
  const request = { file, passage: { ...evidence, quote: 'fabricated', start: 930, end: 1000 }, label: '  Cedar  ' };
  const saved = saveMoment(request);
  assert.ok(saved.entryId);
  assert.equal(saved.quote, 'Cedar planning');
  assert.equal(saved.start, 29.5);
  assert.equal(saved.end, 32);
  assert.equal(saved.audioRevision, evidence.audioRevision);
  assert.equal(saved.reference?.transcriptRevision, evidence.transcriptRevision);
  assert.equal(saved.label, 'Cedar');
  assert.equal(saveMoment(request).id, saved.id, 'retry after a lost acknowledgement keeps one bookmark');
  const before = fs.readFileSync(file);
  assert.equal(openMoment(saved).reference?.quoteFingerprint, evidence.quoteFingerprint);
  assert.equal(listMoments().items[0].id, saved.id);
  assert.deepEqual(fs.readFileSync(file), before, 'opening and listing saved moments leaves the sidecar unchanged');
  assert.throws(() => saveMoment({ file, passage: { ...evidence, quoteFingerprint: 'forged' } }), /passage changed/);
  assert.throws(() => saveMoment({ file, source: 'original', cueIndex: 0, quote: speech }), /specific transcript passage/);
});

test('a bookmark retains its audio across real moves and trash recovery, and removal keeps the recording', async (t) => {
  const { make, root } = fixture(t);
  const { file, json } = make('original');
  const evidence = referenceForPassage(file, json, 'original', 0)!;
  const saved = saveMoment({ file, passage: evidence });
  const moved = path.join(root, '2025', 'renamed.json');
  await moveEntryBundle(file, moved);
  assert.equal(openMoment(saved).file, moved);
  assert.equal(openMoment(saved).start, 29.5);
  assert.equal(openMoment(saved).audioRevision, saved.audioRevision);
  const receipt = await moveToTrash(moved);
  assert.equal(listMoments().items.length, 0);
  assert.throws(() => openMoment(saved), /no longer in the library/);
  assert.throws(() => saveMoment({
    file: path.join(root, '.dictawhisper', 'trash', receipt.trashId, 'file-1.json'), passage: evidence,
  }), /no longer in the library/);
  await restoreTrash(receipt.trashId);
  assert.equal(openMoment(saved).start, 29.5);
  assert.equal(listMoments().items[0].id, saved.id);
  assert.deepEqual(removeMoment(saved), { ok: true });
  assert.deepEqual(removeMoment(saved), { ok: true });
  assert.equal(listMoments().items.length, 0);
  assert.equal(JSON.parse(fs.readFileSync(moved, 'utf8')).text, speech);
  assert.equal(fs.readFileSync(moved.slice(0, -5) + '.wav', 'utf8'), 'fixture audio');
});

test('readable changes keep human bookmarks and trusted audio but replacement audio cannot replay an old time', async (t) => {
  const { make, index } = fixture(t);
  const { file, json: initial } = make('reader');
  const context = passageRevisionsFor(file, initial);
  const request = {
    file, source: 'readable', cueIndex: 0, quote: speech,
    transcriptRevision: context.readable, audioRevision: context.audioRevision,
  };
  await withEntryOperation([file], async () => {
    assert.throws(() => saveMoment(request), /being moved/);
  });
  const saved = saveMoment(request);
  assert.equal(saved.timing, 'estimated');
  patchTranscription(file, { tags: ['human'] });
  const fresh = JSON.parse(fs.readFileSync(file, 'utf8')) as TranscriptionDocument;
  const processed = { ...initial, cleanedTranscription: 'Changed readable version.' };
  preserveHumanEdits(processed, initial, fresh);
  fs.writeFileSync(file, JSON.stringify(processed));
  index.upsertSidecar(file);
  const stale = openMoment(saved);
  assert.equal(stale.textStale, true);
  assert.equal(stale.reference, null);
  assert.equal(stale.cueIndex, null);
  assert.equal(stale.start, saved.start);
  assert.equal(stale.audioRevision, saved.audioRevision);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).tags, ['human']);
  assert.throws(() => saveMoment(request), /passage changed/);

  fs.writeFileSync(file.slice(0, -5) + '.wav', 'different audio bytes');
  const changed = openMoment(saved);
  assert.equal(changed.audioStale, true);
  assert.equal(changed.start, null);
  assert.equal(changed.audioRevision, null);
  assert.equal(changed.quote, speech);
  assert.equal(changed.timing, 'unavailable');

  removeMoment(saved);
  const afterRemove = JSON.parse(fs.readFileSync(file, 'utf8')) as TranscriptionDocument;
  preserveHumanEdits(fresh, fresh, afterRemove);
  assert.deepEqual(fresh.savedMoments, [], 'a reclean already in progress cannot resurrect a removed bookmark');
});

test('text-only bookmarks paginate and their list can be rebuilt from sidecars', (t) => {
  const { make, root, index } = fixture(t);
  const saved = ['one', 'two', 'three'].map((name) => {
    const { file, json } = make(name, false);
    return saveMoment({ file, passage: referenceForPassage(file, json, 'original', 0)! });
  });
  const outside = path.join(root, '..', 'outside-entry.json');
  assert.throws(() => saveMoment({ file: outside, passage: { ...saved[0].reference!, entryId: undefined } }), /outside configured watch roots/);
  assert.ok(saved.every((row) => row.start === null && row.timing === 'unavailable'));
  const first = listMoments({ limit: '1' });
  assert.ok(first.hasMore && first.nextCursor);
  const next = listMoments({ limit: '2', cursor: first.nextCursor });
  assert.equal(next.hasMore, false);
  assert.equal(next.nextCursor, null);
  assert.deepEqual(new Set([...first.items, ...next.items].map((row) => row.id)), new Set(saved.map((row) => row.id)));
  assert.throws(() => listMoments({ cursor: 'broken' }), /Refresh saved moments/);
  const rebuilt = new JournalIndex(path.join(root, 'rebuilt.sqlite'));
  try {
    rebuilt.rebuildFromRoots([root]);
    setJournalIndex(rebuilt);
    assert.equal(openMoment(saved[0]).quote, speech);
    assert.deepEqual(new Set(listMoments().items.map((row) => row.id)), new Set(saved.map((row) => row.id)));
  } finally {
    setJournalIndex(index);
    rebuilt.close();
  }
});

test('revision-bound playback rejects replaced audio at the previous URL', async (t) => {
  const { make } = fixture(t);
  const { file, json } = make('playback');
  const route = apiRoutes.find(route => route.path === '/audio' && route.method === 'GET');
  assert.ok(route);
  const app = express();
  app.get('/audio', route.handler);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise<void>((resolve, reject) => {
    server.closeAllConnections();
    server.close(error => error ? reject(error) : resolve());
  }));
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const rev = passageRevisionsFor(file, json).audioRevision;
  assert.ok(rev);
  const url = `http://127.0.0.1:${address.port}/audio?${new URLSearchParams({ file, rev })}`;
  const playable = await fetch(url);
  assert.equal(playable.status, 200);
  assert.equal(await playable.text(), 'fixture audio');
  fs.writeFileSync(file.slice(0, -5) + '.wav', 'replacement audio');
  const stale = await fetch(url);
  assert.equal(stale.status, 409);
  assert.match((await stale.json()).error, /Audio changed/);
});
