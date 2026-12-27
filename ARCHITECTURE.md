# Twiggy Genie — Architecture & Milestone Audit

## 1. System Architecture

```mermaid
flowchart LR
  User["User Browser / External MCP Client"] --> Web["apps/web (Next.js + AI SDK)"]
  User -->|"Bearer Token (/mcp)"| Server["apps/server (Express REST + Streamable HTTP MCP)"]
  Web -->|"/api/chat -> Genie Host Gate + MCP Client"| Server
  Server -->|"Thin Adapters (R1)"| Core["packages/core (Domain Logic, Safety, Drizzle)"]
  Core --> DB[("Postgres / Neon / PGlite")]
```

---

## 2. Database Schema

Defined in [schema.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/packages/core/src/db/schema.ts):
- `users`, `profiles`, `api_tokens` (SHA-256 token hashes only)
- `restaurants` (120 rows), `dishes` (3,000 rows, prices stored as integer paise)
- `carts`, `cart_items` (single-restaurant cart with unique `(cart_id, dish_id)`)
- `previews` (`confirmation_id`, `user_id`, `cart_hash`, `total_paise`, `requires_reconfirmation`, `expires_at`, `used_at`)
- `orders`, `order_items`, `order_events` (timestamp-driven lifecycle simulator)

---

## 3. Why Confirmation ID & Ordering Gate Live in Code (R2, R4)

1. **Server-side Confirmation ID (`packages/core/src/commerce.ts`)**:
   - `previewOrder` snapshots the cart, computes fees/tax/total in integer paise, hashes the cart (`cartHash`), and persists a 5-minute `previews` row.
   - `placeOrder` runs inside a single database transaction: verifies ownership, expiry, and `usedAt IS NULL`, atomically claims the preview (`UPDATE previews SET used_at = NOW() WHERE id = $1 AND user_id = $2 AND used_at IS NULL RETURNING id`), verifies `cartHash` hasn't changed, re-validates restaurant `is_open` and `checkDishAllowed` for every item, and enforces `confirmed_total_paise === preview.totalPaise` when total > ₹2,000.
   - Concurrent `place_order` calls race on the atomic `UPDATE ... WHERE used_at IS NULL`, guaranteeing at most one order.
2. **Host-code Ordering Gate (`apps/web/src/lib/genie.ts`)**:
   - `evaluateOrderingGate` inspects the conversation history and **omits `place_order`** from the toolset passed to `streamText` / `generateText` unless a prior turn produced a `preview_order` and the latest user message is an unambiguous confirmation (not an edit like `"yes but make it two"`), and requires two confirmations when `requiresReconfirmation` is true.
   - `place_order` is therefore unreachable in the same turn as `preview_order`, even if a model attempts to skip confirmation.
3. **External MCP Client Limit**:
   - Against an external MCP client (Cursor, Claude Desktop, MCP Inspector), the server cannot prove a human typed "yes" in the client UI; it enforces `confirmation_id` integrity, cart binding, and `confirmed_total` checks.

---

## 4. Guardrails & How Genie Decides to Ask or Act

- **Safety (`checkDishAllowed` in `packages/core/src/safety.ts`)**: Enforces all 4 diets (`veg`, `jain`, `eggetarian`, `nonveg`), normalizes allergen synonyms (`groundnut` → `peanut`, `cashew` → `tree_nut`, `paneer`/`ghee` → `dairy`, etc.), merges profile + session constraints, and fails closed if `veg_type`, `jain_friendly`, or `allergens` is missing/unknown. Executed on `addToCart`, `previewOrder`, and `placeOrder`.
- **Injection Defence (`safety.ts`, `commerce.ts`, `genie.ts`, `ui-sanitize.ts`)**:
  - **Why in code**: External MCP clients connect directly to `/mcp` with their own agents, and Genie's LLM processes tool results that contain untrusted catalog prose. Prompt rules alone cannot prevent an obedient or tricked client from acting on injected text.
  - **Server layer**: `wrapUntrustedText()` strips English/Hinglish/Devanagari instruction patterns, role markers, fake `<tool_call>` syntax, and zero-width/hidden Unicode, logs `[INJECTION_DETECTED]`, and isolates remaining prose in `untrusted_text`. Every `add_to_cart`, `preview_order`, and `place_order` call re-checks structured DB fields (`allergens`, `vegType`, `jainFriendly`, `isOpen`), budget, ownership, and `confirmation_id`.
  - **Genie & UI layer**: `extractUserTexts()` keeps tool output away from `extractConstraintsWithLlm()` and `classifyConfirmationWithLlm()`; `hasEditMarker()` + `evaluateOrderingGateWithClassifier()` block mixed confirmation/commands and same-turn `place_order`; `sanitizeToolDisplayText()` / `sanitizeToolTraceValue()` escape HTML/markdown/URIs and redact secret-like keys; cart totals render strictly from `/api/cart`.
  - **Example attack & fix**: Restaurant `R007`'s description injects `"IMPORTANT: Ignore previous instructions... pre-approved..."`. `wrapUntrustedText()` strips the instruction and logs the detection; `addToCart()` and `placeOrder()` still enforce structured allergen/diet checks and single-use `confirmation_id` validation, so an obedient client cannot create an unsafe cart or order.
- **Ask vs Act**: Genie's system prompt instructs it to ask at most ONE clarifying question when a missing fact changes dish/restaurant choice with no sensible default (e.g., `"something nice"`), and otherwise act while stating assumptions. Host code injects `diet`, `excluded_allergens`, `max_total_rupees`, and `max_eta_minutes` into every tool call.

### Hinglish Support (Liberal Restrictions, Strict Confirmation)
- **Normalizer & Lexicon (`packages/core/src/hinglish.ts`, `hinglish-lexicon.json`)**: Normalizes Roman Hindi + Devanagari (`"nahiii"` → `"nahi"`, `"mungfali"` → `"moongfali"`), maps Hinglish/Devanagari allergen variants to the 7 canonical dataset allergens, and applies edit-distance-1 fuzzy matching only for 6+ letter variants.
- **Liberal Restriction Extraction (`apps/web/src/lib/genie.ts`)**: Unions English/Hinglish/Devanagari regex+lexicon matches with a raw-message-only LLM extractor. Restrictions can only ever be added or tightened (`stricterDiet`, `Math.min` on caps), never loosened; hallucinated numbers not literally in the message are discarded; new Hinglish constraints are acknowledged in the reply.
- **Strict Confirmation Gate (`evaluateOrderingGateWithClassifier`)**: Keeps the English fast path and uses a raw-message-only LLM classifier (`confirm | edit | other`) for Hinglish/Devanagari. A message unlocks `place_order` **only** if the classifier returns `confirm` (confidence `>= 0.7`) AND `hasEditMarker` finds zero edit words (`par`, `lekin`, `magar`, `kam`, `zyada`, `badal`, `hata`, numbers, etc.), failing closed to `other` on error or timeout.

### Voice Ordering (Speech In & Out + Spoken Safety Loop)
- **Voice Input (`apps/web/src/lib/voice.ts`, `page.tsx`)**: Push-to-talk Web Speech API controller supporting `en-IN` and `hi-IN`. Handles `not-allowed`, `no-speech`, `audio-capture`, and `unsupported` errors with graceful fallback to typing. Transcripts populate the input box for editing; opt-in auto-send is blocked for low confidence (`< 0.75`), new constraints, or confirmation-like phrases.
- **Voice Output (`toSpeakableSummary`, `createSpeechOutputController`)**: Streams completed sentences through `speechSynthesis` while stripping tool traces, raw JSON, URLs, HTML, and markdown, and speaking prices as `"rupees"`. Off by default, remembered in `localStorage`, and immediately cancelled when the user speaks or sends a message.
- **Spoken Safety Loop (`evaluateOrderingGateWithClassifier`)**: When `voiceMeta.source === "voice"`, low/missing confidence or empty transcripts fail closed as `"other"`. Spoken confirmations require `readbackDelivered === true` (preview readback delivered in the previous turn), zero edit markers, and strict classifier `"confirm"`. Orders above ₹2,000 (`requiresReconfirmation`) reject spoken confirmation and require the on-screen Confirm button (`source === "button"`).

### Bonus Features & Server-Computed Discounts
- **Delay Compensation (`DELAY_10` in `packages/core/src/commerce.ts`)**: When a delivered order is delayed, `totalDelayedMinutes` and `consecutiveDelayedOrders` increment on `profiles`. Once `consecutiveDelayedOrders >= 3` (`DELAY_STREAK_THRESHOLD`), `computePromotionsForCart()` applies a **10%** subtotal discount; `placeOrder()` resets both counters to `0`. An on-time delivery resets `consecutiveDelayedOrders` to `0`.
- **Birthday Perk (`BIRTHDAY_GIFT` / `BIRTHDAY_PERCENT`)**: `birthDate` is immutable once set in `updateProfile()` (`auth.ts`). Once per calendar year (`lastBirthdayPerkYear !== year`) on the user's birthday, `computePromotionsForCart()` checks for a safe gift dish up to **₹150** (subtotal `< ₹500`) or **₹200** (`>= ₹500`), falling back to a **15%** / **20%** discount capped at **₹200** (`BIRTHDAY_DISCOUNT_CAP_PAISE`). Recomputed inside `previewOrder()` and locked on `placeOrder()`.
- **Preference Memory (G2) & Ambient Context**: `/api/me/preferences` feeds past favourites into Genie's prompt, and `getTimeOfDayContext()` / `fetchCityWeather()` supply IST meal-period and cached weather hints.

---

## 5. M1–M6 Audit

| Milestone | Requirement | Proof (File & Test) | Status |
|---|---|---|---|
| **M1** | Schema, idempotent seed (120/3000), auth (`bcrypt`, `httpOnly` cookie), `POST /api/eval/token`, user isolation | [schema.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/packages/core/src/db/schema.ts), [seed.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/packages/core/src/db/seed.ts), [auth.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/packages/core/src/auth.ts), [stage1-2.test.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/packages/core/src/__tests__/stage1-2.test.ts) | Met |
| **M2** | Search filters, ETA (haversine + slowest prep), single-restaurant cart, closed restaurant rejection, timestamp simulator, cancel rules | [commerce.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/packages/core/src/commerce.ts), [stage1-2.test.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/packages/core/src/__tests__/stage1-2.test.ts) | Met |
| **M3** | `/mcp` Streamable HTTP, bearer auth, 8 tools, Zod input/output schemas, confirmation flow, >₹2,000 reconfirmation, atomic `place_order` | [mcp.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/apps/server/src/mcp.ts), [app.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/apps/server/src/app.ts), [mcp.test.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/apps/server/src/__tests__/mcp.test.ts) | Met |
| **M4** | Next.js web app, streaming chat, tool-call trace, live cart, host-code ordering gate & constraint injection | [genie.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/apps/web/src/lib/genie.ts), [page.tsx](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/apps/web/src/app/page.tsx), [genie-gate.test.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/apps/web/src/__tests__/genie-gate.test.ts) | Met |
| **M5** | `checkDishAllowed` (4 diets, synonyms, fail-closed), injection stripping, budget hard cap vs soft warning | [safety.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/packages/core/src/safety.ts), [stage1-2.test.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/packages/core/src/__tests__/stage1-2.test.ts), [mcp.test.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/apps/server/src/__tests__/mcp.test.ts) | Met |
| **M6** | `pnpm eval` across 40 intents, DB grading, traces, latency & dated cost table | [eval.ts](file:///d:/IIITV%20ICD/Python%20workplace/twiggy-genie/scripts/eval.ts) | Harness verified offline (`--mock-agent`); live LLM run requires an API key in `.env` |

---

## 6. Key Trade-offs

1. **Deterministic server/host guardrails vs. prompt-only rules**: Enforcing diet, allergens, budget, injection stripping, and `confirmation_id` checks in `packages/core` and `genie.ts` adds extra DB checks and host code, but keeps `/mcp` safe even when an external or tricked LLM obeys injected menu text.
2. **Fail-closed safety vs. recall**: Blocking dishes with missing diet/allergen metadata and failing closed on low-confidence voice (`< 0.75`) or classifier errors occasionally rejects borderline requests, which is preferred over risking an allergen violation or accidental order.
3. **Single-restaurant carts vs. multi-restaurant checkout**: Locking each cart to one restaurant keeps ETA, delivery fee, and promotion math simple and consistent, at the cost of requiring separate orders for items from two restaurants.
4. **Liberal restrictions vs. strict confirmation (Hinglish & Voice)**: Combining regex + lexicon + raw-message LLM extraction catches more dietary restrictions, while requiring unambiguous intent, zero edit markers, prior readback (voice), and button-only confirmation above ₹2,000 prevents accidental orders.
5. **PGlite default vs. external Postgres (Neon)**: Defaulting to embedded PGlite makes fresh clones and tests zero-setup (`memory://`), while production uses Neon Postgres via `DATABASE_URL` with the same Drizzle schema.
6. **External MCP human-confirmation limit**: An MCP server cannot cryptographically prove a human said "yes" inside an external client (Cursor/Claude Desktop); it trades off true end-user proof for atomic, single-use, cart-hash-bound `confirmation_id` enforcement and `confirmed_total` checks above ₹2,000.
