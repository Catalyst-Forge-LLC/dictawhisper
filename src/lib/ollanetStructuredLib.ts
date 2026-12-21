import { openAIApiKey, type CleanupTarget } from './ollanetLib.ts';

export class StructuredChatError extends Error {
  readonly code: 'invalid_response' | 'unavailable';
  constructor(code: StructuredChatError['code']) {
    super(code === 'invalid_response' ? 'Invalid structured chat response.' : 'Model rejected the chat request.');
    this.code = code;
  }
}

export function boundedSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function withAbort<T>(task: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
}

type Options = {
  schemaName: string;
  format: object;
  messages: Array<{ role: 'system' | 'user'; content: string }>;
  outputTokens: number;
  responseBytes: number;
};

async function readReply(response: Response, maxBytes: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new StructuredChatError('invalid_response');
  const decoder = new TextDecoder();
  let content = '';
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new StructuredChatError('invalid_response');
      }
      content += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(content + decoder.decode());
  } catch {
    throw new StructuredChatError('invalid_response');
  }
}

/** Send a cancellable request to one resolved local-model endpoint. */
export async function requestStructuredChat(target: CleanupTarget, options: Options, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  const { messages, schemaName, format, outputTokens, responseBytes } = options;
  const usesOpenAI = target.backend === 'openai';
  const apiKey = usesOpenAI ? openAIApiKey(target.host) : undefined;
  const endpoint = target.baseUrl + (usesOpenAI ? '/v1/chat/completions' : '/api/chat');
  const send = (structured: boolean) => fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { 'Content-Type': 'application/json', ...(apiKey && { Authorization: 'Bearer ' + apiKey }) },
    body: JSON.stringify({
      model: target.model,
      messages,
      stream: false,
      ...(usesOpenAI ? {
        temperature: 0.1,
        max_tokens: outputTokens,
        ...(structured && { response_format: { type: 'json_schema', json_schema: { name: schemaName, schema: format } } }),
      } : {
        think: false,
        options: { temperature: 0.1, num_predict: outputTokens },
        format,
      }),
    }),
  });

  let response = await send(true);
  if (usesOpenAI && response.status === 400) {
    // Some compatible runners accept the prompt but reject response_format.
    await response.body?.cancel();
    response = await send(false);
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw new StructuredChatError('unavailable');
  }
  const reply = await readReply(response, responseBytes) as {
    error?: unknown;
    message?: { content?: unknown; tool_calls?: unknown };
    choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown }; finish_reason?: string }>;
    done_reason?: string;
  } | null;
  signal.throwIfAborted();
  const choice = usesOpenAI ? reply?.choices?.[0] : undefined;
  const message = usesOpenAI ? choice?.message : reply?.message;
  const toolsRequested = message?.tool_calls != null
    && (!Array.isArray(message.tool_calls) || message.tool_calls.length > 0);
  if (reply?.error != null || typeof message?.content !== 'string' || toolsRequested
    || choice?.finish_reason === 'length' || reply?.done_reason === 'length') {
    throw new StructuredChatError('invalid_response');
  }
  return message.content;
}
