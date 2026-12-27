# openrouter-free-router

OpenAI-compatible router that forwards chat completions to free OpenRouter models,
with priority ordering and automatic failover.

## How it works

1. Fetches `GET https://openrouter.ai/api/v1/models` and filters to free models
   (`pricing.prompt === "0" && pricing.completion === "0"`).
2. Sorts by `context_length` descending, ties broken by `created` descending.
3. On `POST /v1/chat/completions`, tries models in order:
   - Success → stream / return response.
   - `429 / 5xx / timeout / network error` → try next model.
   - `400 context length exceeded` → return 400 immediately (switching to a
     smaller model cannot succeed).
   - Other 4xx → return upstream error as-is.
   - All failed → `502`.

## Endpoints

- `POST /v1/chat/completions` — OpenAI Chat Completions compatible (streaming SSE supported)
- `GET /v1/models` — sorted free model list
- `GET /health` — health check

## Setup

```bash
pnpm install
pnpm dev      # http://localhost:3000
pnpm test     # unit + integration
pnpm test:e2e # real upstream, needs RUN_E2E=1
```

## Config (env)

| Var | Default |
|---|---|
| `PORT` | `3000` |
| `MODEL_REFRESH_MS` | `60000` |
| `REQUEST_TIMEOUT_MS` | `60000` |
| `MODEL_COOLDOWN_MS` | `600000` (10 minutes, `0` disables) |
| `OPENROUTER_REFERER` | `https://flachesis.org` |
| `OPENROUTER_TITLE` | `OpenCode` |

Client `Authorization: Bearer <OpenRouter key>` is forwarded upstream when present.

## Fallback behavior

- Request body `models` entries are reserved as user fallbacks. Each upstream call sends only one `model` ID, so OpenRouter never picks a fallback before the router has tried free models.
- Free candidates are tried in cache order (context_length desc, created desc) before user fallback models, so the first paid attempt happens only after all free candidates returned retryable failures.
- Context-length errors from any candidate immediately return `400 context_length_exceeded` and do not continue to later candidates.
- Caller `model` does not change routing; it is not used for candidate selection.

## Model cooldown

After a free model fails with a retryable error (429 / 5xx / timeout / network
error), it is put on cooldown for `MODEL_COOLDOWN_MS` (default 10 minutes) and
skipped by subsequent requests:

- `400 context length exceeded` and other non-429 4xx errors are request
  problems, not model problems — they never trigger a cooldown.
- A successful call clears the cooldown early.
- If every free model is cooling down, the one that unblocks soonest (least
  remaining cooldown) is still tried, so availability never drops to zero.
- User fallback models (`body.models`) are never subject to cooldown; an
  explicit user choice is always attempted.
- Cooldown state is in-memory: it resets on restart. Streaming responses that
  break mid-stream after a 200 header cannot be attributed retroactively and
  do not trigger a cooldown.
- `GET /health` reports how many models are currently cooling down.

> **Important — "free" still requires a key.** Even `:free` / `stealth/crouton-alpha`
> models return `401 No cookie auth credentials found` when called anonymously.
> Pass your OpenRouter key through the client on every request:
>
> ```bash
> curl http://localhost:3000/v1/chat/completions \
>   -H "Authorization: Bearer $OPENROUTER_API_KEY" \
>   -H "Content-Type: application/json" \
>   -d '{"messages":[{"role":"user","content":"hi"}]}'
> ```
>
> This router never stores or hard-codes a key — it only forwards the caller's.
> Without a key the router will still accept the request and forward it, but the
> upstream will 401 and the caller sees `401` with the upstream message.
