import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

async function listen(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return { port: address.port, close: () => {
    server.closeAllConnections();
    return new Promise<void>((resolve) => server.close(() => resolve()));
  } };
}

test('cleanup and health resolve the same Ollama or OpenAI-compatible endpoint', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dw-ollanet-test-'));
  const requests: Array<{ path: string; auth?: string; body: Record<string, unknown> }> = [];
  t.after(() => rm(root, { recursive: true, force: true }));
  const handler = (openai: boolean) => (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('Content-Type', 'application/json');
    if (openai && req.headers.authorization !== 'Bearer fixture-token') {
      res.statusCode = 401;
      res.end('{}');
    } else if (req.url === (openai ? '/v1/models' : '/api/tags')) {
      res.end(JSON.stringify(openai ? { data: [{ id: 'qwen4' }] } : { models: [{ name: 'llama3' }] }));
    } else if (req.url === (openai ? '/v1/chat/completions' : '/api/chat')) {
      let data = '';
      req.on('data', (chunk) => { data += chunk; });
      req.on('end', () => {
        const body = JSON.parse(data);
        requests.push({ path: req.url!, auth: req.headers.authorization, body });
        if (openai && body.response_format) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: { message: 'fixture rejects schema' } }));
          return;
        }
        const message = { content: '{"cleanedTranscription":"fixture"}' };
        if (openai) {
          res.setHeader('Content-Type', 'text/event-stream');
          res.end('data: ' + JSON.stringify({ choices: [{ delta: message }] }) + '\n\ndata: [DONE]\n\n');
        } else {
          res.end(JSON.stringify({ message, done: true }) + '\n');
        }
      });
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  };
  const ollama = await listen(handler(false));
  t.after(ollama.close);
  const openai = await listen(handler(true));
  t.after(openai.close);
  const configFile = path.join(root, 'ollanet.json');
  await writeFile(configFile, JSON.stringify({
    discovery: { localhost: false, tailscale: false, lan: false, openaiPorts: false },
    hosts: [
      { name: 'fixture', ip: '127.0.0.1', port: ollama.port },
      { name: 'fixture', ip: '127.0.0.1', port: openai.port, backend: 'openai', apiKey: 'fixture-token' },
    ],
  }));
  const previous = process.env.OLLANET_CONFIG;
  process.env.OLLANET_CONFIG = configFile;
  t.after(() => {
    if (previous === undefined) delete process.env.OLLANET_CONFIG;
    else process.env.OLLANET_CONFIG = previous;
  });
  const { config } = await import('../src/config.ts');
  const { cleanWithOllanet, resolveCleanupTarget } = await import('../src/lib/ollanetLib.ts');
  const { probeOllanet } = await import('../src/lib/healthLib.ts');
  config.ollanet.machine = 'fixture';
  config.ollanet.saveChats = false;

  const format = { type: 'object', properties: { cleanedTranscription: { type: 'string' } } };

  config.ollanet.cleanModel = 'qwen4';
  assert.equal((await resolveCleanupTarget('fixture', 'qwen4')).port, openai.port);
  assert.equal((await probeOllanet('fixture', 'qwen4')).message, `ollanet fixture / qwen4 on :${openai.port} (openai)`);
  const result = await cleanWithOllanet('synthetic audio text', format);
  assert.deepEqual(result.completion, { cleanedTranscription: 'fixture' });
  assert.equal(result.meta.endpoint, `http://127.0.0.1:${openai.port}`);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].body.response_format, { type: 'json_schema', json_schema: { name: 'response', schema: format } });
  assert.equal(requests[1].body.response_format, undefined);
  assert.ok(requests.every((row) => row.path === '/v1/chat/completions' && row.auth === 'Bearer fixture-token' && row.body.stream === true));

  config.ollanet.cleanModel = 'llama3';
  assert.equal((await probeOllanet('fixture', 'llama3')).message, `ollanet fixture / llama3 on :${ollama.port} (ollama)`);
  const original = await cleanWithOllanet('synthetic audio text', format);
  assert.equal(original.meta.endpoint, `http://127.0.0.1:${ollama.port}`);
  assert.deepEqual(requests.at(-1)?.body.format, format);
  assert.equal(requests.at(-1)?.path, '/api/chat');

  const missing = await probeOllanet('fixture', 'missing');
  assert.equal(missing.level, 'warn');
  assert.equal(missing.reachable, true);
  assert.match(missing.message, /missing/);
  assert.equal(requests.length, 3);
});
