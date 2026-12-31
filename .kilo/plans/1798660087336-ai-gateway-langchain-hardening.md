# Add LangChain through a single hardened backend AI gateway

## Goal

Make AI calls more reliable and auditable by moving all LLM traffic server-side behind one authenticated, throttled Django endpoint, and using LangChain (Python) for provider orchestration, validation, and retrieval. Security, rate limiting, and authenticity come from Django — LangChain only standardizes the model layer.

## Honest framing (decisions)

- **LangChain is not a security or rate-limiting framework.** Its value here is: provider fallback/retry, Pydantic `with_structured_output`, callback-based token/cost accounting, and retrieval over `ClinicalInsight` embeddings. Do not expect it to add auth, quotas, or output truth.
- **Two hand-rolled AI layers exist and must be unified:** `common/services.py` (backend) and `frontend/services/geminiService.ts` (browser). Consolidate in the backend.
- **Direct browser calls are removed.** `VITE_*` provider keys are stripped from the frontend; no provider key ships to the client.
- **`ai_chat_proxy` is retired/locked down.** It is currently `AllowAny` (`common/api/views.py:479`) with arbitrary `provider`/`model`, no throttle, and no payload limits.

## Target architecture

```
React (no keys) ──JWT──> Django /api/common/ai/*
                          ├─ auth + scoped throttle + plan quota
                          ├─ input limits + redaction
                          ├─ ai_gateway (LangChain): provider fallback, structured output,
                          │   retries, timeouts, callbacks/token metering
                          ├─ retriever over ClinicalInsight (pgvector / sqlite fallback)
                          └─ AuditEvent per call (provider, model, tokens, prompt hash)
```
The client chooses an **operation** (`questions`, `rapport`, `deep_dive`, `analysis`, `meta_insight`, `chat`), never a provider or model.

## Ordered tasks

1. **Add Python dependencies.** In `requirements.txt`: `pydantic`, `langchain-core`, `langchain-google-genai`, `langchain-openai`, `langchain-anthropic` (pin to one compatible LangChain minor line). Keep the existing `requests`-based calls until cutover is verified.

2. **Create the AI gateway** `common/ai_gateway.py`. Move the provider switch/fallback logic out of `common/services.py` into one module exposing `run_operation(operation, payload, *, user, session_type) -> dict`:
   - Define Pydantic models for each operation's output (reuse the `analysis` schema fields from `common/services.py:273`; add `confidence` and `sources` to grounded outputs).
   - Use `ChatGoogleGenerativeAI` / `ChatOpenAI` (also for Groq/OpenRouter/Kira base URLs) / `ChatAnthropic`, `with_structured_output(Model)`, `.with_retry(...)`, `.with_fallbacks([...])`, and explicit `timeout`/`max_retries`.
   - Keep a single server-side provider order and default model map; remove duplicate maps in `common/services.py`.
   - Emit a LangChain callback handler that records provider, model, token usage, and latency.
   - Keep `analyze_session_answers(...)` signature working by delegating to the gateway.

3. **Add auth, throttling, and plan quotas.**
   - New DRF throttle classes in `common/throttles.py`: a scoped per-user rate throttle (`ScopedRateThrottle`) plus a `SubscriptionQuotaThrottle` that reads limits from the user's organization `SubscriptionPlan`.
   - Add quota fields to `SubscriptionPlan` (`subscriptions/models.py`): `ai_requests_per_period`, `ai_tokens_per_period`; write a migration. Enforce by counting via a lightweight usage counter (cache or `AuditEvent` aggregate) per billing period.
   - Configure `DEFAULT_THROTTLE_RATES` / `DEFAULT_THROTTLE_CLASSES` in `config/settings.py`, and add `ai_chat`/`ai_*` scopes.
   - Remove `AllowAny`/`permission_classes = []` from AI and insight endpoints; require JWT or session auth. Verify session ownership on every AI operation (user must own the session).

4. **Build the authenticated endpoints** in `common/api/views.py` + `common/api/urls.py`:
   - `POST /api/common/ai/chat/` — replaced: ignores client `provider`; accepts `{messages, operation?}`, enforces message count/char limits, strips system-role injection from client messages, returns `{response, model, tokens, provider}`.
   - `POST /api/common/ai/sessions/<id>/questions|rapport|deep-dive|analyze|meta-insight/` — each calls `ai_gateway.run_operation` after ownership + state checks.
   - Streaming: keep SSE only via the authenticated endpoint; if not ready, ship non-streaming first.
   - Enforce request body size and per-message length limits at the view/serializer layer.

5. **Authenticity/grounding.** Add a LangChain retriever over `ClinicalInsight` (reuse the pgvector/sqlite search in `common/api/views.py:146-258`, scoped to the requesting user + `session_type`). Pass retrieved insights as context; require the model to reference them in `sources`, store `confidence`, and mark output as non-diagnostic. Reject/repair outputs that fail Pydantic validation (retry once, then deterministic fallback).

6. **Input safety + audit.** Before sending prompts: redact configured PII patterns, cap context tokens (reuse `summarizeQA`), and wrap user text as untrusted data in the prompt. After each call: write an `AuditEvent` (`event_type="ai.call"`, actor, `metadata={operation, provider, model, prompt_hash, tokens, latency_ms, quota_remaining}`) — never store raw answers in audit metadata. Add an authenticated failure-audit for quota/validation rejections.

7. **Frontend cutover.** Update `frontend/services/geminiService.ts` so `generatePhase1Questions`, `generateRapportQuestion`, `generateDeepDiveQuestions`, `analyzeStudentAnswers`, `generateMetaInsight`, and the proxy chat helpers call the new backend endpoints with `authService.getAccessToken()`. Remove `getKeys()`, `getActiveConfig()`, provider detection, and all direct provider `fetch` calls. Remove `VITE_GEMINI/OPENAI/ANTHROPIC/GROQ/KIRA/OPENROUTER_API_KEY` from frontend env/docs; keep keys only in backend env. Callers in `App.tsx`, `Assessment.tsx`, `ResultsView.tsx` keep their existing signatures.

8. **Config + cleanup.** Add `GEMINI_API_KEY` etc. to backend env only; add LangChain provider model/timeout settings. Delete hardcoded browser `dangerously-allow-browser` path. Keep old `requests` provider functions behind a feature flag until parity tests pass, then remove.

## Validation

- Backend tests: structured-output validation accepts good JSON and repairs/rejects bad JSON; provider fallback triggers in order; quota throttle returns 429 at plan limit; unauthenticated requests get 401/403; cross-user session access is denied; audit row written without raw answers (assert on `metadata`).
- Frontend tests: mocked gateway responses drive the question/rapport/analysis flows; confirm no `VITE_*API_KEY` references remain (grep).
- Manual: analyze one session end-to-end through the backend gateway with one primary provider and one forced-fallback provider; verify token counts and audit entries.
- `./manage.py check`, migrations apply cleanly, and frontend typecheck passes.

## Risks / migration notes

- Removing frontend keys will break any deployment still relying on client keys — coordinate env changes before cutover.
- LangChain pinned versions can conflict with Django's existing deps; install in the same env and run `./manage.py check` early.
- pgvector search only works on Postgres; the sqlite fallback must remain for local/dev so the retriever does not regress.
- "Authenticity" is bounded by the model: grounded `sources` + Pydantic validation + confidence + human-review framing, not framework guarantees. Keep safety/risk output clearly non-diagnostic and escalate high-risk results.

## Out of scope

- Replacing the subscription billing system; only adds quota fields it consumes.
- Building a full prompt-injection firewall beyond input caps, redaction, untrusted-data framing, and structured validation.
