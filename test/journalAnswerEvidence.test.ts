import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { config } from '../src/config.ts';
import { selectAnswerEvidence, revalidateAnswerSources } from '../src/lib/journalAnswerEvidenceLib.ts';
import { JournalIndex, getJournalIndex, setJournalIndex } from '../src/lib/journalIndexLib.ts';
import { passageRevisionsFor } from '../src/lib/passageEvidenceLib.ts';
import type { TranscriptionDocument } from '../src/types/transcription.ts';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-answer-evidence-'));
  const library = path.join(root, 'recordings');
  const index = new JournalIndex(path.join(root, 'journal.sqlite'));
  const previous = { roots: config.watch.roots, drop: config.watch.browserDropFolder, mode: config.journal.search, index: getJournalIndex() };
  config.watch.roots = [library];
  config.watch.browserDropFolder = library;
  config.journal.search = 'lex';
  setJournalIndex(index);
  t.after(() => {
    config.watch.roots = previous.roots;
    config.watch.browserDropFolder = previous.drop;
    config.journal.search = previous.mode;
    setJournalIndex(previous.index);
    index.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function save(name: string, json: TranscriptionDocument, base = library) {
    const file = path.join(base, name + '.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(json));
    return file;
  }
  function indexEntry(name: string, json: TranscriptionDocument, base?: string) {
    const file = save(name, json, base);
    assert.ok(index.upsertSidecar(file));
    return file;
  }
  return { root, library, index, indexEntry, save };
}

test('recording answers recover late supporting speech and exclude unrelated notes', async t => {
  const { indexEntry } = fixture(t);
  const segments = Array.from({ length: 80 }, (_, ordinal) => ({
    text: `The usual unrelated field notes. Listening to birds as the morning fog rolls away. We watched the leaves and finished reflection number ${ordinal}.`,
    start: ordinal * 30,
    end: ordinal * 30 + 11,
  }));
  const quote = 'I did not approve replacing the boiler. We still need an inspection.';
  segments.push({ text: quote, start: 2400, end: 2407 });
  const file = indexEntry('2026-04-05_reflection', { text: segments.map(cue => cue.text).join(' '), segments });
  indexEntry('2026-04-06_elsewhere', { text: 'The boiler replacement was approved.' });
  fs.writeFileSync(file.slice(0, -5) + '.wav', 'synthetic audio bytes');

  const evidence = await selectAnswerEvidence({ kind: 'recording', file }, 'Did I approve replacing the boiler?');
  assert.equal(evidence.entryCount, 1);
  assert.ok(evidence.narrowed);
  assert.equal(evidence.sources[0].reference.quote, quote);
  assert.equal(evidence.sources[0].reference.start, 2400);
  assert.equal(evidence.sources[0].day, '2026-04-05');
  assert.ok(evidence.sources.every(source => source.file === file));
  assert.deepEqual(revalidateAnswerSources(evidence.sources), evidence.sources);

  fs.appendFileSync(file.slice(0, -5) + '.wav', 'new audio');
  assert.deepEqual(revalidateAnswerSources(evidence.sources), []);
  const unsupported = await selectAnswerEvidence({ kind: 'recording', file }, 'Which planet supports a settlement?');
  assert.deepEqual(unsupported.sources, []);
});

test('result evidence retains committed query, date, tag, folder and starred restrictions', async t => {
  const { index, indexEntry } = fixture(t);
  const first = indexEntry('2026-04-01_work', { text: 'Dana said the shipment will arrive Friday.', starred: true, tags: ['logistics'] });
  const second = indexEntry('2026-04-03_work', { text: 'Dana clarified the shipment will arrive Saturday.', starred: true, tags: ['logistics'] });
  indexEntry('2026-05-01_other-month', { text: 'Dana mentioned the shipment may be delayed.', starred: true, tags: ['logistics'] });
  indexEntry('2026-04-04_other-tag', { text: 'Dana confirmed the shipment was canceled.', starred: true, tags: ['personal'] });
  indexEntry('_holding/2026-04-05_holding', { text: 'Dana joked the shipment arrived yesterday.', starred: true, tags: ['logistics'] });
  indexEntry('2026-04-06_unstarred', { text: 'Dana forgot the shipment altogether.', tags: ['logistics'] });
  indexEntry('2026-04-07_no-match', { text: 'Dana needs advice.', starred: true, tags: ['logistics'] });
  const evidence = await selectAnswerEvidence({ kind: 'results', search: {
    query: 'shipment', mode: 'lex', year: '2026', month: '04', starred: true, tags: ['logistics'], folder: 'active',
  } }, 'What did Dana say about shipment timing?');
  assert.equal(evidence.entryCount, 2);
  assert.deepEqual(evidence.sources.map(source => source.file).sort(), [first, second].sort());
  assert.deepEqual(evidence.sources.map(source => source.day).sort(), ['2026-04-01', '2026-04-03']);
  assert.ok(evidence.sources.some(source => source.reference.quote.includes('Friday')));
  assert.ok(evidence.sources.some(source => source.reference.quote.includes('Saturday')));

  // The internal question search cannot find a closer entry outside the captured set.
  assert.equal(index.searchPage({ query: 'shipment', entryFiles: [first] }).total, 1);
  assert.equal(index.searchPage({ query: 'shipment', entryFiles: [] }).total, 0);

  fs.writeFileSync(first, JSON.stringify({ text: 'Dana said the shipment will arrive Friday.', starred: true, tags: ['personal'] }));
  assert.deepEqual(revalidateAnswerSources(evidence.sources).map(source => source.file), [second]);
});

test('selected cue uses current server text and rejects stale, trashed or ineligible sources', async t => {
  const { index, indexEntry, library, root } = fixture(t);
  const json = { text: 'First passage. Second passage.', segments: [
    { text: 'First passage.', start: 0, end: 2 },
    { text: 'Second passage.', start: 10, end: 12 },
  ] };
  const file = indexEntry('2026-04-01_note', json);
  const selector = { source: 'original' as const, cueIndex: 1, transcriptRevision: passageRevisionsFor(file, json).original };
  const scope = { kind: 'recording' as const, file, passages: [selector] };
  const evidence = await selectAnswerEvidence(scope, 'Summarize what I selected.');
  assert.deepEqual(evidence.sources.map(source => source.reference.quote), ['Second passage.']);

  await assert.rejects(selectAnswerEvidence({
    ...scope, passages: [{ ...selector, transcriptRevision: 'outdated' }],
  }, 'Summarize what I selected.'), { code: 'stale_sources' });
  const trash = path.join(library, '.dictawhisper', 'trash', 'note.json');
  fs.mkdirSync(path.dirname(trash), { recursive: true });
  fs.renameSync(file, trash);
  assert.deepEqual(revalidateAnswerSources(evidence.sources), []);
  await assert.rejects(selectAnswerEvidence({ ...scope, file: trash }, 'Read it.'), { code: 'recording_unavailable' });

  const outside = indexEntry('2026-04-01_outside', json, root);
  assert.ok(index.passageEntry(outside), 'an accidentally indexed file can be outside configured roots');
  await assert.rejects(selectAnswerEvidence({ ...scope, file: outside }, 'Read it.'), { code: 'recording_unavailable' });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(selectAnswerEvidence(scope, 'Read it.', controller.signal), { name: 'AbortError' });
});

test('manual selection retains the relevant end of a long cue within the excerpt budget', async t => {
  const { indexEntry } = fixture(t);
  const quote = 'I ordered the spare circuit breaker after the inspection.';
  const text = `${'Routine patio planning and garden cleanup. '.repeat(220)}${quote}`;
  const json = { text, segments: [{ text, start: 85, end: 110 }] };
  const file = indexEntry('2026-04-16_long-cue', json);
  const evidence = await selectAnswerEvidence({
    kind: 'recording', file, passages: [{ source: 'original', cueIndex: 0, transcriptRevision: passageRevisionsFor(file, json).original }],
  }, 'Did I order the circuit breaker?');
  const first = evidence.sources[0]?.reference;
  assert.ok(first && first.quote.includes(quote));
  assert.ok(first.from > 8000);
  assert.equal(first.quote, text.slice(first.from, first.to));
  assert.ok(evidence.sources.length <= 12);
});
