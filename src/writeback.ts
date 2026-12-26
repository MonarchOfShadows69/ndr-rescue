import { createHash } from 'node:crypto';
import type { ActionResult } from './agent/engine.ts';
import type { ConversationRow, Db, WriteRow } from './db.ts';
import { istDate } from './time.ts';
import { TmsRejected, TmsUnavailable, type TmsClient } from './tms/client.ts';
import type { Action, Shipment } from './types.ts';

/** How long a customer waits for an answer before we say "not confirmed yet" and retry in the background. */
export const DEADLINES = { writeMs: 40_000, readMs: 10_000 };
const MAX_RETRY_MINUTES = 15;

/**
 * One key per NDR for everything that can happen only once. A second re-attempt for the same NDR is
 * therefore impossible: the TMS would replay the first answer. Addresses may be corrected twice, so
 * their key includes the content.
 */
export function idempotencyKey(ndrId: string, action: Action): string {
  const base = `ndr-rescue:${ndrId}:${action.type}`;
  if (action.type !== 'address') return base;
  const { line1, landmark, city, pincode } = action;
  return `${base}:${createHash('sha256').update(JSON.stringify([line1, landmark, city, pincode])).digest('hex').slice(0, 16)}`;
}

/** Whether the shipment already looks the way the action would leave it. */
export function isApplied(action: Action, s: Shipment): boolean {
  switch (action.type) {
    case 'reattempt':
      return s.status === 'REATTEMPT_SCHEDULED' && s.next_attempt?.date === action.date && s.next_attempt.slot === action.slot;
    case 'address':
      return s.address.line1 === action.line1 && s.address.pincode === action.pincode && (s.address.landmark ?? '') === action.landmark;
    case 'prepaid':
      return s.payment_mode.startsWith('PREPAID');
    case 'rto':
      return s.status === 'RTO_CONFIRMED';
    case 'opt_out':
      return s.opted_out;
  }
}

export class Writeback {
  private db: Db;
  private now: () => Date;
  private deadlines: typeof DEADLINES;
  constructor(db: Db, now: () => Date, deadlines = DEADLINES) {
    this.deadlines = deadlines;
    this.db = db;
    this.now = now;
  }

  /** Records the action, then sends it. Call with the conversation locked. */
  async perform(conv: ConversationRow, action: Action, tms: TmsClient): Promise<ActionResult> {
    const key = idempotencyKey(conv.ndr_id, action);
    let row = this.db.get<WriteRow>('SELECT * FROM writes WHERE tenant_id = ? AND idempotency_key = ?', conv.tenant_id, key);

    if (row?.status === 'done') return { action, result: row.action === JSON.stringify(action) ? 'done' : 'conflict', code: 'ALREADY_DONE' };
    // The earlier request may have reached the TMS. Changing it now could tell the customer the wrong slot.
    if (row?.status === 'pending' && row.action !== JSON.stringify(action)) return { action, result: 'conflict', code: 'EARLIER_REQUEST_PENDING' };

    if (action.type === 'reattempt' || action.type === 'rto') {
      const blocked = this.db.get(
        `SELECT 1 FROM writes WHERE tenant_id = ? AND idempotency_key = ? AND status IN ('pending', 'done')`,
        conv.tenant_id,
        `ndr-rescue:${conv.ndr_id}:${action.type === 'rto' ? 'reattempt' : 'rto'}`,
      );
      if (blocked) return { action, result: 'conflict', code: 'OTHER_OUTCOME_EXISTS' };
      if (!row || row.status === 'rejected') {
        const conflict = await this.checkShipment(conv, action, tms);
        if (conflict) return conflict;
      }
    }

    if (!row) {
      this.db.insert('writes', {
        conversation_id: conv.id, tenant_id: conv.tenant_id, idempotency_key: key, type: action.type,
        action: JSON.stringify(action), status: 'pending', created_at: this.now().toISOString(),
      });
      row = this.db.get<WriteRow>('SELECT * FROM writes WHERE tenant_id = ? AND idempotency_key = ?', conv.tenant_id, key)!;
    } else {
      // Rejected earlier means it was never applied, so the same key can carry the corrected request.
      this.db.update('writes', row.id, { action: JSON.stringify(action), status: 'pending', code: null, conversation_id: conv.id });
      row = { ...row, action: JSON.stringify(action), status: 'pending' };
    }
    return this.send(conv, row, tms);
  }

  /** Someone at the desk, or another tool, may have acted on this shipment since the NDR was read. */
  private async checkShipment(conv: ConversationRow, action: Action, tms: TmsClient): Promise<ActionResult | null> {
    try {
      const shipment = await tms.getShipment(conv.awb, 'write', this.deadlines.readMs);
      if (shipment.status === 'REATTEMPT_SCHEDULED' || shipment.status === 'RTO_CONFIRMED') {
        return isApplied(action, shipment) ? null : { action, result: 'conflict', code: `SHIPMENT_ALREADY_${shipment.status}` };
      }
    } catch (e) {
      if (e instanceof TmsRejected) return { action, result: 'rejected', code: e.code };
      // TMS is struggling: go on, the write itself retries and is safe to repeat.
    }
    return null;
  }

  async send(conv: ConversationRow, row: WriteRow, tms: TmsClient): Promise<ActionResult> {
    const action = JSON.parse(row.action) as Action;
    const finish = (status: WriteRow['status'], code: string | null) =>
      this.db.update('writes', row.id, { status, code, tries: row.tries + 1, done_at: status === 'done' ? this.now().toISOString() : null, next_try_at: null });

    if (action.type === 'reattempt' && row.tries > 0 && action.date < istDate(this.now())) {
      finish('rejected', 'DATE_PASSED');
      return { action, result: 'rejected', code: 'DATE_PASSED' };
    }
    try {
      const shipment = await tms.write(conv.awb, action, row.idempotency_key, this.deadlines.writeMs);
      if (action.type === 'reattempt' && !isApplied(action, shipment)) {
        // The TMS replayed an older booking made with this key. Report it, never pretend.
        finish('rejected', 'REPLAYED_OTHER_BOOKING');
        return { action, result: 'conflict', code: 'REPLAYED_OTHER_BOOKING' };
      }
      finish('done', null);
      return { action, result: 'done', paymentLink: shipment.payment_link };
    } catch (e) {
      if (e instanceof TmsRejected) {
        finish('rejected', e.code);
        return { action, result: 'rejected', code: e.code };
      }
      if (!(e instanceof TmsUnavailable)) throw e;
    }

    // Every retry failed to get an answer. The write may still have gone through, so look.
    try {
      const shipment = await tms.getShipment(conv.awb, 'write', this.deadlines.readMs);
      if (isApplied(action, shipment)) {
        finish('done', null);
        return { action, result: 'done', paymentLink: shipment.payment_link };
      }
    } catch {
      // Still down. The background worker takes over.
    }
    const waitMinutes = Math.min(2 ** row.tries / 2, MAX_RETRY_MINUTES);
    this.db.update('writes', row.id, { tries: row.tries + 1, code: 'NO_ANSWER', next_try_at: new Date(this.now().getTime() + waitMinutes * 60_000).toISOString() });
    return { action, result: 'waiting', code: 'NO_ANSWER' };
  }

  due(): WriteRow[] {
    // A row with no next_try_at was interrupted mid-send, for example by a restart.
    const stale = new Date(this.now().getTime() - 5 * 60_000).toISOString();
    return this.db.all<WriteRow>(
      `SELECT * FROM writes WHERE status = 'pending' AND (next_try_at <= ? OR (next_try_at IS NULL AND created_at <= ?)) ORDER BY id LIMIT 20`,
      this.now().toISOString(),
      stale,
    );
  }
}
