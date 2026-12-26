# Twiggy Genie

Diet-safe, allergen-aware food ordering system across 6 Indian cities (`Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai`), consisting of:
1. **Commerce API** (`apps/server` + `packages/core`): restaurants, menus, single-restaurant carts, orders, and a timestamp-driven order-status simulator seeded from `/data`.
2. **Remote MCP Server** (`/mcp` over Streamable HTTP): 8 tools authenticated per user via bearer token.
3. **Genie Web App** (`apps/web`): Next.js + Vercel AI SDK streaming chat agent with host-code ordering gates, readable tool-call traces, and a live cart panel.

---

## Setup (Fresh Clone)

```bash
pnpm install
cp .env.example .env
# Optional: set DATABASE_URL=postgresql://... for Postgres/Neon (defaults to local PGlite in .pglite/)
# Optional: set LLM_PROVIDER, LLM_MODEL, and your provider API key for live Genie chat & evals

pnpm build
pnpm seed
```

Start the API + MCP server (`http://localhost:4000`) and the Next.js web app (`http://localhost:3000`):

```bash
pnpm dev
# in another terminal:
pnpm dev:web
```

Run all tests:

```bash
pnpm test
```

---

## Getting a Test Bearer Token

```bash
curl -X POST http://localhost:4000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Returns `{"token":"tg_..."}` for a fresh user with default city coordinates.

---

## MCP Client Configuration

### MCP Inspector
- **Transport**: Streamable HTTP
- **URL**: `http://localhost:4000/mcp` (or your deployed `/mcp` URL)
- **Header**: `Authorization: Bearer <token>`

### Cursor (`.cursor/mcp.json`)
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:4000/mcp",
      "headers": {
        "Authorization": "Bearer <token>"
      }
    }
  }
}
```

### Claude Desktop (via `mcp-remote` bridge)
Claude Desktop stdio configs can bridge to the remote Streamable HTTP server using `mcp-remote`:
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "http://localhost:4000/mcp",
        "--header",
        "Authorization:Bearer <token>"
      ]
    }
  }
}
```

---

## Deployment

- **Database**: Provision a Postgres database on **Neon** and set `DATABASE_URL=postgresql://...`. Schema tables are created idempotently on startup (`ensureSchema`), and `pnpm seed` upserts all 120 restaurants and 3,000 dishes.
- **Server (`apps/server`)**: Deploy to **Render**, **Railway**, or **Fly.io** as a long-running Node service (`pnpm --filter @twiggy/server start`). Set `DATABASE_URL`, `SESSION_SECRET`, `COOKIE_SECURE=true`, and `CORS_ORIGIN`.
- **Web (`apps/web`)**: Deploy to **Vercel** (root `apps/web`). Set `API_URL`, `NEXT_PUBLIC_API_URL`, `LLM_PROVIDER`, `LLM_MODEL`, and the provider API key.

---

## Eval Results (`pnpm eval`)

- **Live LLM eval (After rate-limit-aware retry fix)** (`pnpm exec tsx --env-file=.env scripts/eval.ts`, clean in-memory PGlite DB, all 40 intents, real `/api/eval/token` + `/mcp` server):
  - `mode`: `live-llm`
  - `modelId`: `gemini-3.5-flash-lite`
  - `totalIntents`: `40`
  - `passedCount`: `40` (`taskSuccessRate`: `1.00`)
  - `constraintViolations`: `0`
  - `avgToolCalls`: `3.15`
  - `p50LatencyMs`: `13023` ms (`13.0s`), `p95LatencyMs`: `63351` ms (`63.4s`, includes 429 quota-window waits)
  - `totalCostUsd`: `$0.06047` (dated price table `2026-12-21`)
- **Before vs. After Failure Fix**:
  - **Before**: `24/40` passed (`0` constraint violations). All 16 failures were Google AI Studio Free Tier `429` rate-limit errors (`15 RPM`) exhausting our 3-attempt exponential backoff (`2s + 4s + 8s = 14s`, shorter than the 60s quota window).
  - **Fix**: Updated `withRateLimitRetry` in [eval.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/scripts/eval.ts) to parse `"Please retry in Xs"` from the `429` error and wait for the quota window reset (`maxRetries = 5`).
  - **After**: **`40/40`** passed (`100%`), `0` constraint violations.

- **Offline harness verification** (`pnpm eval -- --mock-agent`, 40 intents):
  - `passedCount`: `40/40`, `constraintViolations`: `0`, `p50LatencyMs`: `142`, `p95LatencyMs`: `327`.

---

## Limitations

1. **External MCP Clients & Human Confirmation**: As noted in `place_order`'s tool description and `ARCHITECTURE.md`, the MCP server cannot cryptographically prove that a human said "yes" to an external MCP client (such as Cursor or Claude Desktop). It enforces `confirmation_id` validity, expiry (5 min), single-use atomicity, cart-hash binding, and `confirmed_total` above ₹2,000.
2. **Dataset Constraints**: `data/intents.json` includes Intent #5 (`"10 paneer biryanis"` in Pune, where 0 Biryani dishes exist) and Intent #6 (`"Spice House 7"` in Bengaluru, where `R007` is `"Dosa Junction 7"`). Per rule R8, no dataset-specific workarounds are hardcoded.
