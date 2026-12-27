import { randomBytes } from 'node:crypto';

const env = process.env;
const flag = (name: string, fallback = false) => (env[name] ? /^(1|true|yes|on)$/i.test(env[name]!) : fallback);
const num = (name: string, fallback: number) => {
  const n = Number(env[name]);
  return env[name] && Number.isFinite(n) ? n : fallback;
};

export const LLM_PROVIDERS = ['none', 'claude', 'bedrock', 'openrouter', 'openai', 'gemini', 'claude-code'] as const;
export type LlmProviderName = (typeof LLM_PROVIDERS)[number];

function llmProvider(): LlmProviderName {
  const name = (env.LLM_PROVIDER || 'none') as LlmProviderName;
  if (!LLM_PROVIDERS.includes(name)) throw new Error(`LLM_PROVIDER must be one of ${LLM_PROVIDERS.join(', ')}`);
  return name;
}

export const config = {
  port: num('PORT', 8080),
  host: env.HOST || '0.0.0.0',
  dbPath: env.DB_PATH || './data/ndr.db',
  publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),

  tmsBaseUrl: (env.TMS_BASE_URL || 'https://d2fx6o52qv8n2b.cloudfront.net').replace(/\/$/, ''),
  tmsApiKey: env.TMS_API_KEY || '',
  tmsRequestsPerMinute: num('TMS_REQUESTS_PER_MINUTE', 28),
  pollSeconds: num('POLL_SECONDS', 60),
  /** Most conversations the poller may open in total. 0 means no cap. */
  outreachLimit: num('OUTREACH_LIMIT', 0),
  outreachPerMinute: num('OUTREACH_PER_MINUTE', 10),

  reminderAfterMinutes: num('REMINDER_AFTER_MINUTES', 30),
  handoffAfterMinutes: num('HANDOFF_AFTER_MINUTES', 60),

  evalHooks: flag('ENABLE_EVAL_HOOKS'),
  opsUser: env.OPS_USERNAME || 'ops',
  opsPassword: env.OPS_PASSWORD || '',
  /** Shows the test login on the login page. Only for a public demo on sandbox data. */
  showDemoLogin: flag('SHOW_DEMO_LOGIN'),
  sessionSecret: env.SESSION_SECRET || randomBytes(32).toString('hex'),

  llmProvider: llmProvider(),
  llmModel: env.LLM_MODEL || '',
  llmTimeoutMs: num('LLM_TIMEOUT_MS', 6_000),
  llmDailyBudgetUsd: num('LLM_DAILY_BUDGET_USD', 2),
  llmPriceIn: num('LLM_PRICE_IN_PER_MTOK', 0),
  llmPriceOut: num('LLM_PRICE_OUT_PER_MTOK', 0),
  usdToInr: num('USD_TO_INR', 90),
  messageCostInr: num('MESSAGE_COST_INR', 0),
};
export type Config = typeof config;
