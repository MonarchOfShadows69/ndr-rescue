import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Conversations } from '../conversations.ts';
import { eventStream } from './stream.ts';

const messageBody = z.object({ text: z.string().trim().min(1).max(2000), client_id: z.string().min(8).max(64).optional() });

/** The customer's WhatsApp-style chat. The unguessable token in the link is the only credential. */
export function chatRoutes(app: FastifyInstance, conversations: Conversations) {
  type Params = { Params: { token: string } };

  app.get<Params>('/api/chat/:token', async (request) => {
    const conv = conversations.byToken(request.params.token);
    return {
      brand: conv.brand,
      optedOut: conv.status === 'opted_out',
      ...conversations.chatState(conv),
      messages: conversations.messages(conv.id).map(({ id, at, author, text, client_id }) => ({ id, at, author, text, clientId: client_id })),
    };
  });

  app.post<Params>('/api/chat/:token/messages', async (request, reply) => {
    const { text, client_id } = messageBody.parse(request.body);
    const conv = conversations.byToken(request.params.token);
    // The TMS can take a while. The reply arrives over the stream.
    conversations.receive(conv.id, text, client_id).catch((e) => request.log.error({ err: e instanceof Error ? e.name : 'error' }, 'message handling failed'));
    return reply.code(202).send({ ok: true });
  });

  app.get<Params>('/api/chat/:token/stream', (request, reply) => {
    const conv = conversations.byToken(request.params.token);
    eventStream(conversations, request, reply, (id) => id === conv.id);
  });
}
