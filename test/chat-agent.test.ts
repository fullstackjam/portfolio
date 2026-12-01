import { describe, it, expect, vi } from 'vitest';
import {
  MAX_TOOL_ROUNDS,
  runChatAgent,
  type CallModelFn,
  type ChatMessage,
} from '../src/lib/chat-agent';

function okJson(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('runChatAgent', () => {
  it('returns text directly when round 1 has no tool calls', async () => {
    const callModel = vi.fn<CallModelFn>(async () =>
      okJson({
        choices: [{ message: { role: 'assistant', content: 'Hello from Nanjing.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 100, completion_tokens: 10 },
      }),
    );
    const runTool = vi.fn(async () => 'unused');

    const result = await runChatAgent({
      messages: [{ role: 'user', content: 'hi' }],
      tools: [{ type: 'function', function: { name: 'list_repos' } }],
      callModel,
      runTool,
    });

    expect(result).toEqual({ kind: 'text', text: 'Hello from Nanjing.' });
    expect(callModel).toHaveBeenCalledTimes(1);
    expect(runTool).not.toHaveBeenCalled();
  });

  it('executes multi-hop tool calls (list_repos -> get_commits -> final text)', async () => {
    const calls: Array<{ stream: boolean; toolChoice?: string; hasTools: boolean }> = [];
    const callModel = vi.fn<CallModelFn>(async (messages, opts) => {
      calls.push({ stream: opts.stream, toolChoice: opts.toolChoice, hasTools: Boolean(opts.tools) });

      if (calls.length === 1) {
        return okJson({
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_repos', arguments: '{}' } }],
            },
            finish_reason: 'tool_calls',
          }],
        });
      }
      if (calls.length === 2) {
        expect(messages.some(m => m.role === 'tool' && m.content?.includes('openbootdotdev/openboot'))).toBe(true);
        return okJson({
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{
                id: 'c2',
                type: 'function',
                function: { name: 'get_commits', arguments: '{"repo":"openbootdotdev/openboot","limit":1}' },
              }],
            },
            finish_reason: 'tool_calls',
          }],
        });
      }
      expect(messages.some(m => m.role === 'tool' && m.content?.includes('[abc1234]'))).toBe(true);
      return okJson({
        choices: [{
          message: { role: 'assistant', content: 'openboot (280 stars); latest commit abc1234.' },
          finish_reason: 'stop',
        }],
      });
    });

    const runTool = vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'list_repos') return 'openbootdotdev/openboot · Go · ⭐280 · updated 2026-12-01';
      if (name === 'get_commits' && args.repo === 'openbootdotdev/openboot') {
        return '[abc1234] 2026-12-01: feat: polish dashboard';
      }
      return 'unexpected';
    });

    const result = await runChatAgent({
      messages: [{ role: 'user', content: 'most starred repo and latest commit?' }],
      tools: [{ type: 'function', function: { name: 'list_repos' } }],
      callModel,
      runTool,
    });

    expect(result).toEqual({ kind: 'text', text: 'openboot (280 stars); latest commit abc1234.' });
    expect(runTool).toHaveBeenCalledTimes(2);
    expect(calls).toEqual([
      { stream: false, toolChoice: 'auto', hasTools: true },
      { stream: false, toolChoice: 'auto', hasTools: true },
      { stream: false, toolChoice: 'auto', hasTools: true },
    ]);
  });

  it('caps tool rounds at MAX_TOOL_ROUNDS and forces final stream with tool_choice=none', async () => {
    const calls: Array<{ stream: boolean; toolChoice?: string; hasTools: boolean }> = [];
    let n = 0;
    const callModel = vi.fn<CallModelFn>(async (_messages, opts) => {
      n++;
      calls.push({ stream: opts.stream, toolChoice: opts.toolChoice, hasTools: Boolean(opts.tools) });
      if (n <= MAX_TOOL_ROUNDS) {
        return okJson({
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: `c${n}`, type: 'function', function: { name: 'list_repos', arguments: '{}' } }],
            },
            finish_reason: 'tool_calls',
          }],
        });
      }
      return new Response('data: {"choices":[{"delta":{"content":"done"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
    });

    const runTool = vi.fn(async () => 'repo-list');
    const result = await runChatAgent({
      messages: [{ role: 'user', content: 'loop forever' }] as ChatMessage[],
      tools: [{ type: 'function', function: { name: 'list_repos' } }],
      callModel,
      runTool,
    });

    expect(result.kind).toBe('stream');
    expect(runTool).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS);
    expect(calls[calls.length - 1]).toEqual({
      stream: true,
      toolChoice: 'none',
      hasTools: true,
    });
  });

  it('returns 504 error on TimeoutError and 502 on upstream non-ok response', async () => {
    const timeoutErr = new Error('timed out');
    timeoutErr.name = 'TimeoutError';
    const timeoutResult = await runChatAgent({
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      callModel: vi.fn(async () => { throw timeoutErr; }),
      runTool: vi.fn(async () => ''),
    });
    expect(timeoutResult).toEqual({ kind: 'error', status: 504, error: 'Upstream timeout' });

    const upstreamErrResult = await runChatAgent({
      messages: [{ role: 'user', content: 'hi' }],
      tools: [],
      callModel: vi.fn(async () => new Response('secret internal error', { status: 500 })),
      runTool: vi.fn(async () => ''),
    });
    expect(upstreamErrResult).toEqual({ kind: 'error', status: 502, error: 'Upstream service error' });
  });
});
