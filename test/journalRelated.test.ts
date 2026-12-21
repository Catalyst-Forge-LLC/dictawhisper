import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { config } from '../src/config.ts';
import { JournalIndex, getJournalIndex, setJournalIndex } from '../src/lib/journalIndexLib.ts';
import { relatedRecordings, updateRelatedDismissal } from '../src/lib/journalRelatedLib.ts';
import { referenceForPassage } from '../src/lib/passageEvidenceLib.ts';
import type { TranscriptionDocument } from '../src/types/transcription.ts';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-related-'));
  const library = path.join(root, 'library');
  const before = { watchRoots: config.watch.roots, browserDrop: config.watch.browserDropFolder, indexFile: config.journal.index, index: getJournalIndex() };
  config.watch.roots = [library];
  config.watch.browserDropFolder = library;
  config.journal.index = path.join(root, 'journal.sqlite');
  let index = new JournalIndex(config.journal.index);
  setJournalIndex(index);
  t.after(() => {
    index.close();
    config.watch.roots = before.watchRoots;
    config.watch.browserDropFolder = before.browserDrop;
    config.journal.index = before.indexFile;
    setJournalIndex(before.index);
    fs.rmSync(root, { recursive: true, force: true });
  });
  function write(name: string, json: TranscriptionDocument, audio = false) {
    const file = path.join(library, `${name}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (audio) fs.writeFileSync(file.slice(0, -5) + '.wav', 'synthetic audio');
    fs.writeFileSync(file, JSON.stringify(json));
    assert.ok(index.upsertSidecar(file));
    return file;
  }
  function move(file: string, newName: string) {
    const next = path.join(library, `${newName}.json`);
    fs.renameSync(file, next);
    index.removeSidecar(file);
    assert.ok(index.upsertSidecar(next));
    return next;
  }
  function reopenWithoutFollowUpIndex() {
    index.close();
    const before = new DatabaseSync(config.journal.index);
    before.exec("DROP INDEX notes_follow_up_source; ALTER TABLE notes DROP COLUMN follow_up_source; UPDATE meta SET value = '8' WHERE key = 'schema_version';");
    before.close();
    index = new JournalIndex(config.journal.index);
    setJournalIndex(index);
  }
  return { write, move, reopenWithoutFollowUpIndex };
}

test('related lookup gives an exact Original passage for shared speech, without inferring links from unrelated tags or cleanup', t => {
  const { write } = fixture(t);
  const source = write('2026-05-28 planning', { text: 'I saw a Copper Lantern inside the old hall.', tags: ['Home'] });
  const spoken = 'Behind the Copper Lantern there is an old note.';
  const target = write('2026-06-01 recording', {
    text: `Earlier words. ${spoken}`, tags: ['Places'],
    segments: [{ text: 'Earlier words.', start: 0, end: 5 }, { text: spoken, start: 48, end: 52 }],
  }, true);
  write('2026-06-02 shared-tag-only', { text: 'I walked along the windy beach.', tags: ['Home'] });
  write('2026-06 cleaned-only', { text: 'This mentions a novel train.', cleanedTranscription: 'This mentions a Copper Lantern.' });
  const cold = fs.readFileSync(source, 'utf8');
  const { items } = relatedRecordings(source);
  assert.equal(items.length, 1);
  assert.equal(items[0].file, target);
  assert.equal(items[0].day, '2026-06-01');
  assert.match(items[0].reason, /Copper Lantern/);
  assert.equal(items[0].reference?.quote, spoken);
  assert.equal(items[0].reference?.start, 48);
  assert.equal(items[0].reference?.source, 'original');
  assert.equal(fs.readFileSync(source, 'utf8'), cold);
  assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).entryId, undefined);

  fs.writeFileSync(target, JSON.stringify({ text: 'Original recording changed after the index read.' }));
  assert.deepEqual(relatedRecordings(source).items, []);
});

test('linked follow-ups appear from both sides and keep their saved-moment target after index migration', t => {
  const { write, reopenWithoutFollowUpIndex } = fixture(t);
  const original = { entryId: randomUUID(), text: 'Begin. I called about the permit.', segments: [
    { text: 'Begin.', start: 0, end: 3 }, { text: 'I called about the permit.', start: 52, end: 56 },
  ] } satisfies TranscriptionDocument;
  const source = write('2026-05-28 earlier call', original, true);
  const reference = referenceForPassage(source, original, 'original', 1);
  assert.ok(reference);
  const momentId = randomUUID();
  write('2026-05-28 earlier call', { ...original, savedMoments: [{ id: momentId, createdAt: '2026-06-01T12:00:00.000Z', reference }] });
  const followUp = write('2026-06 later call', { entryId: randomUUID(), text: 'The business owner returned my voicemail.',
    followUp: { entryId: original.entryId, momentId },
  });
  const before = fs.readFileSync(followUp, 'utf8');
  reopenWithoutFollowUpIndex();
  assert.equal(fs.readFileSync(followUp, 'utf8'), before);
  const backward = relatedRecordings(followUp).items[0];
  assert.equal(backward.file, source);
  assert.match(backward.reason, /follows up/);
  assert.equal(backward.reference?.start, 52);
  const forward = relatedRecordings(source).items[0];
  assert.equal(forward.file, followUp);
  assert.match(forward.reason, /follow-up/);
  assert.equal(forward.day, '');
});

test('hiding a legacy suggestion survives renames and Undo restores it without touching its recording', t => {
  const { write, move } = fixture(t);
  const source = write('2026-05-28 earlier', { text: 'I visited Copper Lantern.' });
  const target = write('2026-05-30 later', { text: 'Copper Lantern is available.' });
  const request = { action: 'dismiss', file: source, relatedFile: target };
  const result = updateRelatedDismissal(request);
  assert.ok('dismissal' in result && result.dismissal);
  assert.deepEqual(updateRelatedDismissal(request), result);
  assert.deepEqual(relatedRecordings(source).items, []);
  const movedSource = move(source, '2026-05-28 renamed');
  const movedTarget = move(target, '2026-05-30 renamed');
  assert.deepEqual(relatedRecordings(movedSource).items, []);
  const beforeUndo = fs.readFileSync(movedTarget, 'utf8');
  assert.deepEqual(updateRelatedDismissal({ action: 'restore', dismissal: result.dismissal }), { restored: true });
  assert.equal(relatedRecordings(movedSource).items[0].file, movedTarget);
  assert.equal(fs.readFileSync(movedTarget, 'utf8'), beforeUndo);
});

test('related lookup skips ambiguous entry identities', t => {
  const { write } = fixture(t);
  const id = randomUUID();
  const source = write('2026-07-01 earlier', { text: 'I bought pink azaleas.' });
  write('2026-07-02 later', { entryId: id, text: 'Pink azaleas need shade.' });
  write('2026-07-03 duplicate', { entryId: id, text: 'This recording has the same identity.' });
  assert.deepEqual(relatedRecordings(source).items, []);
});
