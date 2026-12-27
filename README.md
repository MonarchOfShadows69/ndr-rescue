# NDR Rescue

A chat agent for failed deliveries. It picks up NDR events from Dellivery's TMS, talks to the customer in English, Hinglish, Hindi or Tamil, fixes what can be fixed, and writes the result back. The ops desk watches every conversation and can take over.

**Live demo: https://13-202-107-208.sslip.io** (sandbox data, the login page fills in the test login). Press **Try as a customer** to start.

- [Discovery note](docs/discovery.md): users, scope, metrics, risks
- [Architecture](ARCHITECTURE.md): diagram, data model, trade-offs

## Run it on your own server

You need Docker.

```sh
cp .env.example .env      # fill in TMS_API_KEY, OPS_PASSWORD and SESSION_SECRET
docker compose up -d --build
```

Open `http://your-server:8080`. For HTTPS, point a domain at the server, set `DOMAIN` and `PUBLIC_URL=https://your-domain` in `.env`, and run:

```sh
APP_BIND=127.0.0.1 docker compose --profile https up -d --build
```

Data is in the `data` volume and survives updates.

### The live demo server

The demo runs on one AWS EC2 `t3.small` with Ubuntu 26.04, 20 GB of disk and only ports 80 and 443 open. [`deploy/server.sh`](deploy/server.sh) does the whole setup:

```sh
git clone https://github.com/MonarchOfShadows69/ndr-rescue.git /opt/ndr-rescue
/opt/ndr-rescue/deploy/server.sh <public IPv4 address>     # as root
```

It creates the secrets on the server, gets an HTTPS certificate for an `sslip.io` hostname, and turns on the test hooks and the demo login. **Rebooting the server deploys the latest `main`.** Use it for sandbox data only.

### Choose an LLM, or none

| `LLM_PROVIDER` | Needs | Notes |
|---|---|---|
| `none` | nothing | Rules only |
| `claude` | `ANTHROPIC_API_KEY` | Uses `claude-opus-5-6` unless `LLM_MODEL` is set |
| `openrouter` | `OPENROUTER_API_KEY`, `LLM_MODEL` | One key for many vendors. We use `anthropic/claude-haiku-5.5`. The account needs credits |
| `bedrock` | An AWS server with a role that may call Claude on Bedrock, `AWS_REGION` | No key. Uses `global.anthropic.claude-opus-5-5` unless `LLM_MODEL` is set |
| `openai` | `OPENAI_API_KEY`, `LLM_MODEL` | |
| `gemini` | `GEMINI_API_KEY`, `LLM_MODEL` | |
| `claude-code` | Claude Code CLI, logged in | No key. For development on your own machine, not in Docker |

We compared two small models through OpenRouter on 24 messages that the rules are unsure about (`npm run eval:llm -- <model> <model>`):

| Model | Read right | Median time | Slowest | Per 1,000 calls |
|---|---|---|---|---|
| `anthropic/claude-haiku-5.5` | 23 of 24 | 1.3 s | 4.2 s | $0.16 |
| `google/gemini-3.1-flash-lite` | 24 of 24 | 1.5 s | 5.1 s | $0.38 |

One run each, so the difference in accuracy is within chance. If the LLM is slow (6 s), out of credit or down, the rules answer.

### Develop

Node 22.18 or newer.

```sh
npm install
npm run build && npm run dev     # app on :8080
npm run dev:web                  # console with hot reload, proxied to :8080
npm run typecheck && npm test
```

## Try it

Log in to the console and press **Try as a customer**. It creates a new failed delivery in the TMS sandbox and opens the customer's chat in a new tab.

**Test login:** user `ops`. The password is the `OPS_PASSWORD` you set. With `SHOW_DEMO_LOGIN=true` the login page fills it in, which is meant for a public demo on sandbox data.

## Test hooks

On when `ENABLE_EVAL_HOOKS=true`.

| Request | Body | Answer |
|---|---|---|
| `POST /api/eval/conversations` | `{"awb", "tms_api_key"}` | `{"conversation_id", "messages": [{"text"}]}` |
| `POST /api/eval/conversations/{id}/messages` | `{"text"}` | `{"messages": [{"text"}]}`, after all TMS writes |

After STOP, and while a person has the chat, `messages` is empty.

## Results

`npm run eval` plays conversations through the real agent against a simulated TMS and checks what was written.

| Set | Rules only | With Claude (`claude-opus-5-6`) |
|---|---|---|
| 300 sample conversations | 100% | not run, the rules were sure of nearly all |
| 64 harder ones, first run | 90.6% | 92.2% |
| 38 unseen ones, first run | 89.5% | 92.1% |

The rules were written with the samples in view, so 100% says little about new customers. **Expect about 90%.** The last two rows are first-run scores, before we fixed what they found. Both sets pass now, which makes them regression tests and no longer a fair measure. We wrote them ourselves; real pilot chats are the real test.

- The samples also score 100% with 20% server errors and 30% lost write answers (`npm run eval -- --flaky`), with no double booking.
- `npm run eval:live -- https://your-app` plays 12 customers against a running deployment and checks the real sandbox. The live demo passes 12 of 12 with rules only.
- **LLM cost:** ₹0.27 per rescued shipment on the harder set, at ₹90 per dollar. WhatsApp fees are not included; set `MESSAGE_COST_INR`.

## Feature status

| | Status |
|---|---|
| M1 Discovery note | Done |
| M2 TMS client: retries, backoff, rate limit, pagination, idempotent writes | Done |
| M3 Agent: four languages, slot, address with pincode check, landmark, prepaid, confirmation, one reminder, polite close | Done |
| M4 Write-back and timeline | Done |
| M5 Console: live list, filters, conversation, takeover, metrics | Done |
| Customer chat in the style of WhatsApp: ticks, typing, reply buttons in four languages, resending after a lost connection | Done |
| M6 Safety: masking, no promises, STOP | Done |
| G1 Eval harness and cost per rescue | Done |
| G2 Settings per brand | Done, in `config/brands.json` |
| Bonus: pincode serviceability check | Done |
| Bonus: replies in Hindi and Tamil script | Done |
| Bonus: voice call for customers who do not reply | Not built |
| Real WhatsApp sending | Not built, the web chat stands in |

OpenRouter has been run with a real key. The direct OpenAI, Gemini and Bedrock providers are written against their official SDKs but have not been run with a real key. The `claude` API provider has not either; the same prompt and schema were tested through `claude-code`.

## AI usage log

| Tool | Used for |
|---|---|
| Claude Code (Claude Opus 5.6) | Exploring the TMS sandbox, design, code, tests, harder eval sets and these documents, directed by the author |
| Claude in the product (optional) | Reading customer messages the rules are unsure about. It never writes to customers. |
