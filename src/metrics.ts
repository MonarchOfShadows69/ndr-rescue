import type { Config } from './config.ts';
import type { Db } from './db.ts';

const median = (xs: number[]) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
};
const percentile = (xs: number[], p: number) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]! : null);
const minutes = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 60_000;

/**
 * Rescued means the TMS accepted something that keeps the parcel deliverable (re-attempt, new address
 * or prepaid) and it was not returned. Whether the courier then delivers it is not in this TMS, so
 * RTO rate and re-attempt success have to come from Dellivery's own reports.
 */
export function metrics(db: Db, config: Config, source: string) {
  const rows = db.all<{ status: string; outcome: string | null; contacted_at: string | null; resolved_at: string | null; last_in_at: string | null; needs_human: string | null; attempted_at: string; reason: string }>(
    'SELECT status, outcome, contacted_at, resolved_at, last_in_at, needs_human, attempted_at, reason FROM conversations WHERE source = ?',
    source,
  );
  const contacted = rows.filter((r) => r.contacted_at);
  const resolved = contacted.filter((r) => r.resolved_at);
  const rescued = contacted.filter((r) => ['reattempt', 'address', 'prepaid'].includes(r.outcome ?? ''));
  const llm = db.get<{ calls: number; failed: number; usd: number | null }>(
    'SELECT COUNT(*) AS calls, COALESCE(SUM(ok = 0), 0) AS failed, SUM(cost_usd) AS usd FROM llm_calls WHERE conversation_id IN (SELECT id FROM conversations WHERE source = ?)',
    source,
  )!;
  // From the customer's message to the agent's answer, TMS and LLM included. The last 500 messages.
  const waits = db.all<{ asked: string; answered: string }>(
    `SELECT asked, answered FROM (
       SELECT c.at AS asked, (SELECT CASE a.author WHEN 'agent' THEN a.at END FROM messages a WHERE a.conversation_id = c.conversation_id AND a.id > c.id AND a.author != 'customer' ORDER BY a.id LIMIT 1) AS answered
       FROM messages c JOIN conversations v ON v.id = c.conversation_id WHERE c.author = 'customer' AND v.source = ? ORDER BY c.id DESC LIMIT 500
     ) WHERE answered IS NOT NULL`,
    source,
  ).map((w) => (Date.parse(w.answered) - Date.parse(w.asked)) / 1000);
  const sent = db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM messages WHERE author != 'customer' AND conversation_id IN (SELECT id FROM conversations WHERE source = ?)`, source)!.n;
  const costInr = (llm.usd ?? 0) * config.usdToInr + sent * config.messageCostInr;
  const count = (outcome: string) => contacted.filter((r) => r.outcome === outcome).length;

  return {
    total: rows.length,
    queued: rows.filter((r) => r.status === 'queued').length,
    contacted: contacted.length,
    replied: contacted.filter((r) => r.last_in_at).length,
    resolved: resolved.length,
    rescued: rescued.length,
    rescuedPct: contacted.length ? (100 * rescued.length) / contacted.length : null,
    returned: count('rto'),
    optedOut: count('opt_out'),
    needsHuman: rows.filter((r) => r.needs_human).length,
    medianMinutesToResolve: median(resolved.map((r) => minutes(r.contacted_at!, r.resolved_at!))),
    medianMinutesToContact: median(contacted.map((r) => minutes(r.attempted_at, r.contacted_at!))),
    medianSecondsToAnswer: median(waits),
    slowSecondsToAnswer: percentile(waits, 0.95),
    llmCalls: llm.calls,
    llmFailed: llm.failed,
    costInr,
    costPerRescuedInr: rescued.length ? costInr / rescued.length : null,
    byReason: Object.entries(Object.groupBy(contacted, (r) => r.reason)).map(([reason, group]) => ({
      reason,
      contacted: group!.length,
      rescued: group!.filter((r) => ['reattempt', 'address', 'prepaid'].includes(r.outcome ?? '')).length,
    })),
  };
}
