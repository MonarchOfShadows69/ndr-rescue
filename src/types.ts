export type Lang = 'en' | 'hinglish' | 'hi' | 'ta';
export type Slot = 'morning' | 'afternoon' | 'evening';
export type Reason =
  | 'CUSTOMER_NOT_REACHABLE'
  | 'ADDRESS_ISSUE'
  | 'FUTURE_DELIVERY_REQUESTED'
  | 'CUSTOMER_REFUSED'
  | 'COD_NOT_READY';

export interface Address {
  line1: string;
  landmark: string;
  city: string;
  pincode: string;
}

/** One change the agent wants to make in the TMS. */
export type Action =
  | { type: 'reattempt'; date: string; slot: Slot }
  | ({ type: 'address' } & Address)
  | { type: 'prepaid' }
  | { type: 'rto'; reason: string }
  | { type: 'opt_out' };
export type ActionType = Action['type'];

export interface NdrEvent {
  ndr_id: string;
  awb: string;
  brand: string;
  reason_code: Reason;
  courier_remark: string;
  attempt_no: number;
  attempted_at: string;
  payment_mode: string;
  cod_amount: number;
  customer: { name: string; phone: string; preferred_language: string | null };
  address: { line1: string; landmark?: string | null; city: string; pincode: string };
  items: { sku: string; name: string; qty: number }[];
  status?: string;
}

export interface Shipment {
  awb: string;
  status: string;
  next_attempt: { date: string; slot: Slot } | null;
  address: { line1: string; landmark?: string | null; city: string; pincode: string };
  payment_mode: string;
  payment_link?: string | null;
  opted_out: boolean;
  timeline?: { at: string; event: string; detail: string }[];
}

export type Intent =
  | 'want'
  | 'reattempt'
  | 'address'
  | 'prepaid'
  | 'no_cash'
  | 'rto'
  | 'opt_out'
  | 'abuse'
  | 'offtopic'
  | 'discount'
  | 'human'
  | 'wrong_person'
  | 'already_delivered'
  | 'ask_status'
  | 'ask_item'
  | 'ask_amount'
  | 'ask_identity'
  | 'greeting';

/** What one customer message means. Built by rules, sometimes refined by an LLM. */
export interface Understanding {
  intents: Intent[];
  yesNo: 'yes' | 'no' | null;
  date: string | null;
  slot: Slot | null;
  anySlot: boolean;
  address: Partial<Address>;
  badPincode: string | null;
  noLandmark: boolean;
  lang: Lang;
  /** False when the rules saw something they may have misread, so an LLM should look. */
  confident: boolean;
  source: 'rules' | 'llm';
}
