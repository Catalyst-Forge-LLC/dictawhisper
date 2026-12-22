import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { config } from '../src/config.ts';
import { JournalIndex } from '../src/lib/journalIndexLib.ts';
import { loadJournalNotes, searchJournal } from '../src/lib/journalQueryLib.ts';
import { passageSourceFingerprint, semanticChunksFor } from '../src/lib/journalPassageLib.ts';
import { passageRevisionsFor, resolvePassageReference } from '../src/lib/passageEvidenceLib.ts';
import { buildTranscriptCorrection } from '../src/shared/transcriptCorrections.ts';
import type { TranscriptionDocument } from '../src/types/transcription.ts';

test('human corrections update word search and timed evidence while keeping Original available', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dicta-correction-search-'));
  const file = path.join(root, '2026-12-20 Garage.json');
  const oldRoots = config.watch.roots;
  config.watch.roots = [root];
  const index = new JournalIndex(path.join(root, 'journal.sqlite'));
  t.after(() => {
    index.close();
    config.watch.roots = oldRoots;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const text = 'Order the coper mounting bracket from the supplier.';
  const replacement = 'Order the nickelplate mounting bracket from the supplier.';
  const cue = { start: 6, end: 9, text, words: text.split(' ').map((word, i) => ({ word, start: 6 + i * 0.3, end: 6 + (i + 1) * 0.3 })) };
  const original: TranscriptionDocument = { entryId: 'fixture-garage', text, segments: [cue] };
  const write = (json: TranscriptionDocument) => {
    fs.writeFileSync(file, JSON.stringify(json));
    assert.ok(index.upsertSidecar(file));
  };
  fs.writeFileSync(file.replace(/\.json$/, '.wav'), 'synthetic audio');
  const find = (query: string) => index.searchPage({ query }).items;
  write(original);
  assert.equal(find('nickelplate').length, 0);

  const edit = buildTranscriptCorrection('original', cue, replacement);
  assert.ok(edit);
  const corrected: TranscriptionDocument = { ...original, transcriptCorrections: [{ ...edit, id: 'fixture-correction', createdAt: '2026-12-21T00:00:00.000Z' }] };
  write(corrected);
  const matched = find('nickelplate')[0]?.evidence;
  assert.equal(matched?.kind, 'passage');
  if (matched?.kind !== 'passage') assert.fail('Expected a corrected passage match');
  assert.equal(matched.reference.source, 'readable');
  assert.equal(matched.reference.start, 6);
  assert.match(matched.reference.quote, /nickelplate/);
  assert.ok(resolvePassageReference(file, corrected, matched.reference));
  assert.equal(passageRevisionsFor(file, original).original, passageRevisionsFor(file, corrected).original);
  assert.notEqual(passageSourceFingerprint(original), passageSourceFingerprint(corrected));
  assert.ok(semanticChunksFor(corrected).some(chunk => chunk.locator.source === 'readable' && chunk.text.includes('nickelplate')));
  assert.equal(searchJournal(loadJournalNotes([root]), { query: 'nickelplate' })[0]?.jsonFile, file);

  const reflowed = { ...corrected, cleanedTranscription: 'Order the coper mounting bracket from the supplier after checking the shelf.' };
  write(reflowed);
  assert.equal(find('nickelplate').length, 1);
  const after = find('nickelplate')[0].evidence;
  assert.ok(after?.kind === 'passage' && after.reference.quote.includes('after checking the shelf'));
  assert.equal(resolvePassageReference(file, reflowed, matched.reference), null);

  const changed = { ...reflowed, cleanedTranscription: 'The hardware was requested after the inspection.' };
  write(changed);
  const retained = find('nickelplate')[0];
  assert.deepEqual(retained?.evidence, { kind: 'correction', correctionId: 'fixture-correction', quote: 'nickelplate' });
  assert.equal(retained.cue, null);
  assert.ok(!semanticChunksFor(changed).some(chunk => chunk.text.includes('nickelplate')));

  write({ ...reflowed, transcriptCorrections: [] });
  assert.equal(find('nickelplate').length, 0);
  const modelWord = find('coper')[0].evidence;
  assert.ok(modelWord?.kind === 'passage' && modelWord.reference.quote.includes('coper'));
});
