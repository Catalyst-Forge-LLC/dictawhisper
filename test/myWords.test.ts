import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import express from 'express';
import { config } from '../src/config.ts';
import { readMyWords, readMyWordsEntriesForUse, updateMyWords } from '../src/lib/myWordsLib.ts';
import { myWordsRoutes } from '../src/myWordsRoutes.ts';
import { myWordKey } from '../src/shared/myWords.ts';

function fixture(t: TestContext) {
  const originalIndex = config.journal.index;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-my-words-'));
  config.journal.index = path.join(root, 'journal.sqlite');
  t.after(() => {
    config.journal.index = originalIndex;
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, file: path.join(root, '.dictawhisper', 'my-words.json') };
}

test('stores exact spelling and aliases separately from transcripts, with stable edits and removal', t => {
  const { root, file } = fixture(t);
  const sidecar = path.join(root, 'note.json');
  const original = '{"text":"Call Keyra about the budget."}';
  fs.writeFileSync(sidecar, original);
  assert.deepEqual(readMyWords(), { revision: 'empty', entries: [] });
  assert.equal(fs.existsSync(file), false);

  const created = updateMyWords({
    action: 'save', revision: 'empty',
    word: { spelling: '  Keïra Mac-Ray ', aliases: ['Keyra Mac Ray', 'keyra mac Ray'] },
  });
  assert.equal(created.entries.length, 1);
  const first = created.entries[0];
  assert.equal(first.spelling, 'Keïra Mac-Ray');
  assert.deepEqual(first.aliases, ['Keyra Mac Ray']);
  assert.deepEqual(readMyWords(), created);
  assert.deepEqual(readMyWordsEntriesForUse(), created.entries);

  const changed = updateMyWords({ action: 'save', revision: created.revision, word: {
    id: first.id, spelling: 'Keïra Mac-Ray', aliases: ['Kayra MacRay'],
  } });
  assert.equal(changed.entries[0].id, first.id);
  assert.notEqual(changed.revision, created.revision);
  assert.deepEqual(readMyWordsEntriesForUse()[0].aliases, ['Kayra MacRay']);
  assert.deepEqual(updateMyWords({ action: 'save', revision: changed.revision, word: changed.entries[0] }), changed);
  assert.throws(() => updateMyWords({ action: 'remove', revision: created.revision, id: first.id }), { status: 409 });

  const removed = updateMyWords({ action: 'remove', revision: changed.revision, id: first.id });
  assert.deepEqual(removed.entries, []);
  assert.notEqual(removed.revision, 'empty');
  assert.equal(fs.readFileSync(sidecar, 'utf8'), original);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['my-words.json']);
});

test('handles accent and punctuation conflicts without conflating similar names', t => {
  const { root } = fixture(t);
  assert.equal(myWordKey('  HÉlène d’Évreux '), myWordKey('Helene d-Evreux'));
  const add = (rev: string, spelling: string, aliases: string[] = []) => (
    updateMyWords({ action: 'save', revision: rev, word: { spelling, aliases } })
  );
  const created = add('empty', 'Hélène', ['Helene']);
  assert.throws(() => add(created.revision, 'Other', ['HELENE']), { status: 409 });
  assert.throws(() => add(created.revision, 'H\u0000elene'), { status: 400 });
  assert.throws(() => add(created.revision, 'one two three four five six seven'), { status: 400 });
  const distinct = add(created.revision, 'Helena', ['Lena-D']);
  assert.equal(distinct.entries.length, 2);
  assert.throws(() => add(distinct.revision, 'Different', ['Lena D']), { status: 409 });
  assert.deepEqual(readMyWords(), distinct);
  config.journal.index = path.join(root, 'another-journal', 'index.sqlite');
  assert.deepEqual(readMyWords(), { revision: 'empty', entries: [] });
});

test('HTTP protects against concurrent edits and keeps a corrupt glossary intact', async t => {
  const { file } = fixture(t);
  const app = express();
  app.use(express.json());
  for (const route of myWordsRoutes) {
    if (route.method === 'GET') app.get(route.path, route.handler);
    else app.post(route.path, route.handler);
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
  const endpoint = `http://127.0.0.1:${address.port}/settings/my-words`;
  const before = await fetch(endpoint);
  assert.equal(before.headers.get('cache-control'), 'no-store');
  assert.equal((await before.json()).revision, 'empty');
  function send(spelling: string) {
    return fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', revision: 'empty', word: { spelling } }) });
  }
  const replies = await Promise.all([send('Kayra'), send('Keïra')]);
  assert.deepEqual(replies.map(reply => reply.status).sort(), [200, 409]);
  assert.equal((await (await fetch(endpoint)).json()).entries.length, 1);

  const corrupted = '{ unreadable glossary';
  fs.writeFileSync(file, corrupted);
  assert.equal((await fetch(endpoint)).status, 500);
  assert.equal((await send('Recovery attempt')).status, 500);
  assert.deepEqual(readMyWordsEntriesForUse(), []);
  assert.equal(fs.readFileSync(file, 'utf8'), corrupted);
});
