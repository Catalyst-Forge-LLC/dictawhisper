import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express from 'express';
import { apiRoutes } from '../src/apiRoutes.ts';
import { config } from '../src/config.ts';
import { ActivityStore, activity, setActivityStore } from '../src/lib/activityLib.ts';
import { AudioRescueService } from '../src/lib/audioRescueService.ts';
import { moveEntryBundle, moveToTrash, restoreTrash } from '../src/lib/entryBundleLib.ts';
import { prepareFollowUpUpload, resolveFollowUpTarget } from '../src/lib/followUpLib.ts';
import { preserveHumanEdits } from '../src/lib/humanEditsLib.ts';
import { JournalIndex, getJournalIndex, setJournalIndex } from '../src/lib/journalIndexLib.ts';
import { passageRevisionsFor } from '../src/lib/passageEvidenceLib.ts';
import { removeMoment, saveMoment } from '../src/lib/savedMomentLib.ts';
import type { TranscriptionDocument } from '../src/types/transcription.ts';

const wav = Buffer.alloc(44);
wav.write('RIFF');
wav.write('WAVE', 8);

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-follow-up-'));
  const drop = path.join(root, 'captures');
  const activityPath = path.join(root, '.dictawhisper', 'activity.json');
  const previous = { roots: config.watch.roots, drop: config.watch.browserDropFolder, activity, index: getJournalIndex() };
  config.watch.roots = [root];
  config.watch.browserDropFolder = drop;
  const index = new JournalIndex(path.join(root, 'index.sqlite'));
  setJournalIndex(index);
  setActivityStore(new ActivityStore(activityPath));
  t.after(() => {
    setActivityStore(previous.activity);
    setJournalIndex(previous.index);
    index.close();
    config.watch.roots = previous.roots;
    config.watch.browserDropFolder = previous.drop;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as TranscriptionDocument;
  function write(file: string, document: TranscriptionDocument) {
    fs.writeFileSync(file, JSON.stringify(document));
    index.upsertSidecar(file);
  }
  function makeSource(name: string, extra: Partial<TranscriptionDocument> = {}) {
    const file = path.join(root, name + '.json');
    const text = 'The test recording mentions plans to check the garage drain.';
    write(file, { text, segments: [{ start: 7, end: 12, text }], ...extra });
    fs.writeFileSync(file.replace(/\.json$/, '.wav'), wav);
    return file;
  }
  return { root, drop, activityPath, read, write, makeSource };
}

test('linked multipart capture stores its subject and source before transcription and retries the original receipt', async t => {
  const { drop, activityPath, read, write, makeSource } = fixture(t);
  const file = makeSource('2026-12-02_Source');
  const initial = fs.readFileSync(file, 'utf8');
  const app = express();
  for (const route of apiRoutes.filter(route => ['/audio', '/audio/upload', '/notes/follow-up'].includes(route.path))) {
    if (route.method === 'POST') app.post(route.path, route.handler);
    else app.get(route.path, route.handler);
  }
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  const upload = (id: string, followUp: object, buffer = wav) => {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(buffer)]), 'memo.wav');
    form.append('uploadId', id);
    form.append('followUp', JSON.stringify(followUp));
    return fetch(base + '/audio', { method: 'POST', body: form });
  };

  assert.equal((await upload('missing-source-id', { file: file + '.missing.json' })).status, 404);
  assert.equal((await upload('invalid-audio-id', { file, subject: 'Must never link' }, Buffer.from('not audio'))).status, 400);
  assert.equal(fs.readFileSync(file, 'utf8'), initial);
  assert.equal(fs.existsSync(drop), false);

  const response = await upload('follow-up-retry-id', { file, subject: '  Check the garage drain  ' });
  assert.equal(response.status, 202);
  const capture = await response.json();
  assert.ok(capture.item.followUp.entryId);
  assert.equal(capture.item.followUp.entryId, read(file).entryId);
  assert.equal(capture.item.followUp.subject, 'Check the garage drain');
  assert.equal(fs.existsSync(capture.item.jsonFile), false);
  assert.deepEqual(fs.readdirSync(drop), ['memo.wav']);

  const duplicate = await upload('follow-up-retry-id', { file, subject: 'Accidental edit after retry' });
  assert.equal(duplicate.status, 202);
  assert.deepEqual((await duplicate.json()).item.followUp, capture.item.followUp);
  assert.deepEqual(fs.readdirSync(drop), ['memo.wav']);
  const storedActivity = new ActivityStore(activityPath);
  assert.deepEqual(storedActivity.byUpload('follow-up-retry-id')?.followUp, capture.item.followUp);
  setActivityStore(storedActivity);
  const receipt = await fetch(base + '/audio/upload?uploadId=follow-up-retry-id');
  assert.deepEqual((await receipt.json()).item.followUp, capture.item.followUp);

  const stub = new AudioRescueService({
    enhance: async (_source, output) => {
      fs.writeFileSync(output, 'prepared');
      return { meanDb: -30, peakDb: -15, durationSec: 3, gainDb: 0, suggestedPreset: 'original' };
    },
    transcribe: async (_audio, output) => {
      fs.writeFileSync(output, JSON.stringify({ text: 'This is the new follow-up.', segments: [{ text: 'This is the new follow-up.', start: 0, end: 2 }] }));
    },
  });
  await stub.importAudio(capture.file, capture.item.jsonFile, 'large-v3');
  const initialTranscript = read(capture.item.jsonFile);
  assert.equal(initialTranscript.displayTitle, 'Check the garage drain');
  assert.deepEqual(initialTranscript.followUp, capture.item.followUp);
  write(capture.item.jsonFile, { ...initialTranscript, displayTitle: 'A later human title' });
  // Retranscription keeps the sidecar link even without the original Activity receipt.
  setActivityStore(new ActivityStore());
  await stub.importAudio(capture.file, capture.item.jsonFile, 'large-v3');
  const retranscribed = read(capture.item.jsonFile);
  assert.equal(retranscribed.displayTitle, 'A later human title');
  assert.deepEqual(retranscribed.followUp, capture.item.followUp);
  const cleaned = preserveHumanEdits({ text: 'Replacement model content' }, initialTranscript, retranscribed);
  assert.deepEqual(cleaned.followUp, capture.item.followUp);

  const linked = await fetch(base + '/notes/follow-up?' + new URLSearchParams({ entryId: capture.item.followUp.entryId }));
  assert.equal(linked.status, 200);
  assert.equal((await linked.json()).file, file);
});

test('a saved-moment follow-up resolves a moved recording and offers recovery for stale, trashed and removed sources', async t => {
  const { root, read, write, makeSource } = fixture(t);
  const file = makeSource('2026-12-03_Moment');
  const doc = read(file);
  const revisions = passageRevisionsFor(file, doc);
  const moment = saveMoment({
    file, source: 'original', cueIndex: 0, quote: doc.text, transcriptRevision: revisions.original, audioRevision: revisions.audioRevision,
  });
  const link = prepareFollowUpUpload(JSON.stringify({ entryId: moment.entryId, momentId: moment.id, subject: 'Drain follow-up' }));
  assert.equal(link?.momentId, moment.id);
  assert.equal(resolveFollowUpTarget(link).moment?.start, 7);

  const moved = path.join(root, '2026-12-03_Renamed.json');
  await moveEntryBundle(file, moved);
  assert.equal(resolveFollowUpTarget(link).file, moved);
  assert.equal(resolveFollowUpTarget(link).state, 'current');

  const current = read(moved);
  write(moved, { ...current, text: 'Changed speech', segments: [{ text: 'Changed speech', start: 7, end: 12 }] });
  const stale = resolveFollowUpTarget(link);
  assert.equal(stale.state, 'stale');
  assert.equal(stale.file, moved);
  assert.match(stale.reason || '', /changed/i);

  const trashed = await moveToTrash(moved);
  const unavailable = resolveFollowUpTarget(link);
  assert.equal(unavailable.state, 'unavailable');
  assert.match(unavailable.reason || '', /in Trash/);
  await restoreTrash(trashed.trashId);
  assert.equal(resolveFollowUpTarget(link).file, moved);
  removeMoment({ entryId: moment.entryId, id: moment.id });
  const removedMoment = resolveFollowUpTarget(link);
  assert.equal(removedMoment.state, 'stale');
  assert.equal(removedMoment.file, moved);
  assert.match(removedMoment.reason || '', /gone/);
  assert.throws(() => prepareFollowUpUpload(JSON.stringify(link)), /unavailable/);

  makeSource('2026-12-03_Conflicting copy', { entryId: moment.entryId });
  assert.match(resolveFollowUpTarget(link).reason || '', /Two recordings/);
  assert.throws(() => prepareFollowUpUpload(JSON.stringify({ file: moved })), /duplicate/);
});
