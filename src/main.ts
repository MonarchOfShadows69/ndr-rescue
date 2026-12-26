import { createProvider } from './agent/llm/index.ts';
import { buildApp, webhookPath } from './app.ts';
import { config } from './config.ts';
import { Conversations } from './conversations.ts';
import { Db } from './db.ts';
import { Sync } from './sync.ts';

const db = new Db(config.dbPath);
const llm = await createProvider(config);
const conversations = new Conversations({ db, config, llm });
const sync = new Sync(conversations, db, config, (message) => app.log.warn(message));
const app = buildApp({ config, db, conversations, sync, logger: true });

await app.listen({ port: config.port, host: config.host });
app.log.info(`LLM: ${llm ? `${llm.name} (${llm.model})` : 'none, rules only'}. Eval hooks: ${config.evalHooks ? 'on' : 'off'}.`);
if (!config.opsPassword) app.log.warn('OPS_PASSWORD is not set, so nobody can log in to the console');
if (!config.tmsApiKey) app.log.warn('TMS_API_KEY is not set, so no NDRs are polled');

sync.start();
if (config.tmsApiKey && config.publicUrl.startsWith('https://')) {
  conversations
    .tms(conversations.tenant(config.tmsApiKey))
    .registerWebhook(config.publicUrl + webhookPath(config))
    .catch(() => app.log.warn('webhook registration failed, polling still works'));
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    sync.stop();
    // Open event streams would keep the server alive for ever.
    app.server.closeAllConnections();
    await app.close();
    db.close();
    process.exit(0);
  });
}
