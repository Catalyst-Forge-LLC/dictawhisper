import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { config } from '../src/config.ts';
import { activity, ActivityStore, setActivityStore } from '../src/lib/activityLib.ts';
import { getJournalIndex, JournalIndex, setJournalIndex } from '../src/lib/journalIndexLib.ts';
import { revalidateThreadChangeEvidence, selectThreadChangeEvidence } from '../src/lib/journalThreadEvidenceLib.ts';
import { changeJournalThread } from '../src/lib/journalThreadLib.ts';
import { referenceForPassage } from '../src/lib/passageEvidenceLib.ts';
import { removeMoment, saveMoment } from '../src/lib/savedMomentLib.ts';
import type { JournalThreadItemInput } from '../src/shared/journalThread.ts';
import type { TranscriptionDocument } from '../src/types/transcription.ts';

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-thread-changes-'));
  const library = path.join(root, 'library');
  const db = path.join(root, 'journal.sqlite');
  fs.mkdirSync(library);
  const previous = { roots: config.watch.roots, drop: config.watch.browserDropFolder, db: config.journal.index, index: getJournalIndex(), activity };
  config.watch.roots = [library];
  config.watch.browserDropFolder = library;
  config.journal.index = db;
  const index = new JournalIndex(db);
  setJournalIndex(index);
  setActivityStore(new ActivityStore());
  t.after(() => {
    config.watch.roots = previous.roots;
    config.watch.browserDropFolder = previous.drop;
    config.journal.index = previous.db;
    setActivityStore(previous.activity);
    setJournalIndex(previous.index);
    index.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function recording(name: string, excerpts: string[]) {
    const file = path.join(library, `${name}.json`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const json: TranscriptionDocument = {
      text: excerpts.join('\n\n'),
      segments: excerpts.map((text, index) => ({ text, start: index * 30, end: index * 30 + 8 })),
    };
    fs.writeFileSync(file, JSON.stringify(json));
    fs.writeFileSync(file.slice(0, -5) + '.wav', 'synthetic fixture audio bytes');
    index.upsertSidecar(file);
    return { file, json };
  }
  function thread(items: JournalThreadItemInput[], revision = 'empty', title = 'Garden plan') {
    let result = changeJournalThread({ action: 'create', revision, title });
    const threadId = result.thread!.id;
    for (const item of items) result = changeJournalThread({ action: 'add', revision: result.revision, threadId, item });
    return { scope: { threadId, revision: result.revision }, items: result.thread!.items };
  }
  return { recording, thread, index };
}

test('thread changes charges evidence only to selected members and preserves the exact bookmark and cue', async t => {
  const { recording, thread } = fixture(t);
  const prior = recording('2026-11-01_Planning', ['Unselected prior cue.', 'Unselected prefix. Choose the wooden planter. Unselected suffix.']);
  const current = recording('2026-11-12_Update', ['We agreed to replace the wooden planter because of drainage.']);
  const third = recording('2026-11-20_Unselected', ['This thread member was excluded by the user.']);
  const outside = recording('2026-11-30_Other', ['This recording belongs to another thread.']);
  const exactText = 'Choose the wooden planter.';
  const from = prior.json.segments![1].text.indexOf(exactText);
  const reference = referenceForPassage(prior.file, prior.json, 'original', 1, { from, to: from + exactText.length });
  assert.ok(reference);
  const moment = saveMoment({ file: prior.file, passage: reference });
  const saved = thread([
    { file: prior.file }, { entryId: moment.entryId, momentId: moment.id }, { file: current.file }, { file: third.file },
  ]);
  const other = thread([{ file: outside.file }], saved.scope.revision, 'Other topic');
  const revision = other.scope.revision;
  const itemIds = saved.items.filter(item => item.momentId || item.file === current.file).map(item => item.id);
  const scope = { threadId: saved.scope.threadId, revision, itemIds };
  const evidence = await selectThreadChangeEvidence(scope);
  assert.equal(evidence.threadTitle, 'Garden plan');
  assert.equal(evidence.itemCount, 2);
  assert.equal(evidence.reviewedItemCount, 2);
  assert.equal(evidence.reviewedRecordingCount, 2);
  assert.equal(evidence.narrowed, false);
  assert.deepEqual(evidence.sources.map(source => [source.day, source.reference.quote, source.reference.start]), [
    ['2026-11-01', exactText, 30],
    ['2026-11-12', 'We agreed to replace the wooden planter because of drainage.', 0],
  ]);
  assert.ok(revalidateThreadChangeEvidence(scope, evidence.sources));
  await assert.rejects(selectThreadChangeEvidence({ ...scope, itemIds: [itemIds[0], other.items[0].id] }), { status: 400 });
  await assert.rejects(selectThreadChangeEvidence({ ...scope, itemIds: [itemIds[0], itemIds[0]] }), { status: 400 });
  const widenedQuote = referenceForPassage(prior.file, { ...prior.json, entryId: moment.entryId }, 'original', 1);
  assert.ok(widenedQuote);
  assert.equal(revalidateThreadChangeEvidence(scope, [
    { ...evidence.sources[0], reference: widenedQuote }, evidence.sources[1],
  ]), false);
  changeJournalThread({ action: 'rename', threadId: scope.threadId, revision, title: 'New garden plan' });
  assert.equal(revalidateThreadChangeEvidence(scope, evidence.sources), false);
  await assert.rejects(selectThreadChangeEvidence(scope), { status: 409 });
});

test('thread changes does not infer chronology from unknown date, recording time-of-day, or bookmark add time', async t => {
  const { recording, thread } = fixture(t);
  const first = recording('2026-11-01_01-00-00_Planning', ['We agreed to the original plan.']);
  const later = recording('2026-11-01_11-00-00_Planning', ['Which plan should we enact?']);
  const undated = recording('2026/11/Hall location undecided', ['We do not know the location.']);
  const saved = thread([{ file: first.file }, { file: later.file }, { file: undated.file }]);
  const evidence = await selectThreadChangeEvidence(saved.scope);
  assert.equal(evidence.itemCount, 3);
  assert.equal(evidence.undatedItemCount, 1);
  assert.equal(evidence.reviewedItemCount, 0);
  assert.deepEqual(evidence.sources, []);
});

test('stale saved moment audio cannot play and removed moments cannot stand for an entire recording', async t => {
  const { recording, thread, index } = fixture(t);
  const prior = recording('2026-11-01_Earlier', ['We chose a wooden planter.']);
  const current = recording('2026-11-10_Later', ['We chose a metal planter.']);
  const reference = referenceForPassage(prior.file, prior.json, 'original', 0);
  assert.ok(reference);
  const moment = saveMoment({ file: prior.file, passage: reference });
  const saved = thread([{ entryId: moment.entryId, momentId: moment.id }, { file: current.file }]);
  const playable = await selectThreadChangeEvidence(saved.scope);
  assert.equal(playable.sources[0].reference.start, 0);
  fs.appendFileSync(prior.file.slice(0, -5) + '.wav', 'new audio fixture content');
  assert.equal(revalidateThreadChangeEvidence(saved.scope, playable.sources), false);
  const textOnly = await selectThreadChangeEvidence(saved.scope);
  assert.equal(textOnly.sources[0].reference.quote, reference.quote);
  assert.equal(textOnly.sources[0].reference.start, null);
  assert.equal(textOnly.sources[0].reference.timing, 'unavailable');
  assert.ok(revalidateThreadChangeEvidence(saved.scope, textOnly.sources));
  const existing = JSON.parse(fs.readFileSync(prior.file, 'utf8')) as TranscriptionDocument;
  fs.writeFileSync(prior.file, JSON.stringify({ ...existing, recordedDate: '2026-11-20', recordedAtSource: 'user' }));
  index.upsertSidecar(prior.file);
  assert.equal(revalidateThreadChangeEvidence(saved.scope, textOnly.sources), false);
  const reordered = await selectThreadChangeEvidence(saved.scope);
  assert.deepEqual(reordered.sources.map(source => source.day), ['2026-11-10', '2026-11-20']);
  assert.ok(revalidateThreadChangeEvidence(saved.scope, reordered.sources));
  removeMoment({ entryId: moment.entryId, id: moment.id });
  assert.equal(revalidateThreadChangeEvidence(saved.scope, reordered.sources), false);
  assert.deepEqual((await selectThreadChangeEvidence(saved.scope)).sources, []);
});

test('dense thread review reserves earlier and later context and samples a late question or decision', async t => {
  const { recording, thread } = fixture(t);
  const excerpts = Array.from({ length: 40 }, (_, index) => `Routine observation ${index}.`);
  excerpts[32] = 'We decided to remove the wooden planter.';
  excerpts[36] = 'We switched to metal.';
  excerpts[38] = 'Who approved the metal planter?';
  const early = recording('2026-11-01_Earlier', excerpts);
  const later = recording('2026-11-29_Later', ['The project lead approved the metal planter.']);
  const saved = thread([{ file: early.file }, { file: later.file }]);
  const evidence = await selectThreadChangeEvidence(saved.scope);
  assert.equal(evidence.narrowed, true);
  assert.equal(evidence.reviewedRecordingCount, 2);
  assert.equal(evidence.sources.length, 12);
  assert.equal(evidence.sources[0].day, '2026-11-01');
  assert.equal(evidence.sources.at(-1)?.day, '2026-11-29');
  assert.ok(evidence.sources.some(source => source.reference.start === 960 && source.reference.quote.includes('decided')));
  assert.ok(evidence.sources.some(source => source.reference.start === 1080 && source.reference.quote.includes('switched')));
  assert.ok(evidence.sources.some(source => source.reference.start === 1140 && source.reference.quote.includes('approved')));
  await assert.rejects(selectThreadChangeEvidence(saved.scope, AbortSignal.abort()), { name: 'AbortError' });
});
