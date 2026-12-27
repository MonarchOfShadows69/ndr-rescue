# Architecture

One Node process, one SQLite file, one Docker container.

```mermaid
flowchart LR
  TMS[(Dellivery TMS)]
  subgraph app[ndr-rescue container]
    Sync[Sync: poll + webhook] --> Q[(SQLite)]
    Q --> Conv[Conversations<br/>one lock per chat]
    Conv --> Und[Understand<br/>rules, then LLM if unsure]
    Und --> Eng[Engine<br/>pure state machine]
    Eng --> Rep[Reply templates<br/>en, hinglish, hi, ta]
    Eng --> Out[Write-back outbox]
    Conv --> SSE[Live updates]
  end
  TMS -- NDR events --> Sync
  Out -- idempotent writes --> TMS
  Rep --> Chat[Customer web chat]
  Chat --> Conv
  SSE --> Console[Ops console]
  Console -- takeover, outcomes --> Conv
  Und -. masked text only .-> LLM[OpenRouter, Claude, OpenAI or Gemini]
```

## One customer message, step by step

1. `conversations.ts` stores the message, then takes the lock for this chat. A second copy with the same client id is dropped, so the browser can safely send again after a lost connection.
2. `agent/understand.ts` reads it with rules. If they are unsure and the text is safe to send, the LLM reads it too.
3. `agent/engine.ts` gets the state and the meaning, and returns replies and actions. It does no I/O.
4. If there are actions, `writeback.ts` records each one in the `writes` table and sends it to the TMS.
5. `report()` in the engine turns the TMS results into the reply. Only a real success is called one.

## Where to look

| File | Job |
|---|---|
| `src/tms/client.ts`, `limiter.ts` | Retries, backoff, 429, pagination, priorities within 30 requests a minute |
| `src/writeback.ts` | Idempotency keys, outbox, checking the shipment after a lost answer |
| `src/agent/rules.ts`, `parse-when.ts`, `parse-address.ts`, `language.ts` | Reading messages without an LLM |
| `src/agent/engine.ts` | What to ask, when to confirm, what to write |
| `src/agent/replies.ts` | Every sentence a customer can receive |
| `src/agent/pii.ts` | What may leave for an LLM |
| `src/agent/quick-replies.ts` | The buttons under the last question |
| `src/agent/llm/` | The providers, and `breaker.ts`, which stops asking one that fails |
| `web/src/Messages.tsx` | Bubbles, ticks and the message box, shared by the customer chat and the console |
| `src/sync.ts` | Polling, webhook, outreach pace |
| `src/routes/` | Test hooks, customer chat, console API |
| `config/brands.json` | Tone, languages and allowed actions per brand |

## Data model

| Table | Holds |
|---|---|
| `tenants` | TMS keys. One rate limiter per key. |
| `conversations` | One per NDR: the event, agent state, status, outcome, who has it |
| `messages` | Chat, by customer, agent or human |
| `events` | Our timeline. The console merges it with the TMS timeline. |
| `writes` | Outbox. `UNIQUE (tenant_id, idempotency_key)` |
| `opt_outs` | Who must not be messaged |
| `llm_calls` | Masked prompt, tokens, cost, time |

Status: `queued`, `active`, then `waiting_tms`, `resolved`, `closed`, `no_reply` or `opted_out`. `needs_human` and `human_active` are separate flags.

## Never booking twice

Five layers, because this is the mistake that costs couriers money:

1. The customer confirms a summary first, and one lock per chat means two quick "yes" messages run one after the other.
2. The key is fixed per NDR: `ndr-rescue:{ndr_id}:reattempt`. A second booking for the same NDR has no key to use.
3. The row in `writes` exists before the request is sent, so a crash resumes with the same key.
4. Before booking, the shipment is read. If the desk already booked it, nothing is sent.
5. After booking, the answer is compared with the request, because the TMS replays old answers without a warning.

When every retry goes unanswered, the shipment is read to see if the write went through. If that fails too, the customer is told it is not confirmed yet and a background job goes on with the same key.

## Trade-offs

| Choice | Why | What it costs |
|---|---|---|
| Rules first, LLM second | Most messages are short and clear. Rules are free, instant, and work when the LLM is down. | Pattern lists to maintain. New slang needs the LLM or a new pattern. |
| LLM only classifies, replies are templates | It cannot promise a discount or write to the TMS, whatever a customer types. | Replies sound less personal. |
| Addresses never go to the LLM | Street names cannot be masked reliably. | Unusual address formats take an extra question. |
| 6 seconds for the LLM, no retries | A customer is waiting. After three failures in a row, or a refused key, it is not asked for a while. | Some unclear messages get the rules' reading, which may repeat the question. |
| Buttons send plain text | They take the same path as typed messages, so there is one way in to test. | The wording must stay readable by the rules. A test presses every button. |
| Fixed key per NDR | Double booking is impossible, not just unlikely. | A change after booking needs the desk. |
| SQLite in one process | Nothing else to run, one file to back up. | One instance only. For more, move to Postgres and turn the in-memory lock into a row lock. |
| Built-in `node:sqlite` | No native module to compile. | Node still marks it experimental. |
| Polling first, webhook as a hint | The webhook drops events and is not signed, so its content is only used to know which shipment to read. | Up to a minute of delay. |
| Quota ceilings for background work | Polling and outreach may fill only 60% of a minute and the desk's reads 75%, so a waiting customer still gets through. | A full sync of 2,000 NDRs takes about 3 minutes, and outreach is slower meanwhile. |
| The demo server pulls `main` when it boots | No SSH and no deploy keys on the server. | A bad push reaches the demo at the next reboot. The image build runs the tests first, and if they fail the old version keeps running. |
| One shared desk login | Enough for a pilot. | The timeline cannot say which agent acted. Next: Dellivery's SSO. |

TMS keys are stored unencrypted in the SQLite file, so protect the volume.

STOP covers every parcel of a phone number in pilot traffic. In try-outs and test runs it covers one shipment, because the sandbox gives all fresh NDRs the same phone number.
