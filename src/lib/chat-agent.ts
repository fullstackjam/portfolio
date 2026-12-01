export const MAX_TOOL_ROUNDS = 3;

export interface ChatToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: ChatToolCall[];
}

export interface CallModelOptions {
  tools?: unknown;
  toolChoice?: 'auto' | 'none';
  stream: boolean;
}

export type CallModelFn = (messages: ChatMessage[], opts: CallModelOptions) => Promise<Response>;

export type RunToolFn = (name: string, args: Record<string, unknown>) => Promise<string>;

export type AgentResult =
  | { kind: 'text'; text: string }
  | { kind: 'stream'; response: Response }
  | { kind: 'error'; status: 502 | 504; error: string };

interface CompletionJson {
  choices?: Array<{ message: ChatMessage; finish_reason: string }>;
  usage?: Record<string, number>;
}

function isTimeoutError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
}

export async function runChatAgent(params: {
  messages: ChatMessage[];
  tools: unknown;
  callModel: CallModelFn;
  runTool: RunToolFn;
  model?: string;
}): Promise<AgentResult> {
  const { messages, tools, callModel, runTool, model = 'deepseek-flash' } = params;

  for (let round = 1; round <= MAX_TOOL_ROUNDS; round++) {
    const phase = `round${round}`;
    let res: Response;
    try {
      res = await callModel(messages, { tools, toolChoice: 'auto', stream: false });
    } catch (err) {
      console.error(JSON.stringify({ msg: 'deepseek_fetch_error', phase, error: err instanceof Error ? err.message : String(err) }));
      return isTimeoutError(err)
        ? { kind: 'error', status: 504, error: 'Upstream timeout' }
        : { kind: 'error', status: 502, error: 'Upstream service error' };
    }

    if (!res.ok) {
      console.error(JSON.stringify({ msg: 'deepseek_error', phase, status: res.status }));
      return { kind: 'error', status: 502, error: 'Upstream service error' };
    }

    const json = (await res.json()) as CompletionJson;
    if (json.usage) {
      console.log(JSON.stringify({ msg: 'deepseek_usage', phase, model, ...json.usage }));
    }

    const choice = json.choices?.[0];
    if (!choice) {
      return { kind: 'text', text: '' };
    }

    const toolCalls = choice.message.tool_calls ?? [];
    if (toolCalls.length === 0) {
      return { kind: 'text', text: choice.message.content ?? '' };
    }

    console.log(JSON.stringify({ msg: 'chat_tool_calls', round, tools: toolCalls.map(c => c.function.name) }));
    messages.push(choice.message);

    const results = await Promise.all(
      toolCalls.map(async call => {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(call.function.arguments || '{}'); } catch { /* ignore */ }
        const out = await runTool(call.function.name, args);
        return { role: 'tool' as const, tool_call_id: call.id, content: out };
      }),
    );
    messages.push(...results);
  }

  let finalRes: Response;
  try {
    finalRes = await callModel(messages, { tools, toolChoice: 'none', stream: true });
  } catch (err) {
    console.error(JSON.stringify({ msg: 'deepseek_fetch_error', phase: 'final', error: err instanceof Error ? err.message : String(err) }));
    return isTimeoutError(err)
      ? { kind: 'error', status: 504, error: 'Upstream timeout' }
      : { kind: 'error', status: 502, error: 'Upstream service error' };
  }

  if (!finalRes.ok) {
    console.error(JSON.stringify({ msg: 'deepseek_error', phase: 'final', status: finalRes.status }));
    return { kind: 'error', status: 502, error: 'Upstream service error' };
  }

  return { kind: 'stream', response: finalRes };
}
