import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { Db } from '../src/db.ts';
import { setup } from './helpers.ts';

test('nothing is written before the customer confirms, and one yes writes once', async () => {
  const t = setup();
  const { ndr, say } = await t.start();
  const [summary] = await say('tomorrow evening');
  expect(summary).toContain('23 December');
  expect(t.tms.applied).toHaveLength(0);
  const [done] = await say('yes');
  expect(done).toContain('booked');
  expect(t.tms.writesFor(ndr.awb, 'reattempt')).toEqual([expect.objectContaining({ body: expect.objectContaining({ date: '2026-12-23', slot: 'evening' }) })]);
});

test('two yes messages at the same moment book once', async () => {
  const t = setup();
  const { ndr, say } = await t.start();
  await say('tomorrow evening');
  await Promise.all([say('yes'), say('yes'), say('yes')]);
  expect(t.tms.writesFor(ndr.awb)).toHaveLength(1);
});

test('a change after booking goes to a person instead of booking twice', async () => {
  const t = setup();
  const { ndr, id, say } = await t.start();
  await say('tomorrow evening');
  await say('yes');
  const [reply] = await say('actually make it day after tomorrow morning');
  expect(reply).toContain('already booked');
  await say('yes');
  expect(t.tms.writesFor(ndr.awb)).toHaveLength(1);
  expect(t.conversations.get(id).needs_human).toBeTruthy();
});

test('TMS down: the customer is not told it is booked, and is told once it is', async () => {
  const t = setup();
  const { ndr, id, say } = await t.start();
  await say('tomorrow evening');
  // The check before the write works. The write is applied, its answer is lost, and the TMS goes away.
  t.tms.script = ['ok', 'lost-then-down'];
  const [reply] = await say('yes');
  expect(t.conversations.get(id).status).toBe('waiting_tms');
  expect(reply).toContain('not confirmed yet');
  expect(reply).not.toContain('Done');

  t.tms.down = false;
  t.later(20);
  await t.conversations.retryWrites();
  expect(t.conversations.get(id).status).toBe('resolved');
  expect(t.conversations.messages(id).at(-1)!.text).toContain('booked for');
  expect(t.tms.writesFor(ndr.awb)).toHaveLength(1);
});

test('a restart between the write and its answer resumes with the same key', async () => {
  const path = join(tmpdir(), `ndr-test-${process.pid}.db`);
  const first = setup({ db: new Db(path) });
  const { ndr, id, say } = await first.start();
  await say('tomorrow evening');
  await say('yes');
  first.db.run(`UPDATE writes SET status = 'pending', done_at = NULL`);
  first.db.close();

  const second = setup({ db: new Db(path), tms: first.tms });
  second.later(10);
  await second.conversations.retryWrites();
  expect(second.conversations.get(id).status).toBe('resolved');
  expect(first.tms.writesFor(ndr.awb)).toHaveLength(1);
  second.db.close();
  for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true });
});

test('a shipment the desk already booked is not booked again', async () => {
  const t = setup();
  const { ndr, id, say } = await t.start();
  await say('tomorrow evening');
  Object.assign(t.tms.shipments.get(ndr.awb)!, { status: 'REATTEMPT_SCHEDULED', next_attempt: { date: '2026-12-24', slot: 'morning' } });
  await say('yes');
  expect(t.tms.writesFor(ndr.awb)).toHaveLength(0);
  expect(t.conversations.get(id).needs_human).toContain('SHIPMENT_ALREADY');
});

test('STOP: one confirmation, then silence from everyone, on every parcel of that phone', async () => {
  const t = setup();
  const a = await t.start({ customer: { phone: '9000000001' } });
  const b = await t.start({ customer: { phone: '9000000001' } });
  expect(await a.say('STOP')).toHaveLength(1);
  expect(t.tms.shipments.get(a.ndr.awb)!.opted_out).toBe(true);
  expect(await a.say('hello? tomorrow evening')).toEqual([]);
  const sent = t.conversations.messages(b.id).length;
  t.later(500);
  await t.conversations.followUp();
  expect(t.conversations.messages(b.id)).toHaveLength(sent);
  await expect(t.conversations.sendAsHuman(a.id, 'hi')).rejects.toThrow('opted out');
  const c = await t.start({ customer: { phone: '9000000001' } });
  expect(t.conversations.messages(c.id)).toHaveLength(0);
});

test('STOP counts at once even if the TMS is down', async () => {
  const t = setup();
  const { id, ndr, say } = await t.start();
  t.tms.script = ['500', '500', 'ok'];
  expect(await say('Stop.')).toHaveLength(1);
  expect(t.conversations.get(id).status).toBe('opted_out');
  expect(t.tms.writesFor(ndr.awb, 'opt-out')).toHaveLength(1);
});

test('one reminder, then the desk, never a second reminder', async () => {
  const t = setup();
  const { id } = await t.start();
  t.later(31);
  await t.conversations.followUp();
  await t.conversations.followUp();
  expect(t.conversations.messages(id)).toHaveLength(2);
  t.later(61);
  await t.conversations.followUp();
  t.later(600);
  await t.conversations.followUp();
  expect(t.conversations.messages(id)).toHaveLength(2);
  expect(t.conversations.get(id)).toMatchObject({ status: 'no_reply', needs_human: 'No reply after one reminder' });
});

test('takeover silences the agent, STOP still works, release brings the agent back', async () => {
  const t = setup();
  const { id, say } = await t.start();
  await expect(t.conversations.sendAsHuman(id, 'hi')).rejects.toThrow('Take over');
  await t.conversations.takeOver(id, 'ops');
  expect(await say('tomorrow evening')).toEqual([]);
  await t.conversations.sendAsHuman(id, 'This is Fatima from the desk');
  await t.conversations.release(id, 'ops');
  expect(await say('tomorrow evening')).toHaveLength(1);
  await t.conversations.takeOver(id, 'ops');
  await say('STOP');
  expect(t.conversations.get(id).status).toBe('opted_out');
});

test('the desk is held to the same one-booking rule', async () => {
  const t = setup();
  const { id, ndr } = await t.start();
  const act = (date: string) => t.conversations.actAsHuman(id, { type: 'reattempt', date, slot: 'morning' }, 'ops');
  expect((await act('2026-12-23')).result).toBe('done');
  expect((await act('2026-12-24')).result).toBe('conflict');
  expect(t.tms.writesFor(ndr.awb)).toHaveLength(1);
});

test('Sunday, too far and unserved pincodes are caught before the TMS sees them', async () => {
  const t = setup();
  t.clock.now = new Date('2026-12-25T06:00:00Z'); // Friday: the day after tomorrow is Sunday
  const a = await t.start();
  expect((await a.say('parso shaam ko'))[0]).toContain('Sunday');
  expect((await a.say('next week'))[0]).toContain('3 din');
  const b = await t.start({ reason_code: 'ADDRESS_ISSUE' });
  expect((await b.say('Flat 1, Hill Road, near SBI, 999999'))[0]).toContain('999999');
  expect((await b.say('400021'))[0]).toContain('400021');
  await b.say('yes');
  expect(t.tms.shipments.get(b.ndr.awb)!.address.pincode).toBe('400021');
});

test('several changes in one go: address, then payment, then slot', async () => {
  const t = setup();
  const { ndr, say } = await t.start({ reason_code: 'COD_NOT_READY' });
  await say('Cash nahi hai, UPI link bhej do aur kal subah aana');
  const [reply] = await say('haan');
  expect(t.tms.writesFor(ndr.awb).map((w) => w.path)).toEqual(['payment-mode', 'reattempt']);
  expect(reply).toContain('https://pay.example/');
});

test('a brand without prepaid never offers or books it', async () => {
  const t = setup();
  const { ndr, say } = await t.start({ brand: 'Lenskart Lite', reason_code: 'COD_NOT_READY' });
  expect((await say('can I pay online?'))[0]).toContain('not available');
  await say('yes');
  expect(t.tms.writesFor(ndr.awb)).toHaveLength(0);
});

test('a customer left without an answer, for example by a restart, is put in front of the desk', async () => {
  const t = setup();
  const { id } = await t.start();
  t.later(1);
  t.db.run('UPDATE conversations SET last_in_at = ? WHERE id = ?', t.clock.now.toISOString(), id);
  await t.conversations.followUp();
  expect(t.conversations.get(id).needs_human).toBeNull();
  t.later(4);
  await t.conversations.followUp();
  expect(t.conversations.get(id).needs_human).toContain('did not answer');
});
