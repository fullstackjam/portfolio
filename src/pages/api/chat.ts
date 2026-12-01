import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { buildSystemPrompt } from '../../lib/chat-prompt';
import {
  DAILY_RATE_LIMIT,
  RATE_LIMIT_TTL_SECONDS,
  UPSTREAM_TIMEOUT_MS,
  isAllowedOrigin,
  rateLimitKey,
  validateMessage,
} from '../../lib/chat-guard';
import {
  runChatAgent,
  type CallModelOptions,
  type ChatMessage,
} from '../../lib/chat-agent';
import { TOOLS, executeTool } from '../../lib/github-tools';

const DEEPSEEK = 'https://api.deepseek.com/chat/completions';
const MODEL = 'deepseek-flash';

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

async function callDeepSeek(apiKey: string, messages: ChatMessage[], opts: CallModelOptions) {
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
      ...(opts.tools ? { tools: opts.tools, tool_choice: opts.toolChoice ?? 'auto' } : {}),
    }),
  });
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
        console.log(JSON.stringify({ msg: 'deepseek_usage', phase: 'final', model: MODEL, ...json.usage }));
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

  const apiKey = env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    return jsonError('Service unavailable', 500);
  }

  const kv = env.GITHUB_CACHE;
  if (kv) {
    const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
    const key = rateLimitKey(ip);
    const count = parseInt((await kv.get(key)) ?? '0', 10);
    if (count >= DAILY_RATE_LIMIT) {
      return jsonError('Rate limit exceeded', 429);
    }
    await kv.put(key, String(count + 1), { expirationTtl: RATE_LIMIT_TTL_SECONDS });
  }

  const ghToken = env.GITHUB_TOKEN;
  const messages: ChatMessage[] = [
    { role: 'system', content: buildSystemPrompt() },
    { role: 'user', content: validated.message },
  ];

  const result = await runChatAgent({
    messages,
    tools: TOOLS,
    model: MODEL,
    callModel: (msgs, opts) => callDeepSeek(apiKey, msgs, opts),
    runTool: (name, args) => (kv ? executeTool(name, args, kv, ghToken) : Promise.resolve('tool unavailable')),
  });

  if (result.kind === 'error') {
    return jsonError(result.error, result.status);
  }

  if (result.kind === 'text') {
    return sseFromText(result.text);
  }

  let stream = result.response.body;
  if (stream) {
    const [toClient, toLog] = stream.tee();
    stream = toClient;
    const logTask = logStreamUsage(toLog);
    if (locals.cfContext) locals.cfContext.waitUntil(logTask); else void logTask;
  }

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    },
  });
};
