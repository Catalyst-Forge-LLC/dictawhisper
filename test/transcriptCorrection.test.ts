import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, test, type TestContext } from 'node:test';
import express from 'express';
import type { TranscriptionDocument } from '../src/types/transcription.ts';

const temp = fs.realpathSync(os.tmpdir());
const modelFixture = fs.mkdtempSync(path.join(temp, 'dicta-correction-model-'));
const configFile = path.join(modelFixture, 'ollanet.json');
const previous = process.env.OLLANET_CONFIG;
// Ollanet resolves its config path at import time.
process.env.OLLANET_CONFIG = configFile;
after(() => {
  if (previous === undefined) delete process.env.OLLANET_CONFIG;
  else process.env.OLLANET_CONFIG = previous;
  const resolved = fs.realpathSync(modelFixture);
  assert.equal(path.dirname(resolved), temp);
  fs.rmSync(resolved, { recursive: true, force: true });
});
const { apiRoutes } = await import('../src/apiRoutes.ts');
const { config } = await import('../src/config.ts');
const { ActivityStore, setActivityStore } = await import('../src/lib/activityLib.ts');
const { AudioRescueService } = await import('../src/lib/audioRescueService.ts');
const { withEntryOperation } = await import('../src/lib/entryOperationLib.ts');
const { JournalIndex, setJournalIndex } = await import('../src/lib/journalIndexLib.ts');
const { passageRevisionsFor, passagesForSource } = await import('../src/lib/passageEvidenceLib.ts');
const { reapplyTranscriptCorrection, removeTranscriptCorrection, saveTranscriptCorrection } = await import('../src/lib/transcriptCorrectionLib.ts');
const { cleanTranscription } = await import('../src/lib/transcriptionLib.ts');
const { transcriptCorrectionProjection } = await import('../src/shared/passageReference.ts');

const original = 'Send the coat to Mira today.';
const corrected = 'Send the coat to Myra today.';
const cue = (text: string) => ({
  text, start: 2, end: 6,
  words: text.split(' ').map((word, i) => ({ word, start: 2 + i * 0.5, end: 2.5 + i * 0.5 })),
});

function fixture(t: TestContext, readable = true) {
  const root = fs.mkdtempSync(path.join(temp, 'dicta-corrections-'));
  const file = path.join(root, 'recording.json');
  const audio = file.slice(0, -5) + '.wav';
  config.watch.roots = [root];
  config.watch.browserDropFolder = root;
  config.journal.index = path.join(root, 'journal.sqlite');
  config.journal.search = 'lex';
  config.journal.embedModel = '';
  const index = new JournalIndex(config.journal.index);
  setJournalIndex(index);
  setActivityStore(new ActivityStore(path.join(root, '.dictawhisper', 'activity.json')));
  const json: TranscriptionDocument = {
    text: original, segments: [cue(original)], ...(readable ? { cleanedTranscription: original } : {}), tags: ['notes'],
  };
  fs.writeFileSync(file, JSON.stringify(json));
  fs.writeFileSync(audio, 'synthetic audio identity');
  index.upsertSidecar(file);
  t.after(() => {
    setJournalIndex(null);
    index.close();
    const resolved = fs.realpathSync(root);
    assert.equal(path.dirname(resolved), temp);
    fs.rmSync(resolved, { recursive: true, force: true });
  });
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8')) as TranscriptionDocument;
  const request = (source: 'original' | 'readable' = 'original') => {
    const current = read();
    const revisions = passageRevisionsFor(file, current);
    return {
      file, source, cueIndex: 0, transcriptRevision: revisions[source], audioRevision: revisions.audioRevision,
      expectedRevision: current.transcriptCorrectionsRevision || '', replacement: corrected,
    };
  };
  return { root, file, audio, index, read, request };
}

async function correctionHttp(t: TestContext) {
  const app = express();
  app.use(express.json());
  for (const route of apiRoutes.filter(route => route.path.startsWith('/notes/transcript-corrections'))) {
    app.post(route.path, route.handler);
  }
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  const url = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/notes/transcript-corrections';
  return (body: unknown, suffix = '') => fetch(url + suffix, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

test('correction routes save a verified passage, reject stale writes, and remove only the known edit', async (t) => {
  const { file, audio, read, request } = fixture(t);
  const submit = await correctionHttp(t);
  const before = read();
  const edit = request('readable');
  const stale = await submit({ ...edit, transcriptRevision: 'f'.repeat(64) });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).code, 'stale_passage');
  assert.deepEqual(read(), before);
  const locked = await withEntryOperation([file], () => submit(edit));
  assert.equal(locked.status, 409);
  assert.equal((await locked.json()).code, 'entry_busy');
  const saved = await submit(edit);
  assert.equal(saved.status, 200);
  const result = await saved.json();
  assert.equal(result.corrections[0].state, 'applied');
  assert.equal(result.note.transcriptionJson.transcriptCorrectionsRevision, result.revision);
  assert.equal(result.note.passageContext.original, passageRevisionsFor(file, before).original);
  assert.equal(read().text, before.text);
  assert.equal(read().cleanedTranscription, before.cleanedTranscription);
  assert.deepEqual(read().segments, before.segments);
  assert.equal(fs.readFileSync(audio, 'utf8'), 'synthetic audio identity');
  assert.match(passagesForSource(read(), 'readable').map(part => part.text).join(' '), /Myra/);
  assert.equal((await submit(edit)).status, 409);
  assert.equal((await submit({ file, id: result.correction.id, expectedRevision: '' }, '/remove')).status, 409);
  const removed = await submit({ file, id: result.correction.id, expectedRevision: result.revision }, '/remove');
  assert.equal(removed.status, 200);
  assert.deepEqual(read().transcriptCorrections, []);
  assert.notEqual(read().transcriptCorrectionsRevision, result.revision);
  assert.equal(passagesForSource(read(), 'readable')[0].text, original);
});

test('reapply pins the selected repeated passage and Undo restores the earlier saved edit', async (t) => {
  const { file, audio, index, read, request } = fixture(t);
  const submit = await correctionHttp(t);
  const saved = saveTranscriptCorrection(request('readable'));
  const previous = saved.correction!;
  const repeat = 'The parcel goes to the recipient after inspection.';
  const revised = `Stamp the envelope in pencil.\n\n${repeat}\n\n${repeat}`;
  fs.writeFileSync(file, JSON.stringify({ ...read(), cleanedTranscription: revised }));
  const unrelated = saveTranscriptCorrection({ ...request('readable'), cueIndex: 0, replacement: 'Stamp the envelope in ink.' });
  const before = read();
  const projected = passagesForSource(before, 'readable');
  assert.deepEqual(projected.map(cue => cue.text), ['Stamp the envelope in ink.', repeat, repeat]);
  assert.equal(transcriptCorrectionProjection(before).corrections.find(row => row.id === previous.id)?.state, 'needs_review');
  const { readable: transcriptRevision, audioRevision } = passageRevisionsFor(file, before);
  const replacement = 'The parcel goes to Myra after inspection.';
  const body = { file, id: previous.id, cueIndex: 2, expectedRevision: unrelated.revision, transcriptRevision, audioRevision, replacement };

  for (const [overrides, code] of [
    [{ expectedRevision: saved.revision }, 'stale_corrections'],
    [{ cueIndex: 9 }, 'stale_passage'],
    [{ transcriptRevision: 'f'.repeat(64) }, 'stale_passage'],
    [{ audioRevision: null }, 'stale_passage'],
    [{ id: unrelated.correction!.id }, 'correction_not_pending'],
  ] as const) {
    const response = await submit({ ...body, ...overrides }, '/reapply');
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, code);
    assert.deepEqual(read(), before);
  }
  const locked = await withEntryOperation([file], () => submit(body, '/reapply'));
  assert.equal(locked.status, 409);
  assert.equal((await locked.json()).code, 'entry_busy');

  const response = await submit(body, '/reapply');
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.canUndoReapply, true);
  assert.equal(result.correction.id, previous.id);
  assert.equal(result.correction.createdAt, previous.createdAt);
  assert.deepEqual(result.corrections, [
    { id: unrelated.correction!.id, state: 'applied', cueIndex: 0 },
    { id: previous.id, state: 'applied', cueIndex: 2 },
  ]);
  const reapplied = read();
  assert.deepEqual(passagesForSource(reapplied, 'readable').map(cue => cue.text), ['Stamp the envelope in ink.', repeat, replacement]);
  assert.equal(reapplied.cleanedTranscription, before.cleanedTranscription);
  assert.equal(reapplied.text, before.text);
  assert.deepEqual(reapplied.segments, before.segments);
  assert.equal(fs.readFileSync(audio, 'utf8'), 'synthetic audio identity');
  const match = index.searchPage({ query: 'Myra' }).items[0]?.evidence;
  assert.ok(match?.kind === 'passage' && match.reference.cueIndex === 2 && match.reference.quote === replacement);
  assert.equal((await submit(body, '/reapply')).status, 409);

  const undo = { file, id: previous.id, expectedRevision: result.revision };
  const undone = await submit(undo, '/undo-reapply');
  assert.equal(undone.status, 200);
  const restored = await undone.json();
  assert.equal(restored.canUndoReapply, false);
  assert.deepEqual(read().transcriptCorrections, before.transcriptCorrections);
  assert.deepEqual(restored.corrections, [
    { id: previous.id, state: 'needs_review', cueIndex: null },
    { id: unrelated.correction!.id, state: 'applied', cueIndex: 0 },
  ]);
  assert.deepEqual(index.searchPage({ query: 'Myra' }).items[0]?.evidence, { kind: 'correction', correctionId: previous.id, quote: 'Myra' });
  assert.equal((await submit(undo, '/undo-reapply')).status, 409);
});

test('reapplied wording follows a uniquely grounded reflow and the original stays intact on raw-only notes', (t) => {
  const { file, read, request } = fixture(t, false);
  const first = saveTranscriptCorrection(request());
  const newText = 'The parcel goes to the recipient after inspection.';
  const before = { ...read(), text: newText, segments: [cue(newText)] };
  fs.writeFileSync(file, JSON.stringify(before));
  const revisions = passageRevisionsFor(file, before);
  const result = reapplyTranscriptCorrection({
    file, id: first.correction!.id, expectedRevision: first.revision, cueIndex: 0,
    transcriptRevision: revisions.readable, audioRevision: revisions.audioRevision,
    replacement: 'The parcel goes to Myra after inspection.',
  });
  assert.equal(result.corrections[0].state, 'applied');
  const reapplied = read();
  assert.equal(passagesForSource(reapplied, 'original')[0].text, newText);
  assert.equal(passagesForSource(reapplied, 'readable')[0].text, 'The parcel goes to Myra after inspection.');

  const reflow = { ...reapplied, cleanedTranscription: 'Once it is sorted, the parcel goes to the recipient after inspection.' };
  assert.equal(passagesForSource(reflow, 'readable')[0].text, 'Once it is sorted, the parcel goes to Myra after inspection.');
  const changed = { ...reflow, cleanedTranscription: 'Arrange delivery before the office shuts.' };
  assert.equal(transcriptCorrectionProjection(changed).corrections[0].state, 'needs_review');
  assert.equal(passagesForSource(changed, 'readable')[0].text, 'Arrange delivery before the office shuts.');
});

test('forced audio processing, candidate acceptance and restore preserve the human overlay', async (t) => {
  const { file, audio, read, request } = fixture(t, false);
  const saved = saveTranscriptCorrection(request());
  const snapshot = saved.note.transcriptionJson.transcriptCorrections;
  assert.equal(passagesForSource(read(), 'readable')[0].text, corrected);
  let candidateText = original;
  const service = new AudioRescueService({
    enhance: async (_input, output) => {
      fs.writeFileSync(output, 'prepared synthetic audio');
      return { meanDb: -40, peakDb: -25, durationSec: 6, gainDb: 18, suggestedPreset: 'quiet' };
    },
    transcribe: async (_input, output) => {
      fs.writeFileSync(output, JSON.stringify({ text: candidateText, segments: [cue(candidateText)] }));
    },
  });
  await service.importAudio(audio, file, 'large-v3');
  assert.deepEqual(read().transcriptCorrections, snapshot);
  assert.equal(read().transcriptCorrectionsRevision, saved.revision);
  assert.equal(passagesForSource(read(), 'readable')[0].text, corrected);

  candidateText = 'This take contains entirely different words.';
  const { id } = service.prepare(file, { preset: 'quiet', model: 'large-v3', vadFilter: false }).job!;
  await service.wait(id);
  service.transcribe(file, id);
  await service.wait(id);
  await service.apply(file, id);
  assert.deepEqual(read().transcriptCorrections, snapshot);
  assert.equal(transcriptCorrectionProjection(read()).corrections[0].state, 'needs_review');
  assert.equal(passagesForSource(read(), 'readable')[0].text, candidateText);
  await service.restore(file, id);
  assert.equal(read().transcriptCorrectionsRevision, saved.revision);
  assert.equal(passagesForSource(read(), 'readable')[0].text, corrected);
  assert.equal(removeTranscriptCorrection({ file, id: saved.correction!.id, expectedRevision: saved.revision }).correction, null);
});

test('cleanup preserves the correction written while its model request is in flight', { timeout: 12_000 }, async (t) => {
  const { file, audio, read, request } = fixture(t);
  let arrived!: (respond: () => void) => void;
  const waiting = new Promise<() => void>(resolve => { arrived = resolve; });
  const model = 'fixture-correction';
  const cleanupText = 'Send the coat to Mira today. This was a cleanup attempt.';
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/tags') { res.end(JSON.stringify({ models: [{ name: model }] })); return; }
    if (req.url !== '/api/chat') { res.statusCode = 404; res.end('{}'); return; }
    req.resume();
    req.on('end', () => {
      arrived(() => res.end(JSON.stringify({
        message: { content: JSON.stringify({ cleanedTranscription: cleanupText, tags: ['notes'], mayDos: [] }) },
        done: true,
      }) + '\n'));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise<void>(resolve => server.close(() => resolve()));
  });
  fs.writeFileSync(configFile, JSON.stringify({
    discovery: { localhost: false, tailscale: false, lan: false, openaiPorts: false },
    hosts: [{ name: 'fixture', ip: '127.0.0.1', port: (server.address() as { port: number }).port }],
  }));
  config.ollanet.machine = 'fixture';
  config.ollanet.cleanModel = model;
  config.ollanet.saveChats = false;
  const cleaning = new Promise<void>((resolve, reject) => {
    void cleanTranscription(audio, err => err ? reject(err) : resolve(), { reclean: true }).catch(reject);
  });
  const respond = await Promise.race([waiting, cleaning.then(() => { throw new Error('Cleanup completed without a model request.'); })]);
  const saved = saveTranscriptCorrection(request('readable'));
  respond();
  await cleaning;
  const doc = read();
  assert.equal(doc.text, original);
  assert.equal(doc.cleanedTranscription, cleanupText);
  assert.equal(doc.transcriptCorrectionsRevision, saved.revision);
  assert.deepEqual(doc.transcriptCorrections, saved.note.transcriptionJson.transcriptCorrections);
  assert.match(passagesForSource(doc, 'readable')[0].text, /Myra/);
  assert.equal(passageRevisionsFor(file, doc).audioRevision, saved.note.passageContext.audioRevision);
});
