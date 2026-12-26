import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AgentState } from '../agent/engine.ts';
import type { Auth } from '../auth.ts';
import { allBrandConfigs, brandConfig } from '../brands.ts';
import type { Config } from '../config.ts';
import { NotAllowed, type Conversations } from '../conversations.ts';
import type { ConversationRow, Db, EventRow } from '../db.ts';
import { metrics } from '../metrics.ts';
import { dateProblem, openDates, istDate } from '../time.ts';
import type { Action, NdrEvent } from '../types.ts';
import { eventStream } from './stream.ts';

const PAGE_SIZE = 50;
const listQuery = z.object({
  source: z.enum(['pilot', 'demo', 'eval']).default('pilot'),
  status: z.enum(['queued', 'active', 'waiting_tms', 'resolved', 'closed', 'no_reply', 'opted_out', 'needs_human', '']).default(''),
  reason: z.string().max(50).default(''),
  brand: z.string().max(100).default(''),
  lang: z.string().max(20).default(''),
  q: z.string().trim().max(100).default(''),
  page: z.coerce.number().int().min(1).default(1),
});
const actionBody = z.discriminatedUnion('type', [
  z.object({ type: z.literal('reattempt'), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), slot: z.enum(['morning', 'afternoon', 'evening']) }),
  z.object({ type: z.literal('address'), line1: z.string().trim().min(3).max(200), landmark: z.string().trim().max(200), city: z.string().trim().min(2).max(60), pincode: z.string().regex(/^[1-9]\d{5}$/) }),
  z.object({ type: z.literal('prepaid') }),
  z.object({ type: z.literal('rto'), reason: z.string().trim().min(3).max(200) }),
]);
const demoBody = z.object({
  reason_code: z.enum(['CUSTOMER_NOT_REACHABLE', 'ADDRESS_ISSUE', 'FUTURE_DELIVERY_REQUESTED', 'CUSTOMER_REFUSED', 'COD_NOT_READY']),
  language: z.enum(['en', 'hinglish', 'hi', 'ta']),
  customer_name: z.string().trim().min(1).max(60),
});

export function opsRoutes(app: FastifyInstance, deps: { conversations: Conversations; db: Db; config: Config; auth: Auth }) {
  const { conversations, db, config, auth } = deps;
  type Id = { Params: { id: string } };
  const who = (request: FastifyRequest) => auth.user(request)!;

  app.addHook('onRequest', async (request, reply) => {
    if (!auth.user(request)) return reply.code(401).send({ error: 'Please log in' });
  });

  app.get('/conversations', async (request) => {
    const q = listQuery.parse(request.query);
    const where = ['source = ?'];
    const params: string[] = [q.source];
    const add = (sql: string, ...values: string[]) => {
      where.push(sql);
      params.push(...values);
    };
    if (q.status === 'needs_human') add('needs_human IS NOT NULL');
    else if (q.status) add('status = ?', q.status);
    if (q.reason) add('reason = ?', q.reason);
    if (q.brand) add('brand = ?', q.brand);
    if (q.lang) add('lang = ?', q.lang);
    if (q.q) add('(instr(lower(awb), lower(?)) OR instr(lower(customer_name), lower(?)))', q.q, q.q);
    const filter = where.join(' AND ');
    const total = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM conversations WHERE ${filter}`, ...params)!.n;
    const rows = db.all<ConversationRow & { last_text: string | null }>(
      `SELECT *, (SELECT text FROM messages m WHERE m.conversation_id = conversations.id ORDER BY m.id DESC LIMIT 1) AS last_text
       FROM conversations WHERE ${filter}
       ORDER BY (needs_human IS NOT NULL) DESC, COALESCE(last_in_at, last_out_at, '') DESC, attempted_at DESC LIMIT ? OFFSET ?`,
      ...params, PAGE_SIZE, (q.page - 1) * PAGE_SIZE,
    );
    return {
      total,
      pageSize: PAGE_SIZE,
      rows: rows.map((r) => ({
        id: r.id, awb: r.awb, brand: r.brand, reason: r.reason, customer: r.customer_name, lang: r.lang, status: r.status, outcome: r.outcome,
        needsHuman: r.needs_human, humanActive: !!r.human_active, lastAt: r.last_in_at ?? r.last_out_at ?? r.attempted_at, lastText: r.last_text,
      })),
    };
  });

  app.get<Id>('/conversations/:id', async (request) => {
    const c = conversations.get(request.params.id);
    const ndr = JSON.parse(c.ndr) as NdrEvent;
    const state = JSON.parse(c.state) as AgentState;
    return {
      id: c.id, chatUrl: `/chat/${c.token}`, source: c.source, awb: c.awb, status: c.status, outcome: c.outcome, lang: c.lang,
      needsHuman: c.needs_human, humanActive: !!c.human_active, ndr, booked: state.booked, done: state.done,
      messages: conversations.messages(c.id),
      events: db.all<EventRow>('SELECT * FROM events WHERE conversation_id = ? ORDER BY id', c.id),
      brand: brandConfig(c.brand), openDates: [istDate(conversations.now()), ...openDates(conversations.now())],
    };
  });

  /** Read live, because the desk or the courier may have changed the shipment. */
  app.get<Id>('/conversations/:id/shipment', async (request) => {
    const c = conversations.get(request.params.id);
    return conversations.tms(c.tenant_id).getShipment(c.awb);
  });

  app.post<Id>('/conversations/:id/takeover', async (request) => (await conversations.takeOver(request.params.id, who(request)), { ok: true }));
  app.post<Id>('/conversations/:id/release', async (request) => (await conversations.release(request.params.id, who(request)), { ok: true }));
  app.post<Id>('/conversations/:id/open', async (request) => (await conversations.open(request.params.id), { ok: true }));
  app.post<Id>('/conversations/:id/messages', async (request) => {
    const { text } = z.object({ text: z.string().trim().min(1).max(2000) }).parse(request.body);
    await conversations.sendAsHuman(request.params.id, text);
    return { ok: true };
  });
  app.post<Id>('/conversations/:id/actions', async (request) => {
    const action = actionBody.parse(request.body) as Action;
    if (action.type === 'reattempt') {
      const problem = dateProblem(action.date, action.slot, conversations.now());
      if (problem) throw new NotAllowed(`That slot cannot be booked: ${problem.replace('_', ' ')}`);
    }
    return conversations.actAsHuman(request.params.id, action, who(request));
  });

  app.get('/metrics', async (request) => metrics(db, config, listQuery.shape.source.parse((request.query as { source?: string }).source)));
  app.get('/brands', async () => allBrandConfigs());
  app.get('/stream', (request, reply) => eventStream(conversations, request, reply, () => true));

  /** Creates a fresh NDR in the sandbox and opens the chat, to try the agent as a customer. */
  app.post('/demo', async (request) => {
    if (!config.tmsApiKey) throw new NotAllowed('Set TMS_API_KEY first');
    const tenantId = conversations.tenant(config.tmsApiKey);
    const ndr = await conversations.tms(tenantId).createSandboxNdr(demoBody.parse(request.body), randomUUID());
    const conv = await conversations.open(conversations.enqueue(tenantId, ndr, 'demo').id);
    return { id: conv.id, chatUrl: `/chat/${conv.token}` };
  });
}
