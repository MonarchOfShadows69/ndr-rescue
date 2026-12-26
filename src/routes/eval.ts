import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { NotFound, type Conversations } from '../conversations.ts';

const startBody = z.object({ awb: z.string().min(1).max(100), tms_api_key: z.string().min(1).max(500) });
const messageBody = z.object({ text: z.string().max(4000) });

/** Hooks for the automated tests. Registered only when ENABLE_EVAL_HOOKS is on. */
export function evalRoutes(app: FastifyInstance, conversations: Conversations) {
  app.post('/api/eval/conversations', async (request) => {
    const { awb, tms_api_key } = startBody.parse(request.body);
    const tenantId = conversations.tenant(tms_api_key);
    const ndr = await conversations.tms(tenantId).getNdr(awb);
    if (!ndr) throw new NotFound('No NDR for this AWB');
    const { id } = await conversations.open(conversations.enqueue(tenantId, ndr, 'eval').id);
    const messages = conversations.messages(id).filter((m) => m.author === 'agent');
    return { conversation_id: id, messages: messages.map(({ text }) => ({ text })) };
  });

  app.post<{ Params: { id: string } }>('/api/eval/conversations/:id/messages', async (request) => {
    const { text } = messageBody.parse(request.body);
    if (conversations.get(request.params.id).source !== 'eval') throw new NotFound('no such conversation');
    const replies = await conversations.receive(request.params.id, text);
    return { messages: replies.map((reply) => ({ text: reply })) };
  });
}
