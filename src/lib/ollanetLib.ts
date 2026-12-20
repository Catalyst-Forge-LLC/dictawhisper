import { discoverHosts, loadConfig as loadOllanetConfig, lookupAlias, resolveHost, resolveTarget, runPrompt, type HostTarget } from 'ollanet';
import { config } from '../config.ts';
import { parseJSON } from './jsonLib.ts';

const DEFAULT_RETRIES = 3;
const BACKOFF_MS = [2_000, 8_000, 20_000];
const PROBE_MS = 2_500;
/** oMLX and other OpenAI-compatible servers. Ollama's port is separate. */
const OPENAI_PORTS = [8000, 8080, 1234];

export type CleanupBackend = 'ollama' | 'openai';

export type CleanupProbe = {
  port: number;
  backend: CleanupBackend;
  models: string[];
};

export type CleanupTarget = CleanupProbe & {
  baseUrl: string;
  machine: string;
  ip: string;
};

export function modelNameListed(models: string[], model: string): boolean {
  const want = model.trim().toLowerCase();
  if (!want) return true;
  return models.some((name) => {
    const listed = name.toLowerCase();
    return listed === want || listed.startsWith(`${want}:`) || want.startsWith(`${listed}:`);
  });
}

/** Ollama wins when it is up and has the model. Otherwise the OpenAI-compatible server that has it. */
export function selectCleanupProbe(hits: CleanupProbe[], model: string, ollamaPort: number): CleanupProbe | null {
  const ollama = hits.find((hit) => hit.backend === 'ollama' && hit.port === ollamaPort);
  if (ollama && modelNameListed(ollama.models, model)) return ollama;
  return hits.find((hit) => hit.backend === 'openai' && modelNameListed(hit.models, model)) ?? null;
}

/** `ollanet.machine` as set, or '' when empty or still the example placeholder. */
export function configuredMachine(machine: string): string {
  const name = machine.trim();
  return name && !name.startsWith('YOUR-') ? name : '';
}

async function resolveMachineName(machine: string): Promise<HostTarget> {
  const app = await loadOllanetConfig();
  const name = lookupAlias(app, machine)?.machine || machine;
  try {
    return await resolveTarget(name, app);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/Unknown machine/i.test(message)) throw error;
    // ollanet hides Tailscale peers marked offline. The Mac often still has an IP.
    const { hosts } = await discoverHosts({
      hosts: app.hosts,
      discovery: app.discovery,
      includeOffline: true,
    });
    const host = resolveHost(hosts, name);
    console.log(`[ollanet] ${name} is marked offline; using ${host.ip}`);
    return host;
  }
}

/**
 * Resolve a machine name the way cleanup's runPrompt does: ollanet alias first,
 * then resolveTarget. ollanet 0.7.6 always returns Ollama's port. Pass the model
 * to get the port that actually serves it, including omlx when Ollama does not.
 */
export async function resolveOllanetMachine(machine: string, model?: string): Promise<HostTarget> {
  const host = await resolveMachineName(machine);
  const want = model?.trim();
  if (!want) return host;
  const target = await cleanupTargetForHost(host, machine, want);
  return { ...host, port: target.port };
}

function httpBase(ip: string, port: number): string {
  const host = ip.includes(':') ? `[${ip}]` : ip;
  return `http://${host}:${port}`;
}

async function readJson(url: string, timeoutMs: number): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function ollamaModelNames(body: unknown): string[] | null {
  if (!body || typeof body !== 'object') return null;
  const models = (body as { models?: unknown }).models;
  if (!Array.isArray(models)) return null;
  const names = models
    .map((item) => (item && typeof item === 'object' ? (item as { name?: unknown }).name : ''))
    .filter((name): name is string => typeof name === 'string' && name.trim().length > 0);
  return names;
}

function openAIModelNames(body: unknown): string[] | null {
  if (!body || typeof body !== 'object') return null;
  const data = (body as { data?: unknown }).data;
  if (!Array.isArray(data)) return null;
  const names = data
    .map((item) => (item && typeof item === 'object' ? (item as { id?: unknown }).id : ''))
    .filter((name): name is string => typeof name === 'string' && name.trim().length > 0);
  return names.length ? names : null;
}

async function probeCleanupPorts(host: HostTarget): Promise<CleanupProbe[]> {
  const hits: CleanupProbe[] = [];
  const ollamaBody = await readJson(`${httpBase(host.ip, host.port)}/api/tags`, PROBE_MS);
  const ollamaNames = ollamaModelNames(ollamaBody);
  if (ollamaNames) hits.push({ port: host.port, backend: 'ollama', models: ollamaNames });

  for (const port of OPENAI_PORTS) {
    if (port === host.port && ollamaNames) continue;
    const body = await readJson(`${httpBase(host.ip, port)}/v1/models`, PROBE_MS);
    const names = openAIModelNames(body);
    if (names) hits.push({ port, backend: 'openai', models: names });
  }
  return hits;
}

async function cleanupTargetForHost(host: HostTarget, machine: string, model: string): Promise<CleanupTarget> {
  const hits = await probeCleanupPorts(host);
  const picked = selectCleanupProbe(hits, model, host.port);
  if (!picked) {
    const tried = [host.port, ...OPENAI_PORTS.filter((port) => port !== host.port)].map((port) => `:${port}`).join(', ');
    throw new Error(
      `${machine} (${host.ip}) has no server for ${model || 'cleanup'} (tried ${tried})`,
    );
  }
  if (picked.backend === 'openai') {
    console.log(
      `[ollanet] ${machine} Ollama :${host.port} is not serving ${model}; using ${host.ip}:${picked.port}`,
    );
  }
  return {
    ...picked,
    baseUrl: httpBase(host.ip, picked.port),
    machine,
    ip: host.ip,
  };
}

/**
 * The installed ollanet resolves a machine to Ollama's port. When that port is
 * down and omlx (or another OpenAI-compatible server) is serving the model on
 * the same machine, use that instead.
 */
export async function resolveCleanupTarget(machine: string, model: string): Promise<CleanupTarget> {
  const host = await resolveMachineName(machine);
  return cleanupTargetForHost(host, machine, model);
}

export async function cleanWithOllanet(
  prompt: string,
  format: Record<string, unknown>
): Promise<{ completion: any; thinking: string | null; meta: Record<string, unknown> }> {
  if (!process.env.OLLAMA_PROMPT_TIMEOUT_MS) {
    process.env.OLLAMA_PROMPT_TIMEOUT_MS = '900000';
  }

  let lastError: unknown;
  for (let attempt = 1; attempt <= DEFAULT_RETRIES; attempt += 1) {
    try {
      return await runCleanOnce(prompt, format);
    } catch (error) {
      lastError = error;
      if (!isTransientCleanError(error) || attempt === DEFAULT_RETRIES) break;
      const waitMs = BACKOFF_MS[attempt - 1] ?? 20_000;
      console.warn(
        `[ollanet] ${describeCleanError(error)}; retry ${attempt}/${DEFAULT_RETRIES} in ${waitMs / 1000}s`
      );
      await sleep(waitMs);
    }
  }
  throw lastError;
}

async function openAICompletion(
  target: CleanupTarget,
  prompt: string,
  format: Record<string, unknown> | undefined,
): Promise<{ content: string; thinking: string }> {
  const timeoutMs = Number(process.env.OLLAMA_PROMPT_TIMEOUT_MS) || 900_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const body: Record<string, unknown> = {
    model: config.ollanet.cleanModel,
    messages: [{ role: 'user', content: prompt }],
    stream: true,
  };
  if (format) {
    body.response_format = {
      type: 'json_schema',
      json_schema: { name: 'response', schema: format },
    };
  }
  try {
    const response = await fetch(`${target.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).trim().slice(0, 300);
      const error = new Error(
        `OpenAI-compatible HTTP ${response.status}${detail ? `: ${detail}` : ''}`.trim(),
      );
      if (response.status === 400 && format) {
        console.warn(`[ollanet] ${target.baseUrl} rejected json_schema; retrying without it`);
        return openAICompletion(target, prompt, undefined);
      }
      throw error;
    }
    return readOpenAIStream(response);
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(`cleanup timed out after ${timeoutMs}ms (${target.baseUrl})`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function readOpenAIStream(response: Response): Promise<{ content: string; thinking: string }> {
  if (!response.body) throw new Error('no response body from OpenAI-compatible server');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let thinking = '';
  const take = (payload: string) => {
    if (!payload || payload === '[DONE]') return;
    const parsed = JSON.parse(payload) as {
      error?: { message?: string } | string;
      choices?: Array<{ delta?: { content?: string; reasoning_content?: string; reasoning?: string } }>;
    };
    if (parsed.error) {
      const message = typeof parsed.error === 'string' ? parsed.error : parsed.error.message;
      throw new Error(message || 'OpenAI-compatible request failed');
    }
    const delta = parsed.choices?.[0]?.delta;
    content += delta?.content || '';
    thinking += delta?.reasoning_content || delta?.reasoning || '';
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      take(trimmed.slice(5).trim());
    }
  }
  if (buffer.trim().startsWith('data:')) take(buffer.trim().slice(5).trim());
  return { content, thinking };
}

async function cleanWithOpenAI(
  target: CleanupTarget,
  prompt: string,
  format: Record<string, unknown>,
): Promise<{ completion: any; thinking: string | null; meta: Record<string, unknown> }> {
  const { content, thinking } = await openAICompletion(target, prompt, format);
  let completion: any = content;
  try {
    completion = await parseJSON(content);
  } catch {
    // leave as string; caller checks cleanedTranscription
  }
  return {
    completion,
    thinking: thinking || null,
    meta: {
      machine: target.machine,
      model: config.ollanet.cleanModel,
      backend: 'openai',
      endpoint: target.baseUrl,
    },
  };
}

async function runCleanOnce(
  prompt: string,
  format: Record<string, unknown>
): Promise<{ completion: any; thinking: string | null; meta: Record<string, unknown> }> {
  const target = await resolveCleanupTarget(config.ollanet.machine, config.ollanet.cleanModel);
  if (target.backend === 'openai') {
    return cleanWithOpenAI(target, prompt, format);
  }
  const result = await runPrompt({
    machine: config.ollanet.machine,
    model: config.ollanet.cleanModel,
    prompt,
    save: config.ollanet.saveChats,
    writeStdout: false,
    quiet: true,
    // Stream so HTTP headers arrive immediately. Non-stream waits until the
    // full 27b reply is done, which trips undici's headers timeout.
    stream: true,
    settings: {
      format,
      think: false,
    },
  });

  let completion: any = result.content;
  try {
    completion = await parseJSON(completion);
  } catch {
    // leave as string; caller checks cleanedTranscription
  }

  return {
    completion,
    thinking: result.thinking,
    meta: {
      machine: result.machine,
      model: result.model,
      ...slimOllamaMeta(result.ollama),
    },
  };
}

export function isTransientCleanError(error: unknown): boolean {
  const code = errorCauseCode(error);
  if (
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNREFUSED' ||
    code === 'UND_ERR_CONNECT_TIMEOUT'
  ) {
    return true;
  }
  const msg = error instanceof Error ? `${error.message} ${String((error as Error & { cause?: unknown }).cause ?? '')}` : String(error);
  return /headers timeout|fetch failed|timed out|socket hang up|ECONNRESET/i.test(msg);
}

export function describeCleanError(error: unknown): string {
  const code = errorCauseCode(error);
  if (code === 'UND_ERR_HEADERS_TIMEOUT') {
    return 'remote host did not send headers in time (model still loading or a long non-stream reply)';
  }
  if (error instanceof Error) return error.message;
  return String(error);
}

function errorCauseCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const withCause = error as { code?: string; cause?: { code?: string } };
  return withCause.cause?.code || withCause.code;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Keep timing/token stats; drop the response body (already stored as cleanedTranscription). */
export const OLLAMA_BODY_KEYS = new Set(['message', 'messages', 'response', 'content', 'thinking']);

export function slimOllamaMeta(ollama: unknown): Record<string, unknown> {
  if (!ollama || typeof ollama !== 'object' || Array.isArray(ollama)) return {};
  const slim: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(ollama as Record<string, unknown>)) {
    if (OLLAMA_BODY_KEYS.has(key)) continue;
    slim[key] = value;
  }
  return slim;
}
