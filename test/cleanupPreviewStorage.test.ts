import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { config } from '../src/config.ts';
import { ActivityStore, activity, setActivityStore } from '../src/lib/activityLib.ts';
import {
  applyCleanupPreview, getCleanupPreview, readCleanupPreviewEntry, saveCleanupPreview, undoCleanupPreview,
} from '../src/lib/cleanupPreviewStorageLib.ts';
import { moveToTrash, purgeTrash } from '../src/lib/entryBundleLib.ts';
import { JournalIndex, getJournalIndex, setJournalIndex } from '../src/lib/journalIndexLib.ts';
import { mayDoExtractionState, mayDoSourceHash } from '../src/lib/mayDoLib.ts';
import type { CleanupPreviewDestination, CleanupPreviewOutput } from '../src/shared/cleanupPreview.ts';
import type { TranscriptionDocument } from '../src/types/transcription.ts';

const original = 'I told Yara I would not pay $47 until May 8. I should send the receipt.';
const current = 'I told Yara I would not pay $47 until May 8. I should send the receipt.';
const destination: CleanupPreviewDestination = { model: 'qwen4', host: 'http://127.0.0.1:11434', backend: 'ollama' };
const output: CleanupPreviewOutput = {
  text: 'I told Yara I would not pay $47 until May 8.\n\nI should send the receipt.',
  issues: [], elapsedMs: 398, promptVersion: 1,
};

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-cleanup-preview-'));
  const previous = {
    roots: config.watch.roots, drop: config.watch.browserDropFolder, activity, index: getJournalIndex(),
  };
  config.watch.roots = [root];
  config.watch.browserDropFolder = root;
  const store = new ActivityStore();
  setActivityStore(store);
  const index = new JournalIndex(path.join(root, 'journal.sqlite'));
  setJournalIndex(index);
  t.after(() => {
    setJournalIndex(previous.index);
    index.close();
    setActivityStore(previous.activity);
    config.watch.roots = previous.roots;
    config.watch.browserDropFolder = previous.drop;
    fs.rmSync(root, { recursive: true, force: true });
  });

  function create(name: string, change: Partial<TranscriptionDocument> = {}) {
    const file = path.join(root, name + '.json');
    const audio = path.join(root, name + '.wav');
    const json: TranscriptionDocument = {
      text: original,
      cleanedTranscription: current,
      cleanup: { text: current, promptVersion: 4, model: 'classic', host: 'previous' },
      tags: ['old'],
      mayDos: [{
        id: 'action-one', title: 'Send the receipt', verb: 'send', sourceQuote: 'I should send the receipt.',
        start: null, end: null, status: 'selected', createdAt: '2026-10-01', updatedAt: '2026-10-01',
      }],
      mayDoExtraction: { version: 1, sourceKind: 'original', sourceHash: mayDoSourceHash(original), createdAt: '2026-10-01' },
      ...change,
    };
    const patch = (value: TranscriptionDocument) => {
      fs.writeFileSync(file, JSON.stringify(value, null, 2));
      index.upsertSidecar(file);
    };
    patch(json);
    fs.writeFileSync(audio, 'mock audio');
    return {
      file, audio, json, patch,
      read: () => JSON.parse(fs.readFileSync(file, 'utf8')) as TranscriptionDocument,
      bytes: () => fs.readFileSync(file, 'utf8'),
      preview: () => saveCleanupPreview(readCleanupPreviewEntry(file), destination, output),
    };
  }
  return { root, index, store, create };
}

test('preview is durable and byte-preserving on a legacy sidecar, then apply and undo merge current human edits', async t => {
  const { create, root } = fixture(t);
  const note = create('2026-10-01_Receipt');
  const baseline = note.bytes();
  const preview = note.preview();
  assert.equal(note.bytes(), baseline);
  assert.equal(note.read().entryId, undefined);
  assert.equal(preview.current, current);
  assert.equal(preview.candidate, output.text);
  assert.equal(preview.currentModel, 'classic');
  assert.ok(preview.audioRevision);
  assert.ok(fs.existsSync(path.join(root, '.dictawhisper', 'cleanup-previews', preview.id + '.json')));
  assert.equal(getCleanupPreview(note.file)?.canApply, true);

  const humanEdit = note.read();
  humanEdit.displayTitle = 'A human title';
  humanEdit.starred = true;
  humanEdit.tags = ['human-tag'];
  humanEdit.entryId = 'legacy-now-has-an-id';
  humanEdit.mayDos![0].status = 'done';
  note.patch(humanEdit);
  const applied = await applyCleanupPreview(note.file, preview.id);
  const written = note.read();
  assert.equal(applied.status, 'applied');
  assert.equal(applied.canUndo, true);
  assert.equal(written.cleanup?.versionId, preview.id);
  assert.equal(written.cleanup?.backend, 'ollama');
  assert.equal(written.cleanupHistory?.[0].model, 'classic');
  assert.equal(written.text, original);
  assert.equal(written.cleanedTranscription, output.text);
  assert.equal(written.displayTitle, 'A human title');
  assert.equal(written.starred, true);
  assert.deepEqual(written.tags, ['human-tag']);
  assert.equal(written.mayDos?.[0].status, 'done');
  assert.deepEqual(written.mayDoExtraction, humanEdit.mayDoExtraction);
  assert.equal(mayDoExtractionState(written), 'current');
  assert.equal((await applyCleanupPreview(note.file, preview.id)).status, 'applied');

  written.tags = ['after-acceptance'];
  written.displayTitle = 'Renamed later';
  written.mayDos![0].status = 'dismissed';
  note.patch(written);
  const undone = await undoCleanupPreview(note.file, preview.id);
  const restored = note.read();
  assert.equal(undone.status, 'undone');
  assert.equal(restored.cleanedTranscription, current);
  assert.deepEqual(restored.cleanup, humanEdit.cleanup);
  assert.deepEqual(restored.tags, ['after-acceptance']);
  assert.equal(restored.displayTitle, 'Renamed later');
  assert.equal(restored.mayDos?.[0].status, 'dismissed');
  assert.equal((await undoCleanupPreview(note.file, preview.id)).status, 'undone');
  await assert.rejects(applyCleanupPreview(note.file, preview.id), { code: 'stale_preview' });
});

test('stale transcripts, replaced audio and active writers block mutations; an intervening cleanup blocks Undo', async t => {
  const { create, store } = fixture(t);
  const note = create('2026-10-02_Receipt');
  const first = note.preview();
  note.patch({ ...note.read(), cleanedTranscription: 'A later Readable edit.' });
  assert.equal(getCleanupPreview(note.file, first.id)?.status, 'stale');
  await assert.rejects(applyCleanupPreview(note.file, first.id), { code: 'stale_preview' });
  assert.equal(note.read().cleanedTranscription, 'A later Readable edit.');

  const replaced = note.preview();
  fs.writeFileSync(note.audio, 'different audio bytes');
  assert.equal(getCleanupPreview(note.file, replaced.id)?.audioRevision, null);
  await assert.rejects(applyCleanupPreview(note.file, replaced.id), { code: 'stale_preview' });

  const final = note.preview();
  store.update(note.file, 'cleaning', { hasTranscript: true });
  await assert.rejects(applyCleanupPreview(note.file, final.id), { code: 'busy' });
  store.update(note.file, 'ready', { hasTranscript: true });
  await applyCleanupPreview(note.file, final.id);
  note.patch({ ...note.read(), cleanedTranscription: 'Another cleanup won.' });
  assert.equal(getCleanupPreview(note.file, final.id)?.canUndo, false);
  await assert.rejects(undoCleanupPreview(note.file, final.id), { code: 'stale_preview' });
  assert.equal(note.read().cleanedTranscription, 'Another cleanup won.');
});

test('a stable entry can move with its preview and confirmed Trash purge removes the stored excerpt', async t => {
  const { create, index, root } = fixture(t);
  const note = create('2026-10-03_Receipt', { entryId: 'stable-recording-id' });
  const unrelated = create('2026-10-04_Unrelated', { entryId: 'different-entry-id' });
  const preview = note.preview();
  const keep = unrelated.preview();
  const directory = path.join(root, '.dictawhisper', 'cleanup-previews');
  const moved = path.join(root, '2026-10-03_Renamed.json');
  fs.renameSync(note.file, moved);
  fs.renameSync(note.audio, moved.replace(/\.json$/, '.wav'));
  index.relocateSidecar(note.file, moved);
  assert.equal(getCleanupPreview(moved, preview.id)?.canApply, true);
  assert.equal(getCleanupPreview(unrelated.file, preview.id), null);
  const trashed = await moveToTrash(moved);
  assert.ok(fs.existsSync(path.join(directory, preview.id + '.json')), 'ordinary Trash preserves the preview for recovery');
  assert.throws(() => getCleanupPreview(moved, preview.id), { code: 'recording_unavailable' });
  purgeTrash(trashed.trashId, 'DELETE AUDIO AND TRANSCRIPT');
  assert.equal(fs.existsSync(path.join(directory, preview.id + '.json')), false);
  assert.ok(fs.existsSync(path.join(directory, keep.id + '.json')));
});
