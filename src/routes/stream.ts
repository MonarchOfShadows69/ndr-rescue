import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Conversations } from '../conversations.ts';

/** Server-sent events that only say "conversation X changed". The page then reads what it needs. */
export function eventStream(conversations: Conversations, request: FastifyRequest, reply: FastifyReply, wanted: (id: string) => boolean) {
  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache, no-transform', 'x-accel-buffering': 'no' });
  reply.raw.write('retry: 2000\n\n');
  const onChange = (id: string) => wanted(id) && reply.raw.write(`data: ${id}\n\n`);
  const heartbeat = setInterval(() => reply.raw.write(': ping\n\n'), 20_000);
  conversations.bus.on('change', onChange);
  request.raw.on('close', () => {
    clearInterval(heartbeat);
    conversations.bus.off('change', onChange);
  });
}
