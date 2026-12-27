import type { BrandConfig } from '../brands.ts';
import { addDays, dateProblem, istDate, openDates } from '../time.ts';
import type { Action, ActionType, Address, Lang, NdrEvent, Slot, Understanding } from '../types.ts';
import { cityForPincode, mergeLine1, type AskedField } from './parse-address.ts';
import { say, type Reply } from './replies.ts';

/**
 * The conversation state machine. Pure: it reads a state and what the customer meant, and returns
 * what to say and what to write. It never calls the TMS, so every path can be tested in memory.
 *
 * Nothing is written before the customer has said yes to a summary of exactly that change.
 */
export interface AgentState {
  lang: Lang;
  /** Address field we just asked for, so that a bare "SBI ATM" can be understood. */
  asked: AskedField;
  /** The conversation is about fixing an address. */
  addressTopic: boolean;
  draft: {
    date?: string;
    slot?: Slot;
    prepaid?: boolean;
    address?: Partial<Address>;
    landmarkSkipped?: boolean;
  };
  /** Changes shown to the customer and waiting for their yes. */
  pending: Action[];
  /** Changes the TMS has accepted. */
  done: ActionType[];
  booked: { date: string; slot: Slot } | null;
  /** Messages in a row that got us nowhere. */
  misses: number;
  /** The question in our last message. Only decides which buttons the customer sees. */
  question?: Reply['key'] | null;
}

export interface EngineContext {
  ndr: NdrEvent;
  brand: BrandConfig;
  now: Date;
  /** Serviceability of the pincode in this message. Null when none was given or the TMS did not answer. */
  pincodeServiceable: boolean | null;
}

export type Close = 'polite' | 'opted_out';
export interface Decision {
  state: AgentState;
  replies: Reply[];
  actions: Action[];
  close?: Close;
  /** Why a person should look at this conversation. */
  needsHuman?: string;
}

const MAX_MISSES = 3;

export function newState(lang: Lang, ndr: NdrEvent): AgentState {
  return { lang, asked: null, addressTopic: ndr.reason_code === 'ADDRESS_ISSUE', draft: {}, pending: [], done: [], booked: null, misses: 0 };
}

export const itemName = (ndr: NdrEvent) => ndr.items.map((i) => i.name).join(', ') || 'your order';
/** What the courier said was wrong. The remark is free text and often says nothing about the address. */
const addressGap = (ndr: NdrEvent): 'house' | 'landmark' | 'pincode' | 'unknown' =>
  /pincode/i.test(ndr.courier_remark) ? 'pincode' : /landmark/i.test(ndr.courier_remark) ? 'landmark' : /house/i.test(ndr.courier_remark) ? 'house' : 'unknown';

/** The question that fits the reason the delivery failed. */
function reasonQuestion(ctx: EngineContext, opening: boolean): Reply[] {
  const { ndr, brand, now } = ctx;
  const prepaid = brand.allowedActions.includes('prepaid');
  const dates = openDates(now);
  switch (ndr.reason_code) {
    case 'CUSTOMER_NOT_REACHABLE':
      return [...(opening ? [say('whyNotReachable', {})] : []), say('askSlot', { dates })];
    case 'FUTURE_DELIVERY_REQUESTED':
      return [...(opening ? [say('whyLater', {})] : []), say('askSlot', { dates })];
    case 'ADDRESS_ISSUE':
      return [...(opening ? [say('whyAddress', { remark: addressGap(ndr) })] : []), say('askAddress', {})];
    case 'CUSTOMER_REFUSED':
      return [opening ? say('whyRefused', {}) : say('keepOrReturn', {})];
    case 'COD_NOT_READY':
      return [opening ? say('whyCash', { amount: ndr.cod_amount, prepaid }) : say('cashOptions', { prepaid })];
    default:
      return [say('askSlot', { dates })];
  }
}

export function openingReplies(ctx: EngineContext): Reply[] {
  const { ndr, brand } = ctx;
  return [
    say('greeting', { name: ndr.customer.name.split(' ')[0]!, brand: ndr.brand, item: itemName(ndr), formal: brand.tone === 'formal' }),
    ...reasonQuestion(ctx, true),
    say('anyLanguage', {}),
  ];
}

export function decide(previous: AgentState, u: Understanding, ctx: EngineContext): Decision {
  const state: AgentState = structuredClone(previous);
  state.lang = u.lang;
  const has = (...intents: Understanding['intents']) => intents.some((i) => u.intents.includes(i));
  const out = (replies: Reply[], extra: Partial<Decision> = {}): Decision => ({ state, replies, actions: [], ...extra });
  const progress = () => {
    state.misses = 0;
  };

  if (has('opt_out')) return out([], { actions: [{ type: 'opt_out' }], close: 'opted_out' });

  const newDetails = !!(u.date || u.slot || u.anySlot) || Object.keys(u.address).length > 0 || u.badPincode !== null;
  const actionable = newDetails || has('rto', 'prepaid', 'discount', 'address', 'want', 'human', 'wrong_person', 'already_delivered', 'no_cash');
  const agreed = u.yesNo === 'yes' && state.pending.length > 0;
  if (has('abuse') && !actionable && !agreed) {
    state.pending = [];
    return out([say('closePolitely', { contact: ctx.brand.opsContact })], { close: 'polite' });
  }

  const finished = state.done.includes('rto') || state.done.includes('reattempt');
  if (!finished || !newDetails) {
    if (has('already_delivered')) return out([say('delivered', {})], { needsHuman: 'Customer says it was already delivered or paid' });
    if (has('wrong_person')) return out([say('wrongPerson', {})], { needsHuman: 'Customer says this is the wrong person' });
    if (has('human') && !newDetails) return out([say('handoff', {})], { needsHuman: 'Customer asked for a person' });
  }

  if (finished) return afterOutcome(state, u, ctx, out);

  // A yes counts only when the message brings nothing new: "yes, but evening" is a change.
  const pendingRto = state.pending.some((a) => a.type === 'rto');
  if (state.pending.length > 0) {
    const wantsItAfterAll = pendingRto && (has('want', 'prepaid', 'address') || newDetails);
    const saysYes = u.yesNo === 'yes' && !newDetails && !has('rto', 'discount', 'prepaid', 'no_cash');
    if ((saysYes && !wantsItAfterAll) || (pendingRto && has('rto') && !newDetails && !has('discount'))) {
      const actions = state.pending;
      state.pending = [];
      state.asked = null;
      progress();
      return out([], { actions });
    }
    if (samePrepaidAgain(state, u)) return out(confirm(state, ctx));
    if (pendingRto && (u.yesNo === 'no' || wantsItAfterAll) && !has('rto')) {
      state.pending = [];
      progress();
      if (!newDetails && !has('prepaid', 'address', 'discount')) return out(nextQuestion(state, ctx, true));
    } else if (u.yesNo === 'no' && !newDetails && !actionable) {
      state.pending = [];
      progress();
      return out([say('askChange', {})]);
    }
  }

  const answers = answerQuestions(u, ctx, state);

  if (has('discount')) {
    // The refusal already offers both real options, so only repeat a summary if one is waiting.
    progress();
    mergeDetails(state, u, ctx);
    const next = newDetails ? nextStep(state, ctx, []) : state.pending.length > 0 && !pendingRto ? confirm(state, ctx) : [];
    if (!newDetails && pendingRto) state.pending = [];
    return out([say('noDiscount', {}), ...next]);
  }

  if (has('rto') && !newDetails) {
    progress();
    if (!ctx.brand.allowedActions.includes('rto')) return out([say('handoff', {})], { needsHuman: 'Customer wants to return, brand does not allow it here' });
    state.pending = [{ type: 'rto', reason: 'Customer does not want the order (confirmed on chat)' }];
    state.draft = {};
    state.asked = null;
    return out([...answers, ...confirm(state, ctx)]);
  }

  // "Yes" to "is it still 400013?", or "no landmark".
  if (state.asked === 'pincode' && u.yesNo === 'yes' && !newDetails) u = { ...u, address: { pincode: ctx.ndr.address.pincode } };
  const skipsLandmark = state.asked === 'landmark' && (u.noLandmark || (u.yesNo === 'no' && !newDetails));
  if (u.noLandmark || skipsLandmark) state.draft.landmarkSkipped = true;

  if (newDetails || has('prepaid', 'address') || u.noLandmark || skipsLandmark || Object.keys(u.address).length > 0) {
    progress();
    const problems = mergeDetails(state, u, ctx);
    if (has('address')) state.draft.address ??= {};
    if (has('prepaid')) {
      if (ctx.brand.allowedActions.includes('prepaid')) state.draft.prepaid = true;
      else problems.push(say('prepaidUnavailable', {}));
    }
    return out([...answers, ...nextStep(state, ctx, problems)]);
  }

  if (has('no_cash')) {
    progress();
    return out([...answers, say('cashOptions', { prepaid: ctx.brand.allowedActions.includes('prepaid') })]);
  }
  if (answers.length > 0) return out([...answers, ...currentQuestion(state, ctx)]);

  // A bare yes or no answers the opening question.
  if (u.yesNo || has('want')) {
    progress();
    return bareAnswer(state, u, ctx, out);
  }

  state.misses += 1;
  if (state.misses >= MAX_MISSES) {
    state.misses = 0;
    return out([say('handoff', {})], { needsHuman: 'Agent could not understand the customer' });
  }
  return out([say(has('offtopic') ? 'redirect' : 'unclear', {}), ...currentQuestion(state, ctx)]);
}

type Out = (replies: Reply[], extra?: Partial<Decision>) => Decision;

/** Asking to pay online while that very change is waiting for a yes: ask again rather than guess. */
const samePrepaidAgain = (state: AgentState, u: Understanding) =>
  state.pending.length === 1 && state.pending[0]!.type === 'prepaid' && u.intents.includes('prepaid') && !u.date && !u.slot && u.yesNo !== 'yes';

function bareAnswer(state: AgentState, u: Understanding, ctx: EngineContext, out: Out): Decision {
  const yes = u.yesNo !== 'no' || u.intents.includes('want');
  const started = Object.keys(state.draft).length > 0 || state.done.length > 0;
  if (yes) {
    if (!started && ctx.ndr.reason_code === 'COD_NOT_READY' && u.yesNo === 'yes' && ctx.brand.allowedActions.includes('prepaid')) {
      state.draft.prepaid = true;
      return out(nextStep(state, ctx, []));
    }
    if (!started && ctx.ndr.reason_code === 'ADDRESS_ISSUE' && u.yesNo === 'yes' && !u.intents.includes('want')) {
      // "The address is correct": the courier still could not find it, so a landmark is what helps.
      state.draft.address = {};
      state.asked = 'landmark';
      return out([say('askLandmark', {})]);
    }
    return out(nextQuestion(state, ctx, true));
  }
  if (state.done.length > 0) return out([say('thanks', {})]);
  if (!started && ctx.ndr.reason_code === 'CUSTOMER_REFUSED') {
    state.pending = [{ type: 'rto', reason: 'Customer does not want the order (confirmed on chat)' }];
    return out(confirm(state, ctx));
  }
  return out([say('keepOrReturn', {})]);
}

/** After a re-attempt or a return is in the TMS. Booking twice gets couriers penalised, so changes go to a person. */
function afterOutcome(state: AgentState, u: Understanding, ctx: EngineContext, out: Out): Decision {
  const has = (...intents: Understanding['intents']) => intents.some((i) => u.intents.includes(i));
  const answers = answerQuestions(u, ctx, state);

  if (state.done.includes('rto')) {
    if (u.date || u.slot || has('want', 'prepaid', 'address')) return out([say('rtoChange', {})], { needsHuman: 'Customer wants the order after confirming the return' });
    if (has('discount')) return out([say('noDiscount', {})]);
    return out(answers.length ? answers : has('offtopic') ? [say('redirect', {})] : [say('thanks', {})]);
  }

  const booked = state.booked!;
  if (state.pending.length > 0 && u.yesNo === 'yes' && !u.date && !u.slot) {
    const actions = state.pending;
    state.pending = [];
    return out([], { actions });
  }
  const changesSlot = (u.date && u.date !== booked.date) || (u.slot && u.slot !== booked.slot);
  if (changesSlot || has('rto')) return out([say('bookedChange', booked)], { needsHuman: has('rto') ? 'Customer wants to cancel after booking' : 'Customer wants a different slot after booking' });

  // Address and payment changes do not create a second courier run.
  const addressGiven = Object.keys(u.address).length > 0 || u.badPincode !== null || has('address') || state.asked !== null;
  if (addressGiven || (has('prepaid') && ctx.brand.allowedActions.includes('prepaid') && !state.done.includes('prepaid'))) {
    if (state.asked === 'landmark' && (u.noLandmark || u.yesNo === 'no')) state.draft.landmarkSkipped = true;
    const details = state.asked === 'pincode' && u.yesNo === 'yes' ? { ...u, address: { pincode: ctx.ndr.address.pincode } } : u;
    const problems = mergeDetails(state, { ...details, date: null, slot: null, anySlot: false }, ctx);
    if (has('address')) state.draft.address ??= {};
    if (has('prepaid')) state.draft.prepaid = true;
    return out(nextStep(state, ctx, problems));
  }
  if (has('discount')) return out([say('noDiscount', {}), say('alreadyBooked', booked)]);
  if (answers.length) return out([...answers, say('alreadyBooked', booked)]);
  if (u.date || u.slot || has('want')) return out([say('alreadyBooked', booked)]);
  if (has('offtopic')) return out([say('redirect', {})]);
  return out(u.yesNo === 'yes' || u.intents.length === 0 ? [say('thanks', {})] : [say('alreadyBooked', booked)]);
}

/** Copies what the customer gave into the draft. Returns what was wrong with it. */
function mergeDetails(state: AgentState, u: Understanding, ctx: EngineContext): Reply[] {
  const problems: Reply[] = [];
  const { draft } = state;

  // A date and slot that were already confirmed-to-be-shown come back into the draft when edited.
  for (const a of state.pending) {
    if (a.type === 'reattempt') Object.assign(draft, { date: draft.date ?? a.date, slot: draft.slot ?? a.slot });
    if (a.type === 'prepaid') draft.prepaid = true;
  }

  if (u.slot) draft.slot = u.slot;
  if (u.anySlot && !u.slot) draft.slot ??= 'morning';
  if (u.date) draft.date = u.date;
  if (u.anySlot && !u.date && !draft.date && !u.slot) draft.date = openDates(ctx.now)[0];
  if (draft.date && (u.date || u.slot)) {
    const problem = dateProblem(draft.date, draft.slot ?? null, ctx.now);
    if (problem) {
      problems.push(say(({ sunday: 'sunday', too_far: 'tooFar', past: 'past', slot_passed: 'slotPassed' } as const)[problem], {}));
      if (problem === 'slot_passed') delete draft.slot;
      delete draft.date;
    }
  }

  if (Object.keys(u.address).length > 0 || u.badPincode !== null) {
    const given = { ...u.address };
    // "No, the flat is B-71" corrects the number in the address we just read back.
    if (given.line1 && draft.address?.line1) given.line1 = mergeLine1(given.line1, draft.address.line1);
    draft.address = { ...draft.address, ...given };
    if (u.address.landmark) draft.landmarkSkipped = false;
    if (u.badPincode !== null) {
      delete draft.address.pincode;
      problems.push(say('badPincode', { given: u.badPincode }));
    } else if (u.address.pincode && ctx.pincodeServiceable === false) {
      delete draft.address.pincode;
      problems.push(say('notServiceable', { given: u.address.pincode }));
    }
  }
  return problems;
}

/** Asks for the next missing piece, or shows the summary when everything is there. */
function nextStep(state: AgentState, ctx: EngineContext, problems: Reply[]): Reply[] {
  const { draft } = state;
  state.pending = [];
  state.asked = null;
  const ask = (field: AskedField, ...replies: Reply[]) => {
    state.asked = field;
    return [...problems, ...replies];
  };

  const actions: Action[] = [];
  if (draft.address) {
    state.addressTopic = true;
    const a = draft.address;
    const old = ctx.ndr.address;
    if (problems.some((p) => p.key === 'badPincode' || p.key === 'notServiceable')) return ask('pincode');
    if (!a.line1 && !a.landmark && !a.pincode) return ask('line1', say('askAddress', {}));
    // A landmark or pincode alone corrects the address we have, unless its house number is what was missing.
    if (!a.line1 && ctx.ndr.reason_code === 'ADDRESS_ISSUE' && addressGap(ctx.ndr) === 'house') return ask('line1', say('askHouse', {}));
    if (!a.pincode && (a.line1 || addressGap(ctx.ndr) === 'pincode')) return ask('pincode', say('askPincode', { current: old.pincode }));
    if (!a.landmark && !draft.landmarkSkipped && (a.line1 || !old.landmark)) return ask('landmark', say('askLandmark', {}));
    const pincode = a.pincode ?? old.pincode;
    actions.push({
      type: 'address',
      line1: a.line1 ? mergeLine1(a.line1, old.line1) : old.line1,
      landmark: a.landmark ?? '',
      city: a.city ?? cityForPincode(pincode) ?? old.city,
      pincode,
    });
  }
  if (draft.prepaid) actions.push({ type: 'prepaid' });

  const dates = openDates(ctx.now);
  if (draft.date && draft.slot) actions.push({ type: 'reattempt', date: draft.date, slot: draft.slot });
  else if (draft.date) return ask(null, say('askTime', { date: draft.date }));
  else if (draft.slot) return ask(null, say('askDay', { slot: draft.slot, dates }));
  else if (actions.length === 0) return ask(null, say('askSlot', { dates }));
  else if (problems.length > 0) return ask(null, say('askSlot', { dates }));

  state.pending = actions;
  return [...problems, ...confirm(state, ctx)];
}

function confirm(state: AgentState, ctx: EngineContext): Reply[] {
  const rto = state.pending.find((a) => a.type === 'rto');
  if (rto) return [say('confirmRto', { item: itemName(ctx.ndr) })];
  const lines = state.pending.flatMap((a): Reply[] => {
    if (a.type === 'address') return [say('confirmAddress', { address: a })];
    if (a.type === 'prepaid') return [say('confirmPrepaid', { amount: ctx.ndr.cod_amount })];
    if (a.type === 'reattempt') return [say('confirmReattempt', a)];
    return [];
  });
  return [say('confirmIntro', {}), ...lines, say('confirmOutro', {})];
}

function nextQuestion(state: AgentState, ctx: EngineContext, wanted: boolean): Reply[] {
  if (Object.keys(state.draft).length > 0) return nextStep(state, ctx, []);
  if (ctx.ndr.reason_code === 'ADDRESS_ISSUE' && !state.done.includes('address')) {
    state.asked = 'line1';
    return [say('askAddress', {})];
  }
  return wanted || state.done.length > 0 ? [say('askSlot', { dates: openDates(ctx.now) })] : reasonQuestion(ctx, false);
}

/** Whatever the customer still has to answer, asked again. */
function currentQuestion(state: AgentState, ctx: EngineContext): Reply[] {
  if (state.pending.length > 0) return confirm(state, ctx);
  if (state.asked === 'pincode') return [say('askPincode', { current: ctx.ndr.address.pincode })];
  if (state.asked === 'landmark') return [say('askLandmark', {})];
  if (Object.keys(state.draft).length > 0) return nextStep(state, ctx, []);
  if (state.done.length > 0) return [say('slotAfterFix', { dates: openDates(ctx.now) })];
  return reasonQuestion(ctx, false);
}

function answerQuestions(u: Understanding, ctx: EngineContext, state: AgentState): Reply[] {
  const { ndr } = ctx;
  const answers: Reply[] = [];
  if (u.intents.includes('ask_identity') || u.intents.includes('greeting')) answers.push(say('identity', { brand: ndr.brand }));
  if (u.intents.includes('ask_item')) answers.push(say('item', { item: itemName(ndr), brand: ndr.brand }));
  if (u.intents.includes('ask_amount')) answers.push(say('amount', { amount: ndr.cod_amount, paidOnline: state.done.includes('prepaid') }));
  if (u.intents.includes('ask_status') && !state.booked) answers.push(say('status', { reason: ndr.reason_code }));
  return answers;
}

/** What happened to one action when it was sent to the TMS. */
export interface ActionResult {
  action: Action;
  result: 'done' | 'waiting' | 'rejected' | 'conflict';
  code?: string;
  paymentLink?: string | null;
}

/** Turns TMS results into the next state and message. Only a real success is reported as one. */
export function report(previous: AgentState, results: ActionResult[], ctx: EngineContext): Omit<Decision, 'actions'> {
  const state = structuredClone(previous);
  const replies: Reply[] = [];
  let needsHuman: string | undefined;

  for (const { action, result, code, paymentLink } of results) {
    if (result === 'done') {
      if (!state.done.includes(action.type)) state.done.push(action.type);
      if (action.type === 'address') {
        delete state.draft.address;
        delete state.draft.landmarkSkipped;
        state.addressTopic = false;
        replies.push(say('addressSaved', { pincode: action.pincode }));
      } else if (action.type === 'prepaid') {
        delete state.draft.prepaid;
        replies.push(say('prepaidDone', { link: paymentLink ?? null }));
      } else if (action.type === 'reattempt') {
        delete state.draft.date;
        delete state.draft.slot;
        state.booked = { date: action.date, slot: action.slot };
        replies.push(say('booked', state.booked));
      } else if (action.type === 'rto') {
        state.draft = {};
        replies.push(say('rtoDone', {}));
      } else {
        replies.push(say('optOut', {}));
      }
    } else if (result === 'rejected' && code === 'NOT_SERVICEABLE' && action.type === 'address') {
      state.draft.address = { ...action };
      delete state.draft.address.pincode;
      delete (state.draft.address as Partial<Action>).type;
      state.asked = 'pincode';
      state.addressTopic = true;
      return { state, replies: [...replies, say('notServiceable', { given: action.pincode })] };
    } else if (result === 'rejected' && (code === 'SUNDAY' || code === 'BAD_DATE')) {
      delete state.draft.date;
      return { state, replies: [...replies, say(code === 'SUNDAY' ? 'sunday' : 'tooFar', {}), say('askSlot', { dates: openDates(ctx.now) })] };
    } else if (result === 'waiting') {
      if (!replies.some((r) => r.key === 'saving')) replies.push(say('saving', {}));
    } else {
      needsHuman = `TMS did not accept ${action.type}: ${code ?? result}`;
      replies.push(say('handoff', {}));
    }
  }

  const allDone = results.every((r) => r.result === 'done');
  const deliverable = allDone && !state.done.includes('rto') && !state.done.includes('opt_out');
  if (deliverable && !state.booked) replies.push(say('slotAfterFix', { dates: openDates(ctx.now) }));
  return { state, replies, needsHuman };
}

/** Used by tests and the eval to turn "tomorrow" into a date. */
export const dayOffset = (now: Date, offset: number) => addDays(istDate(now), offset);
