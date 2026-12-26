# Discovery note: NDR rescue pilot

Client: Dellivery. Sponsor: Ritu Malhotra, Head of Last-Mile Operations. Sources: client brief, kick-off call, 2,000 NDR events, and tests against the TMS sandbox.

## Users

| Who | What they need |
|---|---|
| Customers | A quick way to say when, where or how to deliver, in their own language. North: often Hinglish. Tamil Nadu: Tamil. Older customers in UP and Bihar: Hindi script. |
| NDR desk (40 people, led by Fatima) | See every conversation, take over any of them, and get only the cases that need a person. |
| Ritu, ops head | How many were rescued, and what one rescue costs. |
| Karan, TMS | Nobody overloads the TMS or books a courier twice. |
| Legal, brands, finance | No personal data at AI vendors, STOP respected, no promises, under ₹10 per rescue. |

## Today

A delivery fails, the TMS records an NDR, the desk copies it to a spreadsheet and phones the customer. They reach about 35%, mostly after the parcel is already marked for return. A return costs the brand ₹150 to ₹200.

What the 2,000 events show:

| Reason | Share | Can chat fix it? |
|---|---|---|
| Not reachable | 38% | Yes: a new slot |
| Address issue | 23% | Yes: house number, landmark, pincode |
| Later delivery asked | 14% | Yes: a new slot |
| Refused | 13% | Partly: some want it after all, the rest are returned faster |
| Cash not ready | 12% | Yes: prepaid or a new slot |

About half are already on their second attempt, and 31% have no preferred language on record, so the agent has to pick up the language from the reply.

## Success metrics

| Metric | Today | Target, week 4 | Source |
|---|---|---|---|
| RTO rate, pilot brands | 31% | below 24% | Dellivery's delivery reports |
| Re-attempt success | not given, measure in week 1 | above 70% | Dellivery's delivery reports |
| Median time to resolve | not given | under 2 hours | Our console |
| Failed attempt to first message | after RTO marking, mostly | under 30 minutes | Our data |
| Customers who reply | 35% reached by phone | above 50% (our proposal) | Our console |
| Cost per rescued shipment | not known | below ₹10 | Our console |
| Double bookings, messages after STOP | has happened | 0 | TMS timeline |

"Rescued" in our console means the TMS accepted a fix and the parcel was not returned. That is an early signal. **It is not proof of delivery**, which the TMS sandbox does not report. We ask for a control group: 10% of NDRs stay with the phone process, otherwise a drop in RTO could come from anything.

## Scope

**In:** NDR intake, chat in four languages, new slot, corrected address with pincode check, prepaid switch, return on confirmation, one reminder, STOP, handover to the desk, console, metrics, settings per brand.

**Out, and why**

| Not in the pilot | Reason |
|---|---|
| Real WhatsApp sending | Needs a business account and approved templates, which take longer than 5 days. The web chat stands in for it. |
| Changing a slot after booking | A second booking is what got couriers penalised. The desk handles these. |
| Refunds, discounts, complaints | Nobody may promise them. The agent says no and offers delivery or return. |
| Voice calls | Worth testing on people who do not reply, once chat numbers are known. |

## What we learned about the TMS

- The same idempotency key with a *different* slot returns the old booking with status 200. We compare the answer with what we asked for.
- It accepts a second re-attempt, and even one after a return, if the key is new. So the guard has to be ours.
- New NDRs appear on the last page, and the list shrinks as tickets close. We read it backwards.
- 30 requests a minute is the real limit on scale: opening 2,000 conversations takes over 3 hours. **A higher limit is our first request to Karan.**

## Risks

| Risk | What we do |
|---|---|
| Wrong reschedule | Nothing is written before the customer confirms a summary. Every step is on the timeline. |
| TMS down or answer lost | Same key on every retry, then a check of the shipment, then background retries. The customer hears "not confirmed yet" until it is true. |
| Personal data at an AI vendor | Messages that may hold an address are never sent. Phones, names and numbers are masked. Every prompt is stored for audit. |
| The agent misunderstands | It asks again, and after three misses hands over to the desk. |
| Customers take it for fraud | It says who it is and never asks for an OTP or card number. |

## Open questions for Dellivery

1. Does STOP cover one parcel or every parcel for that phone? We assume every parcel.
2. Does an address fix alone put the parcel on the next run, or is a slot needed too? We ask for a slot as well.
3. May we message at night? NDRs arrive at all hours, and the pilot has no quiet hours yet.
