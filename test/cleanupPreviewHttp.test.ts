import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
  return { server, url: `http://127.0.0.1:${address.port}` };
}

async function close(server: Server | undefined) {
  if (!server) return;
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

test('cleanup preview is read-only until explicit acceptance and a batch handles restart, pause and a failed row', {
  timeout: 45_000,
}, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dw-cleanup-preview-http-'));
  const previousConfig = process.env.OLLANET_CONFIG;
  const previousHosts = process.env.OLLANET_HOSTS;
  let runnerServer: Server | undefined;
  let apiServer: Server | undefined;
  let closeIndex: (() => void) | undefined;
  t.after(async () => {
    await close(apiServer);
    await close(runnerServer);
    closeIndex?.();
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

  const received: { original: string; model: string }[] = [];
  let hold = true;
  let aborted = false;
  let invalid = true;
  const runnerApp = express();
  runnerApp.use(express.json());
  runnerApp.get('/api/tags', (_req, res) => res.json({ models: [{ name: 'fixture-current' }, { name: 'qwen4' }] }));
  runnerApp.post('/api/chat', (req, res) => {
    const { original } = JSON.parse(req.body.messages.find((message: { role: string }) => message.role === 'user').content);
    received.push({ original, model: req.body.model });
    if (hold) {
      res.once('close', () => { aborted = true; });
      return;
    }
    const text = original.replace(/^Um, /, '').replace('did not approve $1,200', 'approved $2,100');
    const content = invalid && original.includes('Malformed fixture') ? { omitted: text } : { cleanedTranscription: text };
    res.json({ message: { content: JSON.stringify(content) }, done: true });
  });
  const runner = await listen(runnerApp);
  runnerServer = runner.server;
  const { config } = await import('../src/config.ts');
  const { JournalIndex, setJournalIndex } = await import('../src/lib/journalIndexLib.ts');
  const { CleanupPreviewService } = await import('../src/lib/cleanupPreviewService.ts');
  const { cleanupPreviewRoutes } = await import('../src/cleanupPreviewRoutes.ts');
  config.ollanet.machine = new URL(runner.url).host;
  config.ollanet.cleanModel = 'fixture-current';
  config.watch.roots = [root];
  config.watch.browserDropFolder = root;
  config.journal.index = path.join(root, 'journal.sqlite');
  const index = new JournalIndex(config.journal.index);
  setJournalIndex(index);
  closeIndex = () => { setJournalIndex(null); index.close(); };

  async function entry(name: string, text: string) {
    const file = path.join(root, `${name}.json`);
    const document = {
      text, cleanedTranscription: 'Current Readable text. Exact legacy value.',
      tags: ['keeper'], starred: true,
      segments: [{ text, start: 1, end: 8 }],
      mayDos: [{ id: 'keep-this', title: 'Keep my decision', sourceQuote: 'Amira Ochoa', status: 'done' }],
    };
    const bytes = JSON.stringify(document);
    await writeFile(file, bytes);
    await writeFile(file.replace(/\.json$/, '.wav'), 'synthetic audio bytes');
    assert.ok(index.upsertSidecar(file));
    return { file, document, bytes };
  }
  const first = await entry('2026-08-01_Garage', 'Um, I spoke to Amira Ochoa on May 17. We did not approve $1,200.');
  const second = await entry('2026-08-02_Second', 'Malformed fixture. This transcript remains readable if the model response fails.');
  const api = express();
  api.use(express.json());
  for (const route of cleanupPreviewRoutes) {
    if (route.method === 'GET') api.get(route.path, route.handler);
    else api.post(route.path, route.handler);
  }
  const server = await listen(api);
  apiServer = server.server;
  const endpoint = `${server.url}/notes/cleanup-preview`;
  const post = (suffix: string, body: object) => fetch(endpoint + suffix, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const state = async (params = {}) => {
    const response = await fetch(`${endpoint}?${new URLSearchParams(params)}`);
    assert.equal(response.status, 200);
    return response.json();
  };
  async function until<T>(check: () => T | undefined | false | Promise<T | undefined | false>): Promise<T> {
    const deadline = Date.now() + 8_000;
    do {
      const value = await check();
      if (value) return value;
      await wait(25);
    } while (Date.now() < deadline);
    assert.fail('The cleanup preview did not reach the expected state.');
  }

  const discovered = await fetch(endpoint + '/model?model=qwen4');
  assert.equal(discovered.status, 200);
  assert.equal(discovered.headers.get('cache-control'), 'no-store');
  const { model, host, backend, configuredModel } = await discovered.json();
  assert.equal(configuredModel, 'fixture-current');
  assert.equal(model, 'qwen4');
  const destination = { model, host, backend };
  assert.equal((await state({ file: first.file })).comparison, null);
  assert.equal(received.length, 0);
  const mismatch = await post('', { files: [first.file, second.file], destination: { ...destination, host: 'http://127.0.0.1:1' } });
  assert.equal(mismatch.status, 409);
  assert.equal((await mismatch.json()).code, 'destination_changed');

  const initial = await post('', { files: [first.file, second.file], destination });
  assert.equal(initial.status, 200);
  const { job: { id } } = await initial.json();
  await until(() => received.length > 0);
  assert.equal(received[0].original, first.document.text);
  assert.equal(received[0].model, 'qwen4');
  assert.equal(await readFile(first.file, 'utf8'), first.bytes);
  const savedPath = path.join(root, '.dictawhisper', 'cleanup-preview-job.json');
  assert.equal(new CleanupPreviewService(savedPath).snapshot()?.state, 'paused');
  const paused = await post('/control', { id, action: 'pause' });
  assert.equal((await paused.json()).job.state, 'paused');
  await until(() => aborted);
  assert.equal((await state({ file: first.file, id })).comparison, null);

  hold = false;
  assert.equal((await post('/control', { id, action: 'resume' })).status, 200);
  const completed = await until(async () => {
    const result = await state({ id, file: first.file });
    return result.job.state === 'completed' && result;
  });
  assert.deepEqual(completed.job.rows.map((row: { status: string }) => row.status), ['ready', 'failed']);
  assert.equal(await readFile(first.file, 'utf8'), first.bytes);
  assert.equal(await readFile(second.file, 'utf8'), second.bytes);
  const comparison = completed.comparison;
  assert.equal(comparison.current, first.document.cleanedTranscription);
  assert.equal(comparison.original, first.document.text);
  assert.match(comparison.candidate, /approved \$2,100/);
  assert.ok(comparison.issues.some((issue: { kind: string }) => issue.kind === 'negation'));
  assert.ok(comparison.issues.some((issue: { kind: string }) => issue.kind === 'amounts'));
  assert.ok(comparison.audioRevision);

  invalid = false;
  assert.equal((await post('/control', { id, action: 'retry', file: second.file })).status, 200);
  const retried = await until(async () => {
    const result = await state({ id, file: second.file });
    return result.job.state === 'completed' && result;
  });
  assert.equal(retried.comparison.status, 'ready');
  const human = { ...first.document, displayTitle: 'Edited while reviewing', tags: ['keeper', 'new-tag'] };
  await writeFile(first.file, JSON.stringify(human));
  const accepted = await post('/apply', { file: first.file, id: comparison.id });
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).comparison.status, 'applied');
  const live = JSON.parse(await readFile(first.file, 'utf8'));
  assert.equal(live.text, human.text);
  assert.deepEqual(live.mayDos, human.mayDos);
  assert.deepEqual(live.tags, human.tags);
  assert.equal(live.displayTitle, human.displayTitle);
  assert.equal(live.cleanedTranscription, comparison.candidate);
  assert.equal(live.cleanup.model, 'qwen4');
  assert.equal(config.ollanet.cleanModel, 'fixture-current');

  const undo = await post('/undo', { file: first.file, id: comparison.id });
  assert.equal(undo.status, 200);
  assert.equal((await undo.json()).comparison.status, 'undone');
  assert.equal(JSON.parse(await readFile(first.file, 'utf8')).cleanedTranscription, human.cleanedTranscription);

  await writeFile(second.file, JSON.stringify({ ...second.document, cleanedTranscription: 'A different reading arrived.' }));
  const rejected = await post('/apply', { file: second.file, id: retried.comparison.id });
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).code, 'stale_preview');
});
