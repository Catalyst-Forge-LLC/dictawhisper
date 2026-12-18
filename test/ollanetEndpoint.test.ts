import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectCleanupProbe, type CleanupProbe } from '../src/lib/ollanetLib.ts';

const ollama = (port: number, models: string[]): CleanupProbe => ({ port, backend: 'ollama', models });
const openai = (port: number, models: string[]): CleanupProbe => ({ port, backend: 'openai', models });

test('keeps Ollama when that port is up and has the model', () => {
  const picked = selectCleanupProbe(
    [ollama(11434, ['qwen4']), openai(8000, ['qwen4'])],
    'qwen4',
    11434,
  );
  assert.equal(picked?.backend, 'ollama');
  assert.equal(picked?.port, 11434);
});

test('uses the OpenAI-compatible port when Ollama is down and omlx has the model', () => {
  const picked = selectCleanupProbe([openai(8000, ['qwen4', 'other'])], 'qwen4', 11434);
  assert.equal(picked?.backend, 'openai');
  assert.equal(picked?.port, 8000);
});

test('uses omlx when Ollama is up but does not have the cleanup model', () => {
  const picked = selectCleanupProbe(
    [ollama(11434, ['llama3']), openai(8000, ['Qwen4'])],
    'qwen4',
    11434,
  );
  assert.equal(picked?.port, 8000);
});

test('returns null when neither server has the model', () => {
  const picked = selectCleanupProbe(
    [ollama(11434, ['llama3']), openai(8000, ['other'])],
    'qwen4',
    11434,
  );
  assert.equal(picked, null);
});
