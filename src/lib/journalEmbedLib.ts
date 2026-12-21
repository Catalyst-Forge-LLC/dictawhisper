import { hostBackend, listTargets, ollamaBaseUrl, ollamaTags, resolveHost, type HostTarget } from 'ollanet';
import { config } from '../config.ts';
import { configuredMachine, resolveOllanetMachine } from './ollanetLib.ts';

const EMBED_NAME = /embed|nomic|mxbai|bge|e5|minilm|arctic/i;
const EMBED_REQUEST_TIMEOUT_MS = 30_000;

export type EmbedClient = {
  model: string;
  baseUrl: string;
  host: string;
  digest?: string;
  embed(text: string, signal?: AbortSignal): Promise<number[]>;
  embedMany(texts: string[], signal?: AbortSignal): Promise<number[][]>;
};

export type EmbedCandidate = {
  host: string;
  baseUrl: string;
  names: string[];
  local: boolean;
  digests?: Map<string, string>;
};

/** Which Ollama hosts may receive note text for embedding. */
export type EmbedHostMode =
  | { kind: 'local' }
  | { kind: 'any' }
  | { kind: 'named'; machine: string; setting: 'machine' | 'host' }
  | { kind: 'off'; reason: string };

export type EmbedSettings = {
  search: 'lex' | 'semantic' | 'hybrid';
  embedHost: string;
  embedModel: string;
  machine: string;
};

export type EmbedResolution = {
  client: EmbedClient | null;
  mode: EmbedHostMode;
  /** Plain reason semantic search is off; empty when a client was found. */
  reason: string;
};

export type EmbedDeps = {
  listTargets: () => Promise<HostTarget[]>;
  ollamaTags: (baseUrl: string, timeoutMs: number) => Promise<{ name: string; digest?: string }[]>;
  resolveMachine: (machine: string) => Promise<HostTarget>;
};

const defaultDeps: EmbedDeps = {
  listTargets: () => listTargets(),
  ollamaTags,
  resolveMachine: resolveOllanetMachine,
};

export function embedSettingsFromConfig(): EmbedSettings {
  return {
    search: config.journal.search,
    embedHost: config.journal.embedHost,
    embedModel: config.journal.embedModel,
    machine: config.ollanet.machine,
  };
}

export function embedHostMode(settings: EmbedSettings): EmbedHostMode {
  if (settings.search === 'lex') {
    return { kind: 'off', reason: 'journal.search is lex; nothing is embedded' };
  }
  const raw = settings.embedHost.trim();
  const key = raw.toLowerCase();
  if (!key || key === 'local') return { kind: 'local' };
  if (key === 'any') return { kind: 'any' };
  if (key === 'machine') {
    const machine = configuredMachine(settings.machine);
    if (!machine) {
      return { kind: 'off', reason: 'journal.embedHost is machine but ollanet.machine is not set' };
    }
    return { kind: 'named', machine, setting: 'machine' };
  }
  return { kind: 'named', machine: raw, setting: 'host' };
}

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|::1|localhost)$/i;

export function isLocalTarget(target: Pick<HostTarget, 'isSelf' | 'source' | 'ip' | 'dnsName'>): boolean {
  return Boolean(
    target.isSelf || target.source === 'localhost' || LOOPBACK.test(target.ip) || LOOPBACK.test(target.dnsName),
  );
}

/** Hosts the mode allows, local first. Named hosts match the way ollanet resolves `ollanet.machine`. */
export function allowedEmbedTargets(targets: HostTarget[], mode: EmbedHostMode): HostTarget[] {
  if (mode.kind === 'off') return [];
  if (mode.kind === 'named') {
    try {
      const host = resolveHost(targets, mode.machine);
      return hostBackend(host) === 'ollama' ? [host] : [];
    } catch {
      return [];
    }
  }
  const ollama = targets.filter((host) => hostBackend(host) === 'ollama');
  if (mode.kind === 'local') return ollama.filter(isLocalTarget);
  return ollama.sort((a, b) => Number(isLocalTarget(b)) - Number(isLocalTarget(a)));
}

export function modelMatchesPreferred(name: string, preferred: string): boolean {
  const want = preferred.trim();
  if (!want) return false;
  return name === want || name.startsWith(`${want}:`) || name.startsWith(`${want}-`);
}

export function pickEmbedName(names: string[], preferred = ''): string | null {
  const want = preferred.trim();
  if (want) {
    return names.find((name) => name === want)
      || names.find((name) => modelMatchesPreferred(name, want))
      || null;
  }
  return names.find((name) => EMBED_NAME.test(name)) || null;
}

/** Pick an embed model among candidates the mode allows. `local` never returns a remote row. */
export function pickEmbedTarget(
  candidates: EmbedCandidate[],
  mode: EmbedHostMode,
  preferred = '',
): (EmbedCandidate & { model: string }) | null {
  if (mode.kind === 'off') return null;
  const allowed = mode.kind === 'local' ? candidates.filter((row) => row.local) : candidates;
  const ranked = [...allowed].sort((a, b) => Number(b.local) - Number(a.local));
  for (const row of ranked) {
    const model = pickEmbedName(row.names, preferred);
    if (model) return { ...row, model };
  }
  return null;
}

function hostLabel(host: HostTarget): string {
  return host.hostname || host.dnsName || host.ip;
}

function noModelReason(mode: EmbedHostMode, preferred: string): string {
  const what = preferred ? `embedding model ${preferred}` : 'embedding model';
  if (mode.kind === 'off') return mode.reason;
  if (mode.kind === 'local') {
    return `no ${what} on this computer; set journal.embedHost to use another host`;
  }
  if (mode.kind === 'named') return `no ${what} on ${mode.machine}, the journal.embedHost host`;
  return `no ${what} on this computer or any ollanet host`;
}

export async function resolveEmbedClient(
  settings: EmbedSettings = embedSettingsFromConfig(),
  deps: EmbedDeps = defaultDeps,
): Promise<EmbedResolution> {
  const mode = embedHostMode(settings);
  if (mode.kind === 'off') return { client: null, mode, reason: mode.reason };

  let hosts: HostTarget[] = [];
  if (mode.kind === 'named') {
    try {
      hosts = [await deps.resolveMachine(mode.machine)];
    } catch (error) {
      const detail = error instanceof Error ? error.message.split('\n')[0] : String(error);
      return { client: null, mode, reason: `journal.embedHost ${mode.machine} is unreachable (${detail})` };
    }
  } else {
    try {
      hosts = allowedEmbedTargets(await deps.listTargets(), mode);
    } catch {
      hosts = [];
    }
  }

  const want = settings.embedModel.trim();
  const candidates: EmbedCandidate[] = [];
  let picked: (EmbedCandidate & { model: string }) | null = null;
  for (const host of hosts) {
    const baseUrl = ollamaBaseUrl(host);
    try {
      const tags = await deps.ollamaTags(baseUrl, 8_000);
      candidates.push({
        host: hostLabel(host),
        baseUrl,
        names: tags.map((tag) => tag.name),
        local: isLocalTarget(host),
        digests: new Map(tags.map((tag) => [tag.name, tag.digest || ''])),
      });
    } catch {
      continue;
    }
    const soFar = pickEmbedTarget(candidates, mode, want);
    if (soFar) {
      picked = soFar;
      break;
    }
  }
  picked = picked || pickEmbedTarget(candidates, mode, want);
  if (!picked) return { client: null, mode, reason: noModelReason(mode, want) };

  const { baseUrl, model, host } = picked;
  return {
    mode,
    reason: '',
    client: {
      model,
      baseUrl,
      host,
      digest: picked.digests?.get(model),
      async embed(text: string, signal?: AbortSignal) {
        return embedWithOllama(baseUrl, model, text, signal);
      },
      async embedMany(texts: string[], signal?: AbortSignal) {
        return embedInputsWithOllama(baseUrl, model, texts, signal);
      },
    },
  };
}

export async function createEmbedClient(settings?: EmbedSettings): Promise<EmbedClient | null> {
  return (await resolveEmbedClient(settings)).client;
}

function validVector(value: unknown): value is number[] {
  if (!Array.isArray(value) || !value.length || value.length > 8192 || !value.every(Number.isFinite)) return false;
  const length = Math.hypot(...value);
  return length > 0 && Number.isFinite(length);
}

export async function embedWithOllama(
  baseUrl: string,
  model: string,
  text: string,
  cancellation?: AbortSignal,
): Promise<number[]> {
  const [vector] = await embedInputsWithOllama(baseUrl, model, text, cancellation);
  return vector;
}

async function embedInputsWithOllama(
  baseUrl: string,
  model: string,
  input: string | string[],
  cancellation?: AbortSignal,
): Promise<number[][]> {
  const items = (Array.isArray(input) ? input : [input]).map(text => text.slice(0, 8000));
  if (!items.length) return [];
  const url = baseUrl.replace(/\/$/, '');
  const timeout = AbortSignal.timeout(EMBED_REQUEST_TIMEOUT_MS);
  const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout;
  const modern = await fetch(`${url}/api/embed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input: typeof input === 'string' ? items[0] : items }),
    redirect: 'error',
    signal,
  });
  if (modern.ok) {
    const json = (await modern.json()) as { embeddings?: number[][]; embedding?: number[] };
    const vectors = json.embeddings || (json.embedding ? [json.embedding] : []);
    if (Array.isArray(vectors) && vectors.length === items.length && vectors.every(validVector)) return vectors;
    throw new Error('Ollama returned an invalid embedding vector');
  }
  await modern.body?.cancel();
  if (![404, 405, 501].includes(modern.status)) throw new Error(`Ollama embedding failed (${modern.status})`);
  const vectors: number[][] = [];
  for (const item of items) vectors.push(await embedLegacy(url, model, item, signal));
  return vectors;
}

async function embedLegacy(url: string, model: string, prompt: string, signal: AbortSignal): Promise<number[]> {
  const legacy = await fetch(`${url}/api/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, prompt }),
    redirect: 'error',
    signal,
  });
  if (!legacy.ok) {
    await legacy.body?.cancel();
    throw new Error(`Ollama embedding failed (${legacy.status})`);
  }
  const json = (await legacy.json()) as { embedding?: number[] };
  if (!validVector(json.embedding)) {
    throw new Error('Ollama returned an invalid embedding vector');
  }
  return json.embedding;
}
