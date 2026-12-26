import type { Slot } from './types.ts';

/** All delivery dates are IST calendar dates, written YYYY-MM-DD. */
const IST_OFFSET_MS = 5.5 * 3600_000;

export const istDate = (now: Date) => new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
export const istHour = (now: Date) => new Date(now.getTime() + IST_OFFSET_MS).getUTCHours();

export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();

/** Last IST hour at which a same-day slot can still be booked. */
const SAME_DAY_CUTOFF: Record<Slot, number> = { morning: 10, afternoon: 14, evening: 18 };
export const SLOTS: Slot[] = ['morning', 'afternoon', 'evening'];
const MAX_DAYS_AHEAD = 3;

export type DateProblem = 'past' | 'too_far' | 'sunday' | 'slot_passed';

/** The TMS rules: today to 3 days ahead, never Sunday. Plus ours: no slot that is already over. */
export function dateProblem(date: string, slot: Slot | null, now: Date): DateProblem | null {
  const today = istDate(now);
  if (date < today) return 'past';
  if (date > addDays(today, MAX_DAYS_AHEAD)) return 'too_far';
  if (weekday(date) === 0) return 'sunday';
  if (date === today) {
    const hour = istHour(now);
    if (slot ? hour >= SAME_DAY_CUTOFF[slot] : SLOTS.every((s) => hour >= SAME_DAY_CUTOFF[s])) return 'slot_passed';
  }
  return null;
}

/** Dates we can offer, soonest first. Skips today, which is only used if the customer asks for it. */
export function openDates(now: Date): string[] {
  const today = istDate(now);
  return [1, 2, 3].map((n) => addDays(today, n)).filter((d) => weekday(d) !== 0);
}
