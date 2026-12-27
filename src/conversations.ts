import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  decide, itemName, newState, openingReplies, report,
  type ActionResult, type AgentState, type Decision, type EngineContext,
} from './agent/engine.ts';
import { Breaker } from './agent/llm/breaker.ts';
import type { LlmProvider } from './agent/llm/types.ts';
import { questionIn, quickReplies } from './agent/quick-replies.ts';
import { render, say, type Reply } from './agent/replies.ts';
import { readWithRules } from './agent/rules.ts';
import { understand, type LlmGate } from './agent/understand.ts';
import { allowedLang, brandConfig } from './brands.ts';
import type { Config } from './config.ts';
import type { ConversationRow, Db, MessageRow, WriteRow } from './db.ts';
import { istDate } from './time.ts';
import { TmsClient } from './tms/client.ts';
import type { Action, ActionType, Lang, NdrEvent } from './types.ts';
import { Writeback, type DEADLINES } from './writeback.ts';

export type Source = ConversationRow['source'];
export class NotFound extends Error {}
export class NotAllowed extends Error {}
export class TooMany extends Error {}

const LANGS: Lang[] = ['en', 'hinglish', 'hi', 'ta'];
/** Best outcome first: this is the one shown for a conversation that has several. */
const OUTCOME_ORDER: ActionType[] = ['opt_out', 'rto', 'reattempt', 'address', 'prepaid'];

/** Longer than any reply takes, TMS retries included. */
const UNANSWERED_AFTER_MINUTES = 3;
/** Messages of one customer that may wait for an answer at once. */
const MAX_WAITING_MESSAGES = 8;
/** So that nobody can spend the whole day's LLM budget in one chat. */
const MAX_LLM_CALLS_PER_CHAT = 15;

interface Deps {
  db: Db;
  config: Config;
  llm: LlmProvider | null;
  now?: () => Date;
  fetch?: typeof fetch;
  backoffMs?: number;
  deadlines?: typeof DEADLINES;
}

/** Owns every conversation: opening, replies, write-backs, takeover, reminders. */
export class Conversations {
  readonly bus = new EventEmitter().setMaxListeners(0);
  readonly now: () => Date;
  private db: Db;
  private config: Config;
  private llm: LlmProvider | null;
  private deps: Deps;
  private writeback: Writeback;
  private clients = new Map<string, TmsClient>();
  private locks = new Map<string, Promise<unknown>>();
  private pincodes = new Map<string, boolean>();
  private waiting = new Map<string, number>();
  private breaker: Breaker;

  constructor(deps: Deps) {
    this.deps = deps;
    this.db = deps.db;
    this.config = deps.config;
    this.llm = deps.llm;
    this.now = deps.now ?? (() => new Date());
    this.writeback = new Writeback(deps.db, this.now, deps.deadlines);
    this.breaker = new Breaker(() => this.now().getTime());
  }

  // ---- tenants -------------------------------------------------------------------------------

  tenant(apiKey: string): string {
    const id = createHash('sha256').update(apiKey).digest('hex').slice(0, 24);
    this.db.run('INSERT OR IGNORE INTO tenants (id, api_key, created_at) VALUES (?, ?, ?)', id, apiKey, this.now().toISOString());
    return id;
  }

  /** One client per key, because the TMS rate limit is per key. */
  tms(tenantId: string): TmsClient {
    let client = this.clients.get(tenantId);
    if (!client) {
      const row = this.db.get<{ api_key: string }>('SELECT api_key FROM tenants WHERE id = ?', tenantId);
      if (!row) throw new NotFound('unknown tenant');
      client = new TmsClient({
        baseUrl: this.config.tmsBaseUrl, apiKey: row.api_key, requestsPerMinute: this.config.tmsRequestsPerMinute,
        fetch: this.deps.fetch, backoffMs: this.deps.backoffMs,
      });
      this.clients.set(tenantId, client);
    }
    return client;
  }

  // ---- lookups -------------------------------------------------------------------------------

  get(id: string): ConversationRow {
    const row = this.db.get<ConversationRow>('SELECT * FROM conversations WHERE id = ?', id);
    if (!row) throw new NotFound('no such conversation');
    return row;
  }
  byToken(token: string): ConversationRow {
    const row = this.db.get<ConversationRow>('SELECT * FROM conversations WHERE token = ?', token);
    if (!row) throw new NotFound('no such chat');
    return row;
  }
  messages(id: string): MessageRow[] {
    return this.db.all<MessageRow>('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id', id);
  }

  // ---- opening -------------------------------------------------------------------------------

  /** Adds an NDR to the outreach queue. Returns the existing conversation if this NDR already has a live one. */
  enqueue(tenantId: string, ndr: NdrEvent, source: Source): ConversationRow {
    const latest = this.db.get<ConversationRow>('SELECT * FROM conversations WHERE tenant_id = ? AND ndr_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1', tenantId, ndr.ndr_id);
    // Only an eval or demo run may start over, and only when nothing was written and nobody opted out.
    if (latest && !(source !== 'pilot' && latest.status === 'closed')) return latest;

    const preferred = ndr.customer.preferred_language as Lang | null;
    const lang = allowedLang(preferred && LANGS.includes(preferred) ? preferred : 'en', brandConfig(ndr.brand));
    const id = randomUUID();
    this.db.insert('conversations', {
      id, token: randomBytes(18).toString('base64url'), tenant_id: tenantId, source,
      ndr_id: ndr.ndr_id, awb: ndr.awb, brand: ndr.brand, reason: ndr.reason_code, customer_name: ndr.customer.name, attempted_at: ndr.attempted_at,
      ndr: JSON.stringify(ndr), state: JSON.stringify(newState(lang, ndr)), lang, status: 'queued', created_at: this.now().toISOString(),
    });
    this.event(id, 'NDR_RECEIVED', `${ndr.reason_code}: ${ndr.courier_remark} (attempt ${ndr.attempt_no})`);
    return this.get(id);
  }

  /** Sends the first message, unless the shipment was handled or the customer opted out in the meantime. */
  open(id: string): Promise<ConversationRow> {
    return this.locked(id, async () => {
      const conv = this.get(id);
      if (conv.status !== 'queued') return conv;
      const shipment = await this.tms(conv.tenant_id).getShipment(conv.awb, conv.source === 'pilot' ? 'outreach' : 'interactive');
      if (shipment.opted_out || this.isOptedOut(conv)) {
        this.db.update('conversations', id, { status: 'opted_out', outcome: 'opt_out' });
        this.event(id, 'NOT_CONTACTED', 'Customer has opted out of messages');
      } else if (shipment.status !== 'NDR') {
        const state = JSON.parse(conv.state) as AgentState;
        state.done.push(shipment.status === 'RTO_CONFIRMED' ? 'rto' : 'reattempt');
        state.booked = shipment.next_attempt;
        this.db.update('conversations', id, { status: 'resolved', outcome: 'handled_elsewhere', state: JSON.stringify(state) });
        this.event(id, 'NOT_CONTACTED', `Shipment is already ${shipment.status}`);
      } else {
        this.db.update('conversations', id, { status: 'active', contacted_at: this.now().toISOString() });
        this.sendReplies(id, openingReplies(this.context(conv, null)));
      }
      this.changed(id);
      return this.get(id);
    });
  }

  // ---- customer messages ---------------------------------------------------------------------

  /** Handles one customer message completely, including TMS writes, and returns the agent's replies. */
  receive(id: string, text: string, clientId: string | null = null): Promise<string[]> {
    // The browser sends again when it did not hear back. The first copy is already being answered.
    if (clientId && this.db.get('SELECT 1 FROM messages WHERE conversation_id = ? AND client_id = ?', id, clientId)) return Promise.resolve([]);
    const waiting = this.waiting.get(id) ?? 0;
    if (waiting >= MAX_WAITING_MESSAGES) throw new TooMany('Too many messages at once. Please wait for the reply.');
    this.waiting.set(id, waiting + 1);

    // Saved before its turn comes, so that it is on screen at once and survives a restart.
    this.addMessage(id, 'customer', text, clientId);
    this.db.update('conversations', id, { last_in_at: this.now().toISOString() });
    this.changed(id);
    return this.locked(id, async () => {
      const before = this.messages(id).at(-1)!.id;
      // Again, because the answer to an earlier message may have gone out since.
      this.db.update('conversations', id, { last_in_at: this.now().toISOString() });

      const conv = this.get(id);
      const state = JSON.parse(conv.state) as AgentState;
      if (conv.status === 'opted_out') {
        this.event(id, 'SILENT', 'Message received after opt-out, not answered');
      } else if (conv.human_active) {
        // A person is typing. STOP still has to work.
        const u = readWithRules(text, { today: istDate(this.now()), lang: state.lang, asked: null, addressTopic: false });
        if (u.intents.includes('opt_out')) await this.optOut(conv);
      } else {
        await this.answer(conv, state, text);
      }
      return this.messages(id).filter((m) => m.id > before && m.author === 'agent').map((m) => m.text);
    }).finally(() => {
      const left = this.waiting.get(id)! - 1;
      if (left > 0) this.waiting.set(id, left);
      else this.waiting.delete(id);
      this.changed(id);
    });
  }

  /** What the customer's chat page shows besides the messages. */
  chatState(conv: ConversationRow): { typing: boolean; quickReplies: string[] } {
    const agentAnswers = conv.status !== 'opted_out' && !conv.human_active;
    const typing = agentAnswers && this.waiting.has(conv.id);
    const canTap = agentAnswers && !typing && !conv.needs_human && ['active', 'resolved'].includes(conv.status);
    return { typing, quickReplies: canTap ? quickReplies(JSON.parse(conv.state), this.context(conv, null)) : [] };
  }

  private async answer(conv: ConversationRow, state: AgentState, text: string) {
    const ndr = JSON.parse(conv.ndr) as NdrEvent;
    const u = await understand(text, state, ndr, this.now(), this.llmGate(conv.id));
    const brand = brandConfig(conv.brand);
    u.lang = allowedLang(u.lang, brand);
    this.event(conv.id, 'UNDERSTOOD', [`by ${u.source}`, u.intents.join(' + ') || null, u.yesNo, u.date, u.slot].filter(Boolean).join(', '));

    const pincode = u.address.pincode;
    const ctx = this.context(conv, pincode ? await this.isServiceable(conv, pincode) : null);
    const decision = decide(state, u, ctx);
    if (decision.close === 'opted_out') return this.optOut(conv);

    // A customer who writes again after we stopped is a live conversation again.
    if (conv.status === 'closed' || conv.status === 'no_reply') {
      this.db.update('conversations', conv.id, { status: 'active', outcome: null });
      if (conv.status === 'no_reply') this.db.update('conversations', conv.id, { needs_human: null });
    }
    this.apply(conv.id, decision);
    if (decision.close === 'polite') {
      if (!conv.resolved_at) this.db.update('conversations', conv.id, { status: 'closed', outcome: 'closed_politely' });
      this.event(conv.id, 'CLOSED', 'Closed politely, nothing written');
    }
    if (decision.actions.length > 0) await this.execute(conv.id, decision.actions, ctx);
  }

  /** Sends confirmed changes to the TMS and tells the customer what really happened. */
  private async execute(id: string, actions: Action[], ctx: EngineContext): Promise<ActionResult[]> {
    const conv = this.get(id);
    const results: ActionResult[] = [];
    for (const action of actions) {
      const result = await this.writeback.perform(conv, action, this.tms(conv.tenant_id));
      results.push(result);
      this.recordResult(id, result);
      // Do not book a courier for an address or payment change that did not go through.
      if (result.result === 'rejected' || result.result === 'conflict') break;
    }
    this.apply(id, report(JSON.parse(this.get(id).state), results, ctx));
    this.updateOutcome(id);
    return results;
  }

  private recordResult(id: string, { action, result, code }: ActionResult) {
    const what = action.type === 'reattempt' ? `${action.date} ${action.slot}` : action.type === 'address' ? `pincode ${action.pincode}` : '';
    const kind = { done: 'TMS_UPDATED', waiting: 'TMS_WAITING', rejected: 'TMS_REJECTED', conflict: 'TMS_NOT_SENT' }[result];
    this.event(id, kind, [action.type, what, result === 'done' ? null : code].filter(Boolean).join(' '));
  }

  private apply(id: string, d: Omit<Decision, 'actions'>) {
    this.db.update('conversations', id, { state: JSON.stringify(d.state), lang: d.state.lang });
    if (d.needsHuman) {
      this.db.update('conversations', id, { needs_human: d.needsHuman });
      this.event(id, 'NEEDS_HUMAN', d.needsHuman);
    }
    this.sendReplies(id, d.replies);
  }

  private updateOutcome(id: string) {
    const writes = this.db.all<WriteRow>('SELECT * FROM writes WHERE conversation_id = ?', id);
    const done = new Set(writes.filter((w) => w.status === 'done').map((w) => w.type));
    const outcome = OUTCOME_ORDER.find((t) => done.has(t));
    const conv = this.get(id);
    if (conv.status === 'opted_out') return;
    if (writes.some((w) => w.status === 'pending')) this.db.update('conversations', id, { status: 'waiting_tms' });
    else if (outcome) this.db.update('conversations', id, { status: 'resolved', outcome, resolved_at: conv.resolved_at ?? this.now().toISOString() });
    else this.db.update('conversations', id, { status: 'active' });
  }

  // ---- opt-out -------------------------------------------------------------------------------

  /**
   * An opt-out covers the person, so for pilot traffic it is keyed by phone. The sandbox gives every
   * test NDR the same phone, so demo and eval opt-outs cover only their own shipment.
   */
  private optOutScope(conv: ConversationRow): string {
    const phone = (JSON.parse(conv.ndr) as NdrEvent).customer.phone;
    return conv.source === 'pilot' ? `phone:${createHash('sha256').update(phone).digest('hex')}` : `awb:${conv.tenant_id}:${conv.awb}`;
  }
  private isOptedOut = (conv: ConversationRow) => !!this.db.get('SELECT 1 FROM opt_outs WHERE scope = ?', this.optOutScope(conv));

  /** Takes effect here at once. The TMS is told next, with retries, however long that takes. */
  private async optOut(conv: ConversationRow) {
    const at = this.now().toISOString();
    this.sendReplies(conv.id, [say('optOut', {})]);
    this.db.run('INSERT OR IGNORE INTO opt_outs (scope, at) VALUES (?, ?)', this.optOutScope(conv), at);
    this.db.update('conversations', conv.id, { status: 'opted_out', outcome: 'opt_out', resolved_at: conv.resolved_at ?? at, needs_human: null, human_active: 0 });
    this.event(conv.id, 'OPTED_OUT', 'Customer asked us to stop messaging');
    if (conv.source === 'pilot') {
      // The same person may have other parcels with us.
      const phone = (JSON.parse(conv.ndr) as NdrEvent).customer.phone;
      this.db.run(
        `UPDATE conversations SET status = 'opted_out', outcome = 'opt_out' WHERE source = 'pilot' AND status IN ('queued', 'active', 'no_reply', 'closed') AND json_extract(ndr, '$.customer.phone') = ?`,
        phone,
      );
    }
    this.recordResult(conv.id, await this.writeback.perform(conv, { type: 'opt_out' }, this.tms(conv.tenant_id)));
  }

  // ---- ops desk ------------------------------------------------------------------------------

  takeOver(id: string, who: string) {
    return this.locked(id, async () => {
      this.db.update('conversations', id, { human_active: 1 });
      this.event(id, 'HUMAN_TAKEOVER', `${who} took over. The agent is silent.`);
      this.changed(id);
    });
  }
  release(id: string, who: string) {
    return this.locked(id, async () => {
      this.db.update('conversations', id, { human_active: 0, needs_human: null });
      this.event(id, 'HUMAN_RELEASE', `${who} handed the chat back to the agent`);
      this.changed(id);
    });
  }
  sendAsHuman(id: string, text: string) {
    return this.locked(id, async () => {
      const conv = this.get(id);
      if (conv.status === 'opted_out' || this.isOptedOut(conv)) throw new NotAllowed('This customer opted out. Nobody may message them.');
      if (!conv.human_active) throw new NotAllowed('Take over the conversation first.');
      this.send(id, 'human', text);
      this.changed(id);
    });
  }
  /** The desk can record an outcome too. It goes through the same guards as the agent's. */
  actAsHuman(id: string, action: Action, who: string): Promise<ActionResult> {
    return this.locked(id, async () => {
      const conv = this.get(id);
      this.event(id, 'HUMAN_ACTION', `${who}: ${action.type}`);
      const [result] = await this.execute(id, [action], this.context(conv, null));
      if (result!.result === 'done') this.db.update('conversations', id, { needs_human: null });
      this.changed(id);
      return result!;
    });
  }

  // ---- background work -----------------------------------------------------------------------

  /** One reminder, then the desk. Never a second reminder. Also catches customers we failed to answer. */
  async followUp() {
    const ago = (minutes: number) => new Date(this.now().getTime() - minutes * 60_000).toISOString();
    const silent = `status = 'active' AND human_active = 0 AND needs_human IS NULL AND last_out_at >= COALESCE(last_in_at, '')`;
    const ids = (sql: string, before: string) => this.db.all<{ id: string }>(`SELECT id FROM conversations WHERE ${silent} AND ${sql}`, before).map((r) => r.id);

    // A crash or restart in the middle of a reply. The desk decides, because we cannot know how far it got.
    const unanswered = this.db.all<{ id: string }>(
      `SELECT id FROM conversations WHERE status = 'active' AND human_active = 0 AND needs_human IS NULL AND last_in_at > last_out_at AND last_in_at <= ?`,
      ago(UNANSWERED_AFTER_MINUTES),
    );
    for (const { id } of unanswered) {
      this.db.update('conversations', id, { needs_human: 'The agent did not answer the last message' });
      this.event(id, 'NEEDS_HUMAN', 'The agent did not answer the last message');
      this.changed(id);
    }

    for (const id of ids('reminded_at IS NOT NULL AND last_out_at <= ?', ago(this.config.handoffAfterMinutes))) {
      await this.locked(id, async () => {
        this.db.update('conversations', id, { status: 'no_reply', outcome: 'no_reply', needs_human: 'No reply after one reminder' });
        this.event(id, 'NEEDS_HUMAN', 'No reply after one reminder');
        this.changed(id);
      });
    }
    for (const id of ids('reminded_at IS NULL AND last_out_at <= ?', ago(this.config.reminderAfterMinutes))) {
      await this.locked(id, async () => {
        const conv = this.get(id);
        if (conv.reminded_at || (conv.last_in_at ?? '') > (conv.last_out_at ?? '')) return;
        this.db.update('conversations', id, { reminded_at: this.now().toISOString() });
        this.event(id, 'REMINDER', 'The only reminder was sent');
        this.sendReplies(id, [say('reminder', { item: itemName(JSON.parse(conv.ndr)), brand: conv.brand })]);
        this.changed(id);
      });
    }
  }

  /** Finishes writes the TMS did not answer, with the same key, and tells the customer once it is certain. */
  async retryWrites() {
    await Promise.all(
      this.writeback.due().map((row) =>
        this.locked(row.conversation_id, async () => {
          const conv = this.get(row.conversation_id);
          const fresh = this.db.get<WriteRow>('SELECT * FROM writes WHERE id = ?', row.id)!;
          if (fresh.status !== 'pending') return;
          const result = await this.writeback.send(conv, fresh, this.tms(conv.tenant_id));
          if (result.result === 'waiting') return;
          this.recordResult(conv.id, result);
          if (result.action.type !== 'opt_out') {
            this.apply(conv.id, report(JSON.parse(conv.state), [result], this.context(conv, null)));
            this.updateOutcome(conv.id);
          }
          this.changed(conv.id);
        }),
      ),
    );
  }

  // ---- helpers -------------------------------------------------------------------------------

  private context(conv: ConversationRow, pincodeServiceable: boolean | null): EngineContext {
    return { ndr: JSON.parse(conv.ndr), brand: brandConfig(conv.brand), now: this.now(), pincodeServiceable };
  }

  private async isServiceable(conv: ConversationRow, pincode: string): Promise<boolean | null> {
    const known = this.pincodes.get(pincode);
    if (known !== undefined) return known;
    try {
      const { valid, serviceable } = await this.tms(conv.tenant_id).getPincode(pincode);
      this.pincodes.set(pincode, valid && serviceable);
      return valid && serviceable;
    } catch {
      return null; // The address write itself is the second check.
    }
  }

  private llmGate(conversationId: string): LlmGate {
    return {
      provider: this.llm,
      timeoutMs: this.config.llmTimeoutMs,
      available: () => {
        if (!this.breaker.closed) return false;
        const inChat = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM llm_calls WHERE conversation_id = ?', conversationId)!.n;
        if (inChat >= MAX_LLM_CALLS_PER_CHAT) return false;
        const spent = this.db.get<{ usd: number | null }>('SELECT SUM(cost_usd) AS usd FROM llm_calls WHERE at >= ?', this.now().toISOString().slice(0, 10));
        return (spent?.usd ?? 0) < this.config.llmDailyBudgetUsd;
      },
      onCall: ({ ok, ms, prompt, result, error }) => {
        if (ok) this.breaker.succeeded();
        else this.breaker.failed(error);
        this.db.insert('llm_calls', {
          conversation_id: conversationId, at: this.now().toISOString(), provider: this.llm!.name, model: this.llm!.model, ok: ok ? 1 : 0, ms,
          input_tokens: result?.inputTokens ?? 0, output_tokens: result?.outputTokens ?? 0, cost_usd: result?.costUsd ?? 0, prompt,
        });
      },
    };
  }

  private sendReplies(id: string, replies: Reply[]) {
    if (replies.length === 0) return;
    if (replies[0]!.key !== 'reminder') {
      const state: AgentState = { ...JSON.parse(this.get(id).state), question: questionIn(replies) };
      this.db.update('conversations', id, { state: JSON.stringify(state) });
    }
    this.send(id, 'agent', render(replies, this.get(id).lang as Lang));
  }

  /** The single exit for outbound messages, so an opt-out cannot be bypassed by any path. */
  private send(id: string, author: 'agent' | 'human', text: string) {
    const conv = this.get(id);
    if (conv.status === 'opted_out' || this.isOptedOut(conv)) return;
    this.addMessage(id, author, text);
    this.db.update('conversations', id, { last_out_at: this.now().toISOString() });
  }
  private addMessage(id: string, author: MessageRow['author'], text: string, clientId: string | null = null) {
    this.db.insert('messages', { conversation_id: id, at: this.now().toISOString(), author, text, client_id: clientId });
  }
  private event(id: string, kind: string, detail: string) {
    this.db.insert('events', { conversation_id: id, at: this.now().toISOString(), kind, detail });
  }
  private changed(id: string) {
    this.bus.emit('change', id);
  }

  /** One thing at a time per conversation: two quick messages can never both confirm a booking. */
  private locked<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(id) ?? Promise.resolve();
    const next = previous.then(work, work);
    const settled = next.catch(() => {}).finally(() => {
      if (this.locks.get(id) === settled) this.locks.delete(id);
    });
    this.locks.set(id, settled);
    return next;
  }
}
