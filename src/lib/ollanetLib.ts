import * as ollanet from 'ollanet';
import {
  discoverHosts, hostBackend, loadConfig as loadOllanetConfig, lookupAlias, ollamaBaseUrl,
  ollamaChat, ollamaTags, resolveHost, resolveTarget, runPrompt, shortName, type AppConfig, type HostTarget,
} from 'ollanet';
import { config } from '../config.ts';
import { parseJSON } from './jsonLib.ts';

const DEFAULT_RETRIES = 3;
const BACKOFF_MS = [2_000, 8_000, 20_000];
const PROBE_MS = 2_500;
export type CleanupTarget = {
  host: HostTarget;
  port: number;
  backend: 'ollama' | 'openai';
  baseUrl: string;
  machine: string;
  model: string;
  models: string[];
};

type StrictModelResolver = (
  machine: string, app: AppConfig, models: string[],
) => Promise<{ target: HostTarget; models: string[] }>;

// Allow the published 0.7.8 package and use the strict inventory API when available.
const resolveModelTarget = Reflect.get(ollanet, 'resolveModelTarget') as StrictModelResolver | undefined;

export function modelNameListed(models: string[], model: string): boolean {
  const want = model.trim().toLowerCase();
  if (!want) return true;
  return models.some((name) => {
    const listed = name.toLowerCase();
    return listed === want || listed.startsWith(`${want}:`) || want.startsWith(`${listed}:`);
  });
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

export async function resolveOllanetMachine(machine: string): Promise<HostTarget> {
  const target = await resolveMachineName(machine);
  if (hostBackend(target) !== 'ollama') {
    throw new Error(`Embedding requires an Ollama endpoint for ${machine}.`);
  }
  return target;
}

export function openAIApiKey(host: HostTarget): string | undefined {
  return host.apiKey?.trim()
    || (host.apiKeyEnv && process.env[host.apiKeyEnv]?.trim())
    || process.env.OLLANET_OPENAI_API_KEY?.trim();
}

// Ollanet 0.7.8 owns endpoint selection. Only verify that selected endpoint because
// the older resolver can fall back to the primary host when nothing matches.
async function verifySelectedTarget(host: HostTarget): Promise<string[]> {
  const baseUrl = ollamaBaseUrl(host);
  if (hostBackend(host) === 'ollama') {
    return (await ollamaTags(baseUrl, PROBE_MS)).map(({ name }) => name);
  }
  const key = openAIApiKey(host);
  const response = await fetch(`${baseUrl}/v1/models`, {
    signal: AbortSignal.timeout(PROBE_MS),
    headers: key ? { Authorization: `Bearer ${key}` } : undefined,
  });
  if (!response.ok) throw new Error(`Model list at ${baseUrl} returned HTTP ${response.status}.`);
  const body = await response.json() as { data?: { id?: string }[] };
  if (!Array.isArray(body?.data)) throw new Error(`Invalid model list at ${baseUrl}.`);
  return body.data.flatMap((item) => typeof item?.id === 'string' ? [item.id] : []);
}

async function resolveWithPublishedOllanet(machine: string, app: AppConfig, model: string) {
  const name = lookupAlias(app, machine)?.machine || machine;
  let primary: HostTarget;
  try {
    primary = await resolveTarget(name, app);
  } catch (error) {
    if (!(error instanceof Error) || !/Unknown machine/i.test(error.message)) throw error;
    primary = await resolveMachineName(machine);
    app = {
      ...app,
      hosts: [...app.hosts, { name, ip: primary.ip, port: primary.port, backend: primary.backend }],
    };
  }
  const target = await resolveTarget(name, app, [model]);
  const addresses = new Set([primary.ip, ...(primary.also ?? [])].map((ip) => ip.toLowerCase()));
  if (![target.ip, ...(target.also ?? [])].some((ip) => addresses.has(ip.toLowerCase()))
      || shortName(primary).toLowerCase() !== shortName(target).toLowerCase()) {
    throw new Error(`Model lookup selected a different machine for ${name}. Set the cleanup machine to the intended host:port.`);
  }
  const models = await verifySelectedTarget(target);
  if (!modelNameListed(models, model)) {
    throw Object.assign(new Error(
      `${ollamaBaseUrl(target)} does not advertise ${model}. Available: ${models.join(', ') || 'none'}.`,
    ), { reachable: true });
  }
  return { target, models };
}

export async function resolveCleanupTarget(machine: string, model: string): Promise<CleanupTarget> {
  const app = await loadOllanetConfig();
  const wanted = model.trim();
  if (!wanted) throw new Error('A cleanup model is required.');
  const { target, models } = resolveModelTarget
    ? await resolveModelTarget(machine, app, [wanted])
    : await resolveWithPublishedOllanet(machine, app, wanted);
  const backend = hostBackend(target);
  const advertised = models.find((name) => name === wanted)
    ?? models.find((name) => modelNameListed([name], wanted));
  return {
    host: target,
    machine,
    port: target.port,
    backend,
    baseUrl: ollamaBaseUrl(target),
    model: backend === 'openai' ? advertised ?? wanted : wanted,
    models,
  };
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

async function cleanWithOpenAI(
  target: CleanupTarget,
  prompt: string,
  format: Record<string, unknown>,
): Promise<{ completion: any; thinking: string | null; meta: Record<string, unknown> }> {
  const request = {
    baseUrl: target.baseUrl,
    backend: target.backend,
    apiKey: openAIApiKey(target.host),
    model: target.model,
    messages: [{ role: 'user', content: prompt }],
    stream: true,
    writeStdout: false,
    timeoutMs: Number(process.env.OLLAMA_PROMPT_TIMEOUT_MS) || 900_000,
  };
  const { content, thinking } = await ollamaChat({ ...request, settings: { format } })
    .catch((error: unknown) => {
      if (!(error instanceof Error) || !/^OpenAI-compatible HTTP 400\b/.test(error.message)) throw error;
      console.warn(`[ollanet] ${target.baseUrl} rejected the structured request; retrying without the schema`);
      return ollamaChat({ ...request, settings: {} });
    });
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
      model: target.model,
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
  const endpoint = new URL(target.baseUrl);
  const options = {
    machine: endpoint.host,
    target: target.host,
    model: target.model,
    prompt,
    save: config.ollanet.saveChats,
    writeStdout: false,
    quiet: true,
    // Stream without writing tokens to stdout on Ollanet versions that support it.
    stream: true,
    settings: {
      format,
      think: false,
    },
  };
  const result = await runPrompt(options);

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
      backend: 'ollama',
      endpoint: target.baseUrl,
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
