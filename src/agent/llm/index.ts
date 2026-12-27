import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { Config } from '../../config.ts';
import type Anthropic from '@anthropic-ai/sdk';
import { readingJsonSchema, type LlmProvider } from './types.ts';

/** USD per million tokens, list prices as of December 2026. Set LLM_PRICE_* for any other model. */
const CLAUDE_PRICES: Record<string, [input: number, output: number]> = {
  'claude-opus-5-6': [4, 20],
  'claude-opus-5-5': [4, 20],
  'claude-sonnet-5-6': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
};
const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-6';
/** Bedrock refuses Opus 5.6 until the AWS account turns on 30-day retention of prompts. Opus 5.5 does not need it. */
const DEFAULT_BEDROCK_MODEL = 'global.anthropic.claude-opus-5-5';
const MAX_OUTPUT_TOKENS = 2000;

/** SDKs are loaded only for the provider in use. */
export async function createProvider(config: Config): Promise<LlmProvider | null> {
  const { llmProvider: name, llmModel } = config;
  if (name === 'none') return null;
  if ((name === 'openai' || name === 'gemini' || name === 'openrouter') && !llmModel) throw new Error(`Set LLM_MODEL when LLM_PROVIDER=${name}`);
  const model = llmModel || (name === 'bedrock' ? DEFAULT_BEDROCK_MODEL : DEFAULT_CLAUDE_MODEL);
  const [priceIn, priceOut] = config.llmPriceIn || config.llmPriceOut ? [config.llmPriceIn, config.llmPriceOut] : (CLAUDE_PRICES[model.replace(/^global\.anthropic\./, '')] ?? [0, 0]);
  const cost = (input: number, output: number) => (input * priceIn + output * priceOut) / 1e6;

  if (name === 'claude') {
    const { default: Client } = await import('@anthropic-ai/sdk');
    return claude(name, new Client({ maxRetries: 1 }), model, cost);
  }
  if (name === 'bedrock') {
    // Signs in with the server's IAM role, or any other AWS credentials it finds. Region: AWS_REGION.
    const { default: Client } = await import('@anthropic-ai/bedrock-sdk');
    return claude(name, new Client({ maxRetries: 1 }), model, cost);
  }
  if (name === 'openrouter') return openrouter(model, cost);
  if (name === 'openai') return openai(model, cost);
  if (name === 'gemini') return gemini(model, cost);
  if (spawnSync('claude', ['--version']).status !== 0) throw new Error('LLM_PROVIDER=claude-code needs the Claude Code CLI, which is not in the Docker image. Use claude, bedrock, openrouter, openai, gemini or none.');
  return claudeCode(model);
}

type Cost = (inputTokens: number, outputTokens: number) => number;

function claude(name: string, client: { messages: Pick<Anthropic['messages'], 'create'> }, model: string, cost: Cost): LlmProvider {
  return {
    name,
    model,
    async read(system, message, signal) {
      const res = await client.messages.create(
        {
          model,
          max_tokens: MAX_OUTPUT_TOKENS,
          system,
          messages: [{ role: 'user', content: message }],
          output_config: { effort: 'low', format: { type: 'json_schema', schema: readingJsonSchema } },
        },
        { signal },
      );
      if (res.stop_reason !== 'end_turn') throw new Error(`no usable output: ${res.stop_reason}`);
      const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      const { input_tokens, output_tokens } = res.usage;
      return { output: JSON.parse(text), inputTokens: input_tokens, outputTokens: output_tokens, costUsd: cost(input_tokens, output_tokens) };
    },
  };
}

async function openai(model: string, cost: Cost): Promise<LlmProvider> {
  const { default: OpenAI } = await import('openai');
  const client = new OpenAI({ maxRetries: 1 });
  return {
    name: 'openai',
    model,
    async read(system, message, signal) {
      const res = await client.chat.completions.create(
        {
          model,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: message },
          ],
          response_format: { type: 'json_schema', json_schema: { name: 'reading', strict: true, schema: readingJsonSchema as unknown as Record<string, unknown> } },
        },
        { signal },
      );
      const input = res.usage?.prompt_tokens ?? 0;
      const output = res.usage?.completion_tokens ?? 0;
      return { output: JSON.parse(res.choices[0]?.message.content ?? ''), inputTokens: input, outputTokens: output, costUsd: cost(input, output) };
    },
  };
}

/** One key for many vendors. OpenRouter speaks the OpenAI protocol and reports what each call really cost. */
async function openrouter(model: string, cost: Cost): Promise<LlmProvider> {
  if (!process.env.OPENROUTER_API_KEY) throw new Error('LLM_PROVIDER=openrouter needs OPENROUTER_API_KEY');
  const { default: OpenAI } = await import('openai');
  // No retries: a customer is waiting, and a retry waits 10 s or more when the limit is hit. The rules answer instead.
  const client = new OpenAI({ baseURL: 'https://openrouter.ai/api/v1', apiKey: process.env.OPENROUTER_API_KEY, maxRetries: 0 });
  return {
    name: 'openrouter',
    model,
    async read(system, message, signal) {
      const body = {
        model,
        // OpenRouter reserves credit for all of these before it answers, so a small balance needs a small number.
        max_tokens: 700,
        messages: [
          { role: 'system' as const, content: system },
          { role: 'user' as const, content: message },
        ],
        response_format: { type: 'json_schema' as const, json_schema: { name: 'reading', strict: true, schema: readingJsonSchema as unknown as Record<string, unknown> } },
        // OpenRouter's own options: think little, use the quickest host, and only hosts that keep no data for training.
        reasoning: { effort: 'low' },
        provider: { require_parameters: true, data_collection: 'deny', sort: 'latency' },
      };
      const res = await client.chat.completions.create(body, { signal });
      const usage = res.usage as { prompt_tokens: number; completion_tokens: number; cost?: number } | undefined;
      const input = usage?.prompt_tokens ?? 0;
      const output = usage?.completion_tokens ?? 0;
      return { output: JSON.parse(res.choices?.[0]?.message.content ?? ''), inputTokens: input, outputTokens: output, costUsd: usage?.cost ?? cost(input, output) };
    },
  };
}

async function gemini(model: string, cost: Cost): Promise<LlmProvider> {
  const { GoogleGenAI } = await import('@google/genai');
  const client = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return {
    name: 'gemini',
    model,
    async read(system, message, signal) {
      const res = await client.models.generateContent({
        model,
        contents: message,
        config: { systemInstruction: system, responseMimeType: 'application/json', responseJsonSchema: readingJsonSchema, abortSignal: signal },
      });
      const input = res.usageMetadata?.promptTokenCount ?? 0;
      const output = (res.usageMetadata?.candidatesTokenCount ?? 0) + (res.usageMetadata?.thoughtsTokenCount ?? 0);
      return { output: JSON.parse(res.text ?? ''), inputTokens: input, outputTokens: output, costUsd: cost(input, output) };
    },
  };
}

/**
 * Local development without an API key: asks the Claude Code CLI you are signed in to.
 * For your own machine only. A deployed app that serves other people needs an API key.
 */
function claudeCode(model: string): LlmProvider {
  return {
    name: 'claude-code',
    model,
    read(system, message, signal) {
      const args = [
        '-p', '--restricted', '--strict-mcp-config', '--tools', '', '--no-session-persistence', '--disable-slash-commands',
        '--effort', 'low', '--model', model, '--system-prompt', system, '--output-format', 'json', '--json-schema', JSON.stringify(readingJsonSchema),
      ];
      return new Promise((resolve, reject) => {
        const child = spawn('claude', args, { cwd: tmpdir(), signal, stdio: ['pipe', 'pipe', 'ignore'] });
        let stdout = '';
        child.stdout.on('data', (chunk) => (stdout += chunk));
        child.on('error', reject);
        child.on('close', (code) => {
          try {
            const res = JSON.parse(stdout);
            if (code !== 0 || res.is_error || !res.structured_output) throw new Error(`claude exited with ${code}: ${res.subtype ?? 'no output'}`);
            const u = res.usage;
            resolve({
              output: res.structured_output,
              inputTokens: u.input_tokens + u.cache_creation_input_tokens + u.cache_read_input_tokens,
              outputTokens: u.output_tokens,
              costUsd: res.total_cost_usd,
            });
          } catch (e) {
            reject(e);
          }
        });
        child.stdin.on('error', () => {});
        child.stdin.end(message);
      });
    },
  };
}
