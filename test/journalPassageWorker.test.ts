import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';

test('passage indexing persists a paused checkpoint and rebuilds after a dimension change', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dw-passage-worker-'));
  const ollanetConfig = path.join(root, 'ollanet.json');
  await writeFile(ollanetConfig, JSON.stringify({
    discovery: { localhost: false, tailscale: false, lan: false, openaiPorts: false },
  }));
  const previousEnv = { OLLANET_CONFIG: process.env.OLLANET_CONFIG, OLLANET_HOSTS: process.env.OLLANET_HOSTS };
  process.env.OLLANET_CONFIG = ollanetConfig;
  process.env.OLLANET_HOSTS = '';

  const requests: string[] = [];
  let dimension = 2;
  let passageBatches = 0;
  let markBlocked!: () => void;
  const blocked = new Promise<void>(resolve => { markBlocked = resolve; });
  const app = express();
  app.use(express.json());
  app.get('/api/tags', (_req, res) => res.json({ models: [{ name: 'fixture-embed' }] }));
  app.post('/api/embed', (req, res) => {
    const inputs = Array.isArray(req.body.input) ? req.body.input.map(String) : [String(req.body.input)];
    requests.push(...inputs);
    if (inputs.every((input: string) => input.startsWith('Recorded'))) {
      passageBatches += 1;
      if (passageBatches === 2) {
        markBlocked();
        return;
      }
    }
    res.json({ embeddings: inputs.map(() => Array.from({ length: dimension }, (_, index) => index === 0 ? 1 : 0)) });
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  let closeIndex: (() => Promise<void>) | undefined;
  t.after(async () => {
    await closeIndex?.();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });

  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const { config } = await import('../src/config.ts');
  const { JournalIndex, setJournalIndex } = await import('../src/lib/journalIndexLib.ts');
  const { ensureEmbeddings, searchJournalPage, setPassageIndexEnabled, startJournalIndex } = await import('../src/lib/journalService.ts');
  const dbFile = path.join(root, 'journal.sqlite');
  let index = new JournalIndex(dbFile);
  setJournalIndex(index);
  closeIndex = async () => {
    await setPassageIndexEnabled(false);
    await ensureEmbeddings();
    setJournalIndex(null);
    index.close();
  };
  config.watch.roots = [root];
  config.watch.browserDropFolder = root;
  config.journal.search = 'hybrid';
  config.journal.embedModel = 'fixture-embed';
  config.journal.embedHost = 'any';

  for (let day = 1; day <= 10; day += 1) {
    const file = path.join(root, '2026-12-' + String(day).padStart(2, '0') + '.json');
    const text = 'Recorded sample ' + day + ' to test persisted indexing of a synthetic passage.';
    await writeFile(file, JSON.stringify({ segments: [{ start: 3, end: 8, text }], text }));
    index.upsertSidecar(file);
  }
  assert.equal((await setPassageIndexEnabled(true)).state, 'disabled');
  assert.deepEqual(requests, []);

  config.journal.embedHost = '127.0.0.1:' + address.port;
  await setPassageIndexEnabled(true);
  await blocked;
  const paused = await setPassageIndexEnabled(false);
  assert.equal(paused.state, 'paused');
  assert.equal(paused.ready, 6);
  await ensureEmbeddings();
  const checkpoint = requests[1];
  assert.ok(checkpoint.startsWith('Recorded'));

  index.close();
  index = new JournalIndex(dbFile);
  setJournalIndex(index);
  await startJournalIndex([root]);
  assert.equal(await ensureEmbeddings(), 0, 'startup leaves a paused worker stopped');
  assert.equal(requests.length, 11);
  await setPassageIndexEnabled(true);
  assert.equal(await ensureEmbeddings(), 4);
  assert.equal(requests.filter(input => input === checkpoint).length, 1, 'completed passage is reused');

  dimension = 3;
  const fallback = await searchJournalPage({ query: 'sample' });
  assert.equal(fallback.mode, 'lex');
  assert.equal(fallback.items.length, 10);
  assert.equal(fallback.passageCoverage.state, 'offline');
  assert.equal(requests.at(-1), 'sample', 'a query never starts a backfill');
  await setPassageIndexEnabled(true);
  assert.equal(await ensureEmbeddings(), 10, 'a different dimension starts a fresh compatible generation');
  const rebuilt = await searchJournalPage({ query: 'sample' });
  assert.equal(rebuilt.mode, 'hybrid');
  assert.equal(rebuilt.passageCoverage?.ready, 10);
  assert.equal(index.passageSpace()?.dimension, 3);
});
