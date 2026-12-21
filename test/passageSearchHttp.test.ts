import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import express from 'express';

async function listen(app: express.Express) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { url: `http://127.0.0.1:${address.port}`, server };
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

test('HTTP passage search handles a late paraphrase, model changes and an offline runner', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dw-passage-http-'));
  const embeddingRequests: { model: string; input: string }[] = [];
  let runnerAvailable = true;
  const mockApp = express();
  mockApp.use(express.json());
  mockApp.get('/api/tags', (_req, res) => res.json({
    models: [{ name: 'fixture-embed' }, { name: 'fixture-embed-v2' }],
  }));
  mockApp.post('/api/embed', (req, res) => {
    if (!runnerAvailable) {
      res.status(503).json({ error: 'Embedding fixture offline' });
      return;
    }
    const inputs = (Array.isArray(req.body.input) ? req.body.input : [req.body.input]).map(String);
    for (const input of inputs) embeddingRequests.push({ model: req.body.model, input });
    res.json({ embeddings: inputs.map(input => /prevent flooding|gravel trench/i.test(input) ? [1, 0, 0] : [0, 1, 0]) });
  });
  const runner = await listen(mockApp);
  let releaseJournal: (() => Promise<void>) | undefined;
  let serviceServer: Server | undefined;
  const previousConfig = process.env.OLLANET_CONFIG;
  const previousHosts = process.env.OLLANET_HOSTS;
  t.after(async () => {
    if (serviceServer) await close(serviceServer);
    await releaseJournal?.();
    await close(runner.server);
    if (previousConfig === undefined) delete process.env.OLLANET_CONFIG;
    else process.env.OLLANET_CONFIG = previousConfig;
    if (previousHosts === undefined) delete process.env.OLLANET_HOSTS;
    else process.env.OLLANET_HOSTS = previousHosts;
    await rm(root, { recursive: true, force: true });
  });
  const isolatedConfig = path.join(root, 'ollanet.json');
  await writeFile(isolatedConfig, JSON.stringify({
    discovery: { localhost: false, tailscale: false, lan: false, openaiPorts: false },
  }));
  process.env.OLLANET_CONFIG = isolatedConfig;
  process.env.OLLANET_HOSTS = '';

  const { config } = await import('../src/config.ts');
  const { JournalIndex, setJournalIndex } = await import('../src/lib/journalIndexLib.ts');
  const { setPassageIndexEnabled } = await import('../src/lib/journalService.ts');
  const { apiRoutes } = await import('../src/apiRoutes.ts');
  const index = new JournalIndex(path.join(root, 'journal.sqlite'));
  config.watch.roots = [root];
  config.watch.browserDropFolder = root;
  config.journal.search = 'hybrid';
  config.journal.embedHost = new URL(runner.url).host;
  config.journal.embedModel = 'fixture-embed';
  setJournalIndex(index);
  releaseJournal = async () => {
    await setPassageIndexEnabled(false);
    setJournalIndex(null);
    index.close();
  };

  const file = path.join(root, '2026-12-15 Garden.json');
  const filler = Array.from({ length: 55 }, (_, index) => ({
    text: `Fixture entry ${index}. The midwinter market offered green carrots, music from a brass band, winter oranges and an explanation of discarded paper maps. Later there was coffee and an old folding table.`,
    start: index * 35,
    end: index * 35 + 33,
  }));
  const quote = 'Rainwater collects behind the retaining wall. Install a gravel trench to carry it downhill.';
  const segments = [...filler, { text: quote, start: 2110, end: 2115 }];
  await writeFile(file, JSON.stringify({
    entryId: 'garden-test', text: segments.map(segment => segment.text).join('\n\n'), segments,
  }));
  await writeFile(file.replace(/\.json$/, '.wav'), 'synthetic audio bytes');
  index.upsertSidecar(file);
  assert.ok(filler.map(segment => segment.text).join('').length > 8000);

  const app = express();
  app.use(express.json());
  for (const route of apiRoutes.filter(route => ['/notes/stats', '/notes/search', '/tools/index/passages'].includes(route.path))) {
    if (route.method === 'GET') app.get(route.path, route.handler);
    if (route.method === 'POST') app.post(route.path, route.handler);
  }
  const service = await listen(app);
  serviceServer = service.server;
  const search = async (q: string, mode = 'hybrid') => {
    const response = await fetch(`${service.url}/notes/search?${new URLSearchParams({ q, page: '1', mode })}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  const control = async (action: string) => fetch(`${service.url}/tools/index/passages`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }),
  });
  async function waitForCoverage() {
    const deadline = Date.now() + 12_000;
    for (;;) {
      const response = await fetch(`${service.url}/notes/stats`);
      assert.equal(response.status, 200);
      const stats = await response.json();
      const coverage = stats.search?.passageCoverage;
      if (coverage?.state === 'ready') return coverage;
      if (Date.now() > deadline) assert.fail(`Passage index did not complete: ${JSON.stringify(coverage)}`);
      await wait(40);
    }
  }

  const before = await search('prevent flooding');
  assert.equal(before.countKind, 'exact');
  assert.equal(before.items.length, 0);
  assert.equal(embeddingRequests.length, 0, 'planning and pre-build search do not send text');
  assert.equal((await control('unknown')).status, 400);
  assert.equal((await control('start')).status, 200);
  assert.ok((await waitForCoverage()).ready > 0);
  const words = await search('prevent flooding', 'lex');
  assert.equal(words.items.length, 0);
  assert.ok(words.passageCoverage.ready > 0, 'word mode retains coverage and the option to return to meaning search');
  const meaning = await search('prevent flooding');
  assert.equal(meaning.countKind, 'ranked');
  const evidence = meaning.items[0]?.evidence;
  assert.equal(evidence?.kind, 'passage');
  assert.equal(evidence?.match, 'meaning');
  assert.equal(evidence?.reference.quote, quote);
  assert.equal(evidence?.reference.start, 2110);
  assert.ok(evidence?.reference.audioRevision);

  const paused = await (await control('pause')).json();
  assert.equal(paused.passageCoverage.enabled, false);
  assert.equal((await search('prevent flooding')).items[0]?.evidence?.reference.quote, quote);

  config.journal.embedModel = 'fixture-embed-v2';
  const oldRequestCount = embeddingRequests.length;
  const swapped = await search('prevent flooding');
  assert.equal(swapped.countKind, 'exact');
  assert.equal(swapped.items.length, 0);
  assert.equal(embeddingRequests.length, oldRequestCount, 'unapproved model change must not send a query or passages');
  assert.equal((await control('start')).status, 200);
  await waitForCoverage();
  assert.equal((await search('prevent flooding')).items[0]?.evidence?.reference.quote, quote);
  assert.ok(embeddingRequests.slice(oldRequestCount).every(request => request.model === 'fixture-embed-v2'));

  runnerAvailable = false;
  const offline = await search('gravel trench');
  assert.equal(offline.mode, 'lex');
  assert.equal(offline.passageCoverage.state, 'offline');
  assert.match(offline.items[0]?.evidence?.reference.quote || '', /Install a gravel trench to carry it downhill\./);
  assert.equal(offline.items[0]?.evidence?.reference.start, 2110);
  assert.equal(offline.items[0]?.evidence?.match, undefined, 'the exact match remains available during an outage');
});
