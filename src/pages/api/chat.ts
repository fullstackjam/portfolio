import type { APIRoute } from 'astro';
import type { KVNamespace } from '@cloudflare/workers-types';
import { buildSystemPrompt } from '../../lib/chat-prompt';
import {
  DAILY_RATE_LIMIT,
  RATE_LIMIT_TTL_SECONDS,
  UPSTREAM_TIMEOUT_MS,
  isAllowedOrigin,
  rateLimitKey,
  validateMessage,
} from '../../lib/chat-guard';
import { TOOLS, executeTool } from '../../lib/github-tools';

const DEEPSEEK = 'https://api.deepseek.com/chat/completions';
const MODEL = 'deepseek-flash';

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
}

function jsonError(error: string, status: number): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function sseFromText(text: string): Response {
  const escaped = JSON.stringify(text);
  const body = `data: {"choices":[{"delta":{"content":${escaped}}}]}\n\ndata: [DONE]\n\n`;
  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    },
  });
}

async function callDeepSeek(apiKey: string, messages: ChatMessage[], opts: { tools?: unknown; stream: boolean }) {
  return fetch(DEEPSEEK, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    body: JSON.stringify({
      model: MODEL,
      messages,
      max_tokens: 500,
      stream: opts.stream,
      thinking: { type: 'disabled' },
      ...(opts.stream ? { stream_options: { include_usage: true } } : {}),
      ...(opts.tools ? { tools: opts.tools, tool_choice: 'auto' } : {}),
    }),
  });
}

function isTimeoutError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

async function logStreamUsage(stream: ReadableStream<Uint8Array>): Promise<void> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
    }
  } catch { /* ignore */ }
  buf += decoder.decode();
  for (const line of buf.split('\n')) {
    const data = line.trim();
    if (!data.startsWith('data:')) continue;
    const payload = data.slice(5).trim();
    if (payload === '[DONE]') continue;
    try {
      const json = JSON.parse(payload) as { usage?: Record<string, number> | null };
      if (json.usage) {
        console.log(JSON.stringify({ msg: 'deepseek_usage', phase: 'phase2', model: MODEL, ...json.usage }));
      }
    } catch { /* ignore */ }
  }
}

export const POST: APIRoute = async ({ request, locals }) => {
  if (!isAllowedOrigin(request)) {
    return jsonError('Forbidden', 403);
  }

  const body = await request.json().catch(() => null) as { message?: unknown } | null;
  const validated = validateMessage(body?.message);
  if (!validated.ok) {
    return jsonError(validated.error, validated.status);
  }

  const env = (locals as { runtime?: { env?: Record<string, unknown> } }).runtime?.env;
  const apiKey = env?.DEEPSEEK_API_KEY as string | undefined;
  if (!apiKey) {
    return jsonError('Service unavailable', 500);
  }

  const kv = env?.GITHUB_CACHE as KVNamespace | undefined;
  if (kv) {
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    const key = rateLimitKey(ip);
    const count = parseInt((await kv.get(key)) ?? '0', 10);
    if (count >= DAILY_RATE_LIMIT) {
      return jsonError('Rate limit exceeded', 429);
    }
    await kv.put(key, String(count + 1), { expirationTtl: RATE_LIMIT_TTL_SECONDS });
  }

  const ghToken = env?.GITHUB_TOKEN as string | undefined;
  const messages: ChatMessage[] = [
    { role: 'system', content: buildSystemPrompt() },
    { role: 'user', content: validated.message },
  ];

  let phase1: Response;
  try {
    phase1 = await callDeepSeek(apiKey, messages, { tools: TOOLS, stream: false });
  } catch (err) {
    console.error(JSON.stringify({ msg: 'deepseek_fetch_error', phase: 'phase1', error: err instanceof Error ? err.message : String(err) }));
    return isTimeoutError(err) ? jsonError('Upstream timeout', 504) : jsonError('Upstream service error', 502);
  }
  if (!phase1.ok) {
    console.error(JSON.stringify({ msg: 'deepseek_error', phase: 'phase1', status: phase1.status }));
    return jsonError('Upstream service error', 502);
  }

  const phase1Json = await phase1.json() as {
    choices?: Array<{ message: ChatMessage; finish_reason: string }>;
    usage?: Record<string, number>;
  };
  if (phase1Json.usage) {
    console.log(JSON.stringify({ msg: 'deepseek_usage', phase: 'phase1', model: MODEL, ...phase1Json.usage }));
  }
  const choice = phase1Json.choices?.[0];
  if (!choice) {
    return sseFromText('');
  }
  const toolCalls = choice.message.tool_calls ?? [];

  if (toolCalls.length === 0) {
    return sseFromText(choice.message.content ?? '');
  }

  messages.push(choice.message);
  if (kv) {
    const results = await Promise.all(
      toolCalls.map(async call => {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(call.function.arguments || '{}'); } catch { /* ignore */ }
        const out = await executeTool(call.function.name, args, kv, ghToken);
        return { role: 'tool' as const, tool_call_id: call.id, content: out };
      })
    );
    messages.push(...results);
  } else {
    for (const call of toolCalls) {
      messages.push({ role: 'tool', tool_call_id: call.id, content: 'tool unavailable' });
    }
  }

  let phase2: Response;
  try {
    phase2 = await callDeepSeek(apiKey, messages, { stream: true });
  } catch (err) {
    console.error(JSON.stringify({ msg: 'deepseek_fetch_error', phase: 'phase2', error: err instanceof Error ? err.message : String(err) }));
    return isTimeoutError(err) ? jsonError('Upstream timeout', 504) : jsonError('Upstream service error', 502);
  }
  if (!phase2.ok) {
    console.error(JSON.stringify({ msg: 'deepseek_error', phase: 'phase2', status: phase2.status }));
    return jsonError('Upstream service error', 502);
  }

  const ctx = (locals as { runtime?: { ctx?: { waitUntil?: (p: Promise<unknown>) => void } } }).runtime?.ctx;
  let stream = phase2.body;
  if (stream) {
    const [toClient, toLog] = stream.tee();
    stream = toClient;
    const logTask = logStreamUsage(toLog);
    if (ctx?.waitUntil) ctx.waitUntil(logTask); else void logTask;
  }

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    },
  });
};
