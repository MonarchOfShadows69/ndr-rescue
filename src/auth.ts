import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from './config.ts';

const COOKIE = 'ops_session';
const SESSION_HOURS = 12;
const MAX_FAILED_LOGINS_PER_MINUTE = 20;

const same = (a: string, b: string) => {
  const [x, y] = [a, b].map((s) => createHmac('sha256', 'compare').update(s).digest()) as [Buffer, Buffer];
  return timingSafeEqual(x, y);
};

/** One shared desk login with a signed cookie. Enough for a pilot; a real rollout would use Dellivery's SSO. */
export function createAuth(config: Config) {
  let failures: number[] = [];
  const sign = (value: string) => createHmac('sha256', config.sessionSecret).update(value).digest('base64url');

  return {
    login(user: string, password: string, reply: FastifyReply): boolean {
      failures = failures.filter((t) => Date.now() - t < 60_000);
      if (failures.length >= MAX_FAILED_LOGINS_PER_MINUTE) return false;
      if (!config.opsPassword || !same(user, config.opsUser) || !same(password, config.opsPassword)) {
        failures.push(Date.now());
        return false;
      }
      const value = `${encodeURIComponent(user)}.${Date.now() + SESSION_HOURS * 3600_000}`;
      const secure = config.publicUrl.startsWith('https://') ? '; Secure' : '';
      reply.header('set-cookie', `${COOKIE}=${value}.${sign(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_HOURS * 3600}${secure}`);
      return true;
    },
    logout(reply: FastifyReply) {
      reply.header('set-cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
    },
    user(request: FastifyRequest): string | null {
      const raw = request.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
      const [name, expires, signature] = raw?.split('.') ?? [];
      if (!name || !expires || !signature || !same(signature, sign(`${name}.${expires}`)) || Number(expires) < Date.now()) return null;
      return decodeURIComponent(name);
    },
  };
}
export type Auth = ReturnType<typeof createAuth>;
