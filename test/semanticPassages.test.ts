import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { config } from '../src/config.ts';
import { JournalIndex, type PassageEmbeddingSpace } from '../src/lib/journalIndexLib.ts';
import { PASSAGE_CHUNK_VERSION } from '../src/lib/journalPassageLib.ts';
import type { TranscriptionDocument } from '../src/types/transcription.ts';

const space: PassageEmbeddingSpace = { key: `test-model-a/${PASSAGE_CHUNK_VERSION}`, model: 'test-model-a', dimension: 2 };

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-semantic-passages-'));
  const previous = config.watch.roots;
  config.watch.roots = [root];
  const index = new JournalIndex(path.join(root, 'index.sqlite'));
  t.after(() => {
    config.watch.roots = previous;
    index.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function save(name: string, json: TranscriptionDocument) {
    const file = path.join(root, name + '.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(json));
    assert.ok(index.upsertSidecar(file));
    return file;
  }
  return { root, index, save };
}

function fill(index: JournalIndex, encode: (text: string) => number[], generation = space) {
  index.setPassageEmbeddingSpace(generation);
  for (let round = 0; round < 100; round++) {
    const jobs = index.nextPassageEmbeddings(16);
    assert.equal(index.putPassageEmbeddings(jobs, jobs.map(job => encode(job.text)), generation), jobs.length);
    const progress = index.passageEmbeddingState();
    if (progress.unplannedNotes === 0 && progress.total === progress.ready) return;
  }
  assert.fail('Passage index failed to finish.');
}

test('a meaning-only query reaches a distinct late recording and cites its actual playable cue', (t) => {
  const { index, save } = fixture(t);
  const initial = Array.from({ length: 65 }, (_, i) => ({
    text: `Unrelated introductory paragraph ${i}: we discussed the harvest, the afternoon rain, and the birds.`,
    start: i * 30,
    end: i * 30 + 10,
  }));
  const late = {
    text: 'The spare coupler is in the iron toolbox under the workbench.',
    start: 2099,
    end: 2104,
  };
  const segments = [...initial, late];
  const long = save('2026-10-20_Long note', { text: segments.map(cue => cue.text).join(' '), segments });
  fs.writeFileSync(long.slice(0, -5) + '.wav', 'local audio fixture');
  save('2026-10-21_Other note', { text: 'The spare umbrella was moved in the rain.' });
  save('2026-10-22_Another note', { text: 'The watering hose is in the shed.' });
  assert.equal(index.passageEmbeddingState().unplannedNotes, 3);
  assert.equal(index.passageEmbeddingState().total, 0, 'opening the index does not plan a background pass');

  fill(index, text => text.includes('coupler') ? [0, 1] : text.includes('hose') ? [0.8, 0.2] : [1, 0]);
  const state = index.passageEmbeddingState();
  assert.equal(state.readyNotes, 3);
  assert.ok(state.ready > 65);
  const query = 'Where did we leave the extra pipe fitting?';
  const result = index.searchPage({ query, mode: 'hybrid', queryEmbedding: [0, 1], passageEmbeddingSpace: space, limit: 1 });
  assert.equal(result.items[0].jsonFile, long);
  const evidence = result.items[0].evidence;
  assert.equal(evidence?.kind, 'passage');
  if (evidence?.kind !== 'passage') assert.fail('Expected an actual transcript passage.');
  assert.equal(evidence.match, 'meaning');
  assert.equal(evidence.reference.quote, late.text);
  assert.equal(evidence.reference.cueIndex, initial.length);
  assert.equal(evidence.reference.start, 2099);
  assert.equal(evidence.reference.source, 'original');
  assert.equal(evidence.reference.timing, 'exact');
  assert.equal(result.mode, 'hybrid');
  assert.equal(result.countKind, 'ranked');
  assert.equal(result.total, 2);
  assert.ok(result.nextCursor);
  const next = index.searchPage({ query, mode: 'hybrid', passageEmbeddingSpace: space, limit: 1, cursor: result.nextCursor });
  assert.match(next.items[0].jsonFile, /Another note/);
  assert.equal(index.searchPage({
    query: 'unrelated', mode: 'semantic', queryEmbedding: [-1, -1], passageEmbeddingSpace: space,
  }).total, 0, 'dissimilar passages are not labeled as meaning matches');

  fs.appendFileSync(long.slice(0, -5) + '.wav', 'replaced');
  const replaced = index.searchPage({ query, mode: 'semantic', queryEmbedding: [0, 1], passageEmbeddingSpace: space, limit: 1 });
  assert.equal(replaced.items[0].jsonFile, long);
  assert.equal(replaced.items[0].evidence, undefined, 'an unchanged quote cannot play against replaced audio');
});

test('word cursors survive passage writes and model/shape mismatches fall back to words', (t) => {
  const { index, save } = fixture(t);
  for (const day of [1, 2, 3]) save(`2026-09-0${day}_Note`, { text: 'Pocket lantern battery check.' });
  const opts = { query: 'lantern', mode: 'lex' as const, limit: 1 };
  const words = index.searchPage(opts);
  assert.ok(words.nextCursor);
  index.setPassageEmbeddingSpace(space);
  const jobs = index.nextPassageEmbeddings(2);
  assert.equal(jobs.length, 2);
  assert.throws(() => index.putPassageEmbeddings(jobs, [[1, 0], [NaN, 0]], space), /invalid passage vector/);
  assert.equal(index.passageEmbeddingState().ready, 0, 'an invalid batch does not commit earlier vectors');
  fill(index, () => [1, 0]);
  const next = index.searchPage({ ...opts, cursor: words.nextCursor });
  assert.notEqual(words.items[0].jsonFile, next.items[0].jsonFile);
  const semantic = { query: 'lantern', mode: 'hybrid' as const, queryEmbedding: [1, 0] };
  for (const passageEmbeddingSpace of [
    null,
    { ...space, key: 'different-model-and-same-dimension' },
    { ...space, dimension: 3 },
  ]) {
    const fallback = index.searchPage({ ...semantic, passageEmbeddingSpace });
    assert.equal(fallback.mode, 'lex');
    assert.equal(fallback.total, 3);
  }
  assert.equal(index.searchPage({ ...semantic, passageEmbeddingSpace: space, queryEmbedding: [1] }).mode, 'lex');
  assert.equal(index.searchPage({ ...semantic, passageEmbeddingSpace: space, queryEmbedding: [NaN, 0] }).mode, 'lex');
});

test('meaning candidates are filtered then grouped, and use the same current revision at retrieval', (t) => {
  const { root, index, save } = fixture(t);
  const denseSegments = Array.from({ length: 47 }, (_, i) => ({
    text: `An eligible maple decision ${i}.`, start: i, end: i + 1,
  }));
  const first = save('2026-08-01_Dense', { text: denseSegments.map(c => c.text).join(' '), segments: denseSegments, tags: ['keep'] });
  const second = save('2026-08-02_Second', { text: 'The revised layout followed the inspection.', tags: ['keep'] });
  save('2026-08-03_Excluded', { text: 'A closer yet unrelated candidate.', tags: ['elsewhere'] });
  fill(index, text => text.includes('closer') ? [1, 0] : text.includes('maple') ? [1, 0.2] : [1, 0.4]);
  const opt = { query: 'when did plans take shape', mode: 'semantic' as const, tags: ['keep'], limit: 1, passageEmbeddingSpace: space };
  const result = index.searchPage({ ...opt, queryEmbedding: [1, 0] });
  assert.equal(result.total, 2);
  assert.equal(result.items[0].jsonFile, first);
  assert.ok(result.nextCursor);

  // The pending source can change on disk before the watcher updates the index.
  fs.writeFileSync(second, JSON.stringify({ text: 'A substantially different transcript.', tags: ['keep'] }));
  const next = index.searchPage({ ...opt, cursor: result.nextCursor });
  assert.equal(next.items[0].jsonFile, second);
  assert.equal(next.items[0].evidence, undefined, 'no stale quotation or audio reference');
  const ready = index.passageEmbeddingState().ready;
  index.upsertSidecar(second);
  assert.equal(index.passageEmbeddingState().ready, ready - 1);
  const pending = index.nextPassageEmbeddings(1)[0];
  assert.match(pending.text, /different transcript/);
  fs.writeFileSync(second, JSON.stringify({ text: 'Another revision arrived first.', tags: ['keep'] }));
  index.upsertSidecar(second);
  assert.equal(index.putPassageEmbedding(pending, [1, 0], space), false);

  const renamed = path.join(root, '2026-08-01_Renamed.json');
  fs.renameSync(first, renamed);
  index.relocateSidecar(first, renamed);
  assert.equal(index.passageEmbeddingState().ready, ready - 1, 'an unchanged transcript can move without re-embedding');
  assert.equal(index.searchPage({ ...opt, queryEmbedding: [1, 0] }).items[0].jsonFile, renamed);

  const oldJob = index.nextPassageEmbeddings(1)[0];
  const newSpace = { ...space, key: 'replacement-model', model: 'replacement-model' };
  index.setPassageEmbeddingSpace(newSpace);
  assert.equal(index.passageEmbeddingState().ready, 0);
  assert.equal(index.putPassageEmbedding(oldJob, [0, 1], space), false, 'a delayed embedding must not repopulate the old space');
});

test('fragmented Original gains aligned paragraph context while unverified Readable is skipped', (t) => {
  const { index, save } = fixture(t);
  const phrases = ['take the wrench', 'open the dusty', 'rear panel slowly', 'turn the brass valve',
    'close everything again', 'and wash your hands', 'before lunch'];
  const segments = phrases.map((phrase, index) => ({
    start: 20 + index * 2, end: 20 + index * 2 + 1, text: phrase,
    words: phrase.split(' ').map((word, offset) => ({
      word, start: 20 + index * 2 + offset / 5, end: 20 + index * 2 + (offset + 1) / 5,
    })),
  }));
  const raw = phrases.join(' ');
  const cleanedTranscription = 'Take the wrench. Open the dusty rear panel slowly, turn the brass valve, close everything again, and wash your hands before lunch.';
  const aligned = save('2026-08-05_Aligned', { text: raw, cleanedTranscription, segments });
  fs.writeFileSync(aligned.slice(0, -5) + '.wav', 'local audio fixture');
  const stale = 'Turn the brass valve and fabricate a research satellite with new titanium shielding.';
  save('2026-08-06_Unverified', {
    text: raw, cleanedTranscription: stale, segments,
    playbackCuesSource: 'words', playbackCues: [{ text: stale, start: 20, end: 32.6 }],
  });
  const embedded: string[] = [];
  fill(index, text => {
    embedded.push(text);
    return text === cleanedTranscription ? [1, 0] : [1, 0.7];
  });
  assert.ok(embedded.includes(phrases.at(-1)!));
  assert.ok(!embedded.includes(stale), 'cached Readable times alone do not prove alignment');
  const match = index.searchPage({
    query: 'how did I get to the shutoff', mode: 'semantic', queryEmbedding: [1, 0], passageEmbeddingSpace: space, limit: 1,
  });
  assert.equal(match.items[0].jsonFile, aligned);
  const evidence = match.items[0].evidence;
  assert.equal(evidence?.kind, 'passage');
  if (evidence?.kind !== 'passage') assert.fail('Expected aligned paragraph evidence.');
  assert.equal(evidence.reference.source, 'readable');
  assert.equal(evidence.reference.quote, cleanedTranscription);
  assert.equal(evidence.reference.start, 20);
  assert.equal(evidence.reference.timing, 'estimated');
});

test('a long untimed cue indexes late text in a bounded exact window', (t) => {
  const { index, save } = fixture(t);
  const body = `${'This is routine inventory. '.repeat(360)}A tiny heirloom compass has a broken needle.`;
  const file = save('2026-10-24_Archive', { text: body });
  fill(index, text => text.includes('heirloom compass') ? [0, 1] : [1, 0]);
  const result = index.searchPage({ query: 'unaligned magnetic pointer', mode: 'semantic', queryEmbedding: [0, 1], passageEmbeddingSpace: space });
  assert.equal(result.items[0].jsonFile, file);
  const evidence = result.items[0].evidence;
  assert.equal(evidence?.kind, 'passage');
  if (evidence?.kind !== 'passage') assert.fail('Expected a text reference.');
  const ref = evidence.reference;
  assert.ok(ref.from > 8000);
  assert.equal(ref.quote, body.slice(ref.from, ref.to));
  assert.match(ref.quote, /heirloom compass/);
  assert.ok(ref.quote.length <= 360);
  assert.equal(ref.start, null);
});
