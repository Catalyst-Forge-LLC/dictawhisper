import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { config } from '../src/config.ts';
import { JournalIndex, getJournalIndex, setJournalIndex } from '../src/lib/journalIndexLib.ts';
import { journalReviewOverview, revalidateReviewSources, selectReviewEvidence } from '../src/lib/journalReviewEvidenceLib.ts';
import { referenceForPassage } from '../src/lib/passageEvidenceLib.ts';
import type { TranscriptionDocument } from '../src/types/transcription.ts';

const range = { since: '2026-04-01', until: '2026-04-07' };

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-review-evidence-'));
  const library = path.join(root, 'library');
  const dbPath = path.join(root, 'journal.sqlite');
  const previous = { roots: config.watch.roots, drop: config.watch.browserDropFolder, index: getJournalIndex() };
  let index = new JournalIndex(dbPath);
  config.watch.roots = [library];
  config.watch.browserDropFolder = library;
  setJournalIndex(index);
  t.after(() => {
    config.watch.roots = previous.roots;
    config.watch.browserDropFolder = previous.drop;
    setJournalIndex(previous.index);
    index.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function save(name: string, json: TranscriptionDocument, options: { bookmark?: string; audio?: boolean; mtime?: string } = {}) {
    const file = path.join(library, `${name}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (options.audio) fs.writeFileSync(file.slice(0, -5) + '.wav', 'synthetic audio bytes');
    if (options.bookmark) {
      json.entryId ||= randomUUID();
      const reference = referenceForPassage(file, json, 'original', 0);
      assert.ok(reference);
      json.savedMoments = [{ id: randomUUID(), label: options.bookmark, createdAt: '2026-05-12T09:00:00.000Z', reference }];
    }
    fs.writeFileSync(file, JSON.stringify(json));
    if (options.mtime) fs.utimesSync(file, new Date(options.mtime), new Date(options.mtime));
    assert.ok(index.upsertSidecar(file));
    return file;
  }
  function reopenLegacyIndex() {
    index.close();
    const oldDb = new DatabaseSync(dbPath);
    oldDb.exec("DROP INDEX notes_recording_day; ALTER TABLE notes DROP COLUMN recording_day; UPDATE meta SET value = '7' WHERE key = 'schema_version';");
    oldDb.close();
    index = new JournalIndex(dbPath);
    setJournalIndex(index);
  }
  return { save, reopenLegacyIndex };
}

test('review scopes inclusive known days and saved moments by recording date through an index upgrade', async t => {
  const { save, reopenLegacyIndex } = fixture(t);
  const first = save('2026-04-01 planning', { text: 'We decided to book the hall.', segments: [{ text: 'We decided to book the hall.', start: 19, end: 23 }] }, { bookmark: 'Venue', audio: true });
  const last = save('2025-12-01 corrected', { text: 'What should we bring?', recordedDate: '2026-04-07', recordedAtSource: 'user' });
  save('2026-04-08 later', { text: 'Do this later.' }, { bookmark: 'Later' });
  save('2026/04/month-only', { text: 'The month is the only known part.' }, { bookmark: 'Date unknown' });
  save('bare title', { text: 'Only the file timestamp fell in the date range.' }, { mtime: '2026-04-02T09:00:00.000Z' });
  save('estimated day', { text: 'An unconfirmed sidecar date.', recordedDate: '2026-04-05', recordedAtSource: 'mtime' });
  save('2026-04-00 invalid', { text: 'An invalid filename date.' });
  const original = fs.readFileSync(first);

  reopenLegacyIndex();
  assert.deepEqual(fs.readFileSync(first), original);
  const overview = journalReviewOverview(range);
  assert.equal(overview.recordingCount, 2);
  assert.deepEqual(overview.savedMoments.map(({ label, day, start }) => ({ label, day, start })), [{ label: 'Venue', day: '2026-04-01', start: 19 }]);
  assert.equal(overview.hasMoreMoments, false);
  assert.deepEqual(journalReviewOverview({ since: '2026-05-12', until: '2026-05-12' }).savedMoments, []);

  const evidence = await selectReviewEvidence(range);
  assert.deepEqual(evidence.sources.map(source => source.file), [first, last]);
  assert.deepEqual(evidence.sources.map(source => source.day), ['2026-04-01', '2026-04-07']);
  assert.equal(evidence.narrowed, false);
  assert.deepEqual(revalidateReviewSources(evidence.sources), evidence.sources);
  fs.appendFileSync(first.slice(0, -5) + '.wav', 'changed');
  assert.deepEqual(revalidateReviewSources(evidence.sources).map(source => source.file), [last]);
});

test('review captures late voiced clues across a long recording and reports a bounded sample', async t => {
  const { save } = fixture(t);
  const segments = Array.from({ length: 81 }, (_, i) => ({
    text: `Routine observations and quiet scenery in segment ${i}.`, start: i * 30, end: i * 30 + 12,
  }));
  segments[75].text = 'We decided to reserve the hall for the afternoon.';
  segments[79].text = 'Who should open the hall on the actual day?';
  const long = save('2026-04-02 long', { text: segments.map(segment => segment.text).join(' '), segments }, { audio: true });
  save('2026-04-06 short', { text: 'We need to ask about the sound system.' });

  const evidence = await selectReviewEvidence(range);
  assert.ok(evidence.narrowed);
  assert.equal(evidence.sources.length, 12);
  assert.ok(evidence.sources.every(source => source.reference.source === 'original' && source.reference.quote.length <= 360));
  assert.ok(evidence.sources.some(source => source.file === long && source.reference.start === 2250 && /reserve the hall/.test(source.reference.quote)));
  assert.ok(evidence.sources.some(source => source.file === long && source.reference.start === 2370 && /open the hall/.test(source.reference.quote)));
  assert.ok(evidence.sources.some(source => source.day === '2026-04-06'));
});

test('review samples dates from both ends of a dense range and remains cancellable', async t => {
  const { save } = fixture(t);
  for (let i = 1; i <= 20; i += 1) {
    const day = `2026-04-${String(i).padStart(2, '0')}`;
    save(`${day} note`, { text: `We decided to reserve room ${i}.` });
  }
  const denseRange = { since: '2026-04-01', until: '2026-04-20' };
  const evidence = await selectReviewEvidence(denseRange);
  assert.equal(evidence.recordingCount, 20);
  assert.equal(evidence.narrowed, true);
  assert.equal(evidence.sources.length, 12);
  assert.equal(evidence.sources[0].day, denseRange.since);
  assert.equal(evidence.sources.at(-1)?.day, denseRange.until);
  const aborter = new AbortController();
  const pending = selectReviewEvidence(denseRange, aborter.signal);
  aborter.abort();
  await assert.rejects(pending, { name: 'AbortError' });
});
