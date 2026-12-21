import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { config } from '../src/config.ts';
import { JournalIndex } from '../src/lib/journalIndexLib.ts';
import { passageRevisionsFor, resolvePassageReference } from '../src/lib/passageEvidenceLib.ts';
import type { TranscriptionDocument } from '../src/types/transcription.ts';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-passage-evidence-'));
  const index = new JournalIndex(path.join(root, 'journal.sqlite'));
  const previousRoots = config.watch.roots;
  config.watch.roots = [root];
  t.after(() => {
    config.watch.roots = previousRoots;
    index.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function write(name: string, json: TranscriptionDocument, audio = true) {
    const file = path.join(root, name + '.json');
    fs.writeFileSync(file, JSON.stringify(json));
    if (audio) fs.writeFileSync(path.join(root, name + '.wav'), 'synthetic audio bytes');
    index.upsertSidecar(file);
    return file;
  }
  return { index, write };
}

test('finds a late Original-only passage with all words, and validates its source and audio revisions', t => {
  const { index, write } = fixture(t);
  const quote = 'The <literal> garage near the drain, under the stairs.';
  const fillers = Array.from({ length: 300 }, (_, i) => ({
    text: `Background filler from earlier in the recording number ${i}.`, start: i * 5, end: i * 5 + 4,
  }));
  const segments = [
    { text: 'Literal occurs here alone.', start: 0, end: 3 },
    ...fillers,
    { text: quote, start: 2101, end: 2106 },
  ];
  const json: TranscriptionDocument = {
    entryId: 'fixture-original',
    text: segments.map(cue => cue.text).join(' '),
    cleanedTranscription: 'Garage maintenance.\n\nA summary about the drain.',
    segments,
  };
  const file = write('2026-10-02-Late', json);
  const page = index.searchPage({ query: 'literal drain', sort: 'oldest' });
  assert.equal(page.total, 1);
  assert.equal(page.items[0].cue, null, 'old clients must not jump within Readable');
  const result = page.items[0].evidence;
  assert.equal(result?.kind, 'passage');
  if (result?.kind !== 'passage') assert.fail('passage reference expected');
  const ref = result.reference;
  assert.deepEqual(
    { source: ref.source, quote: ref.quote, cue: ref.cueIndex, start: ref.start, end: ref.end, timing: ref.timing },
    { source: 'original', quote, cue: segments.length - 1, start: 2101, end: 2106, timing: 'exact' },
  );
  assert.equal(page.items[0].snippet, quote);
  assert.equal(ref.transcriptRevision, passageRevisionsFor(file, json).original);
  assert.equal(ref.audioRevision, passageRevisionsFor(file, json).audioRevision);
  assert.deepEqual(resolvePassageReference(file, json, ref), ref);
  assert.equal(resolvePassageReference(file, json, { ...ref, cueIndex: 0 }), null);
  assert.equal(resolvePassageReference(file, { ...json, segments: segments.slice(0, -1) }, ref), null);
  fs.writeFileSync(file.replace(/\.json$/, '.wav'), 'replacement audio with different bytes');
  assert.notEqual(passageRevisionsFor(file, json).audioRevision, ref.audioRevision);
});

test('gives no passage for metadata or distributed matches and preserves the ordered page', t => {
  const { index, write } = fixture(t);
  write('2025-01-01', { displayTitle: 'Garden hose', text: 'Discussed the weather.' });
  write('2025-01-02', { tags: ['garden-hose'], text: 'Discussed the weather.' });
  write('2025-01-03', { text: 'The garden is dry.\n\nI saw a hose.' });
  write('2025-01-04-garden-hose', { text: 'Discussed the weather.' });
  const query = { query: 'garden hose', sort: 'oldest' as const, limit: 2 };
  const first = index.searchPage(query);
  assert.equal(first.countKind, 'exact');
  assert.equal(first.total, 4);
  assert.deepEqual(first.items.map(hit => hit.evidence), [{ kind: 'title' }, { kind: 'tags' }]);
  assert.ok(first.nextCursor);
  const next = index.searchPage({ ...query, cursor: first.nextCursor });
  assert.deepEqual(next.items.map(hit => hit.evidence), [{ kind: 'distributed' }, { kind: 'filename' }]);
  assert.ok([...first.items, ...next.items].every(hit => hit.cue === null));
  assert.equal(next.total, first.total);
});

test('keeps the match near the beginning of the excerpt without losing its actual offset', t => {
  const { index, write } = fixture(t);
  const text = 'Earlier context. '.repeat(28) + 'The garage drain was clogged.';
  write('2026-10-02-long', {
    text, segments: [{ text, start: 14, end: 24 }],
  });
  const hit = index.searchPage({ query: 'garage drain' }).items[0].evidence;
  assert.equal(hit?.kind, 'passage');
  if (hit?.kind !== 'passage') assert.fail('passage reference expected');
  const { from, to, quote } = hit.reference;
  assert.ok(from > 0);
  assert.equal(quote, text.slice(from, to));
  assert.ok(quote.indexOf('garage drain') > 0 && quote.indexOf('garage drain') <= 48);
});

test('uses Readable when possible and marks timed alignment estimated or missing audio unavailable', t => {
  const { index, write } = fixture(t);
  const source = 'Find the useful clipping today.';
  const json: TranscriptionDocument = {
    text: source,
    cleanedTranscription: source,
    segments: [{
      text: source, start: 5, end: 9,
      words: source.split(' ').map((word, pos) => ({ word, start: 5 + pos * 0.7, end: 5.6 + pos * 0.7 })),
    }],
  };
  write('2026-10-01-present', json);
  write('2026-10-02-missing', json, false);
  const page = index.searchPage({ query: 'useful clipping', sort: 'oldest' });
  const evidence = page.items.map(hit => hit.evidence);
  assert.equal(evidence[0]?.kind, 'passage');
  assert.equal(evidence[1]?.kind, 'passage');
  if (evidence[0]?.kind !== 'passage' || evidence[1]?.kind !== 'passage') assert.fail('passage references expected');
  assert.equal(evidence[0].reference.source, 'readable');
  assert.equal(evidence[0].reference.start, 5);
  assert.equal(evidence[0].reference.timing, 'estimated');
  assert.equal(evidence[1].reference.start, null);
  assert.equal(evidence[1].reference.audioRevision, null);
  assert.equal(evidence[1].reference.timing, 'unavailable');
});
