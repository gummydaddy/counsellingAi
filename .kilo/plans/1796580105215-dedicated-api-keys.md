# Plan: Add Dedicated API Keys for Chat and Result Generation

## Current State Analysis

### Frontend (geminiService.ts)
- Loads keys from `import.meta.env.VITE_*` or `window.process.env`
- Keys: `VITE_GEMINI_API_KEY`, `VITE_OPENAI_API_KEY`, `VITE_OPENROUTER_API_KEY`, `VITE_ANTHROPIC_API_KEY`, `VITE_GROQ_API_KEY`, `VITE_KIRA_API_KEY`, `VITE_API_KEY`
- Single `getActiveConfig()` picks first available key in priority order
- Used for: session analysis, chat (via proxy), question generation

### Backend (common/services.py + views.py)
- Loads keys from `os.environ.get()` or Django `settings`
- Keys: `GEMINI_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`, `GROQ_API_KEY`, `KIRA_API_KEY`
- Used for: result generation (AIAnalysisService), chat proxy (ai_chat_proxy)

### Key Problems to Solve
1. **No separation of concerns**: Same keys used for chat, analysis, and result generation
2. **Frontend exposure risk**: All keys accessible via `import.meta.env`
3. **No task-specific model selection**: Can't use different models for chat vs results
4. **No cost tracking per task**: All usage goes to same key

---

## Proposed Solution

### New Environment Variables

| Task | Frontend (Vite) | Backend (Django) | Purpose |
|------|-----------------|------------------|---------|
| **Sessions** | `VITE_SESSION_API_KEY` | `SESSION_API_KEY` | Session analysis, question generation (current behavior) |
| **Chat** | `VITE_CHAT_API_KEY` | `CHAT_API_KEY` | Unified chat, general counseling |
| **Results** | `VITE_RESULT_API_KEY` | `RESULT_API_KEY` | Result generation, report generation |

### Key Design Decisions

1. **Keys stay in backend only**: Frontend never sees `CHAT_API_KEY` or `RESULT_API_KEY` - they only call the proxy endpoints
2. **Proxy endpoints route to correct key**: 
   - `/api/common/ai/chat/` → uses `CHAT_API_KEY`
   - `/api/common/ai/analyze/` → uses `SESSION_API_KEY` (for session analysis)
   - `/api/common/ai/generate-result/` → uses `RESULT_API_KEY`
3. **Fallback chain**: If dedicated key not set, fall back to generic `API_KEY`
4. **Model override per task**: Each task can specify its own model via env vars

---

## Implementation Plan

### Backend Changes

#### 1. Update `common/services.py` (AIAnalysisService)
- Add `_get_chat_config()` - returns config for chat tasks
- Add `_get_result_config()` - returns config for result generation
- Add `_get_session_config()` - returns config for session analysis
- Modify `analyze_session()` to accept `task_type` parameter

#### 2. Update `common/api/views.py` (ai_chat_proxy)
- Add `task_type` parameter to proxy request
- Route to appropriate key based on task_type:
  - `task_type=chat` → CHAT_API_KEY
  - `task_type=analyze` → SESSION_API_KEY
  - `task_type=generate-result` → RESULT_API_KEY
- Add new endpoint `/api/common/ai/analyze/` for session analysis
- Update `/api/common/sessions/{id}/generate-result/` to use RESULT_API_KEY

#### 3. Django Settings
- Add new settings: `CHAT_API_KEY`, `RESULT_API_KEY`, `SESSION_API_KEY`
- Support both env vars and settings

### Frontend Changes

#### 1. Update `geminiService.ts`
- Add `chatApiKey`, `resultApiKey` to `getKeys()` (but these will be empty strings - never exposed)
- Add `taskType` parameter to `generateContent()` 
- Modify proxy calls to include `task_type`

#### 2. Update `unifiedChatService.ts`
- Pass `taskType: 'chat'` in proxy calls

#### 3. Update `session.service.ts`
- Pass `taskType: 'analyze'` for session analysis calls

---

## Detailed Task List

### Backend Tasks

1. **Add new env var loading in `common/services.py`**
   - Add `chat_api_key`, `result_api_key`, `session_api_key` to `_get_api_keys()`
   - Add helper methods: `_get_chat_config()`, `_get_result_config()`, `_get_session_config()`

2. **Update `AIAnalysisService.analyze_session()`**
   - Add `task_type` parameter ('chat' | 'analyze' | 'generate-result')
   - Use appropriate config based on task_type

3. **Update `common/api/views.py` - ai_chat_proxy**
   - Accept `task_type` in request body
   - Route to correct API key based on task_type
   - Support model override per task_type

4. **Create new endpoint `/api/common/ai/analyze/`**
   - For session analysis (question generation, analysis)
   - Uses SESSION_API_KEY

5. **Update session generate-result endpoint**
   - Use RESULT_API_KEY explicitly

6. **Update Django settings documentation**

### Frontend Tasks

1. **Update `geminiService.ts`**
   - Add `VITE_CHAT_API_KEY`, `VITE_RESULT_API_KEY`, `VITE_SESSION_API_KEY` to `getKeys()`
   - These will be empty strings in frontend (security)
   - Add `taskType` parameter to `generateContent()` and proxy calls

2. **Update `unifiedChatService.ts`**
   - Pass `taskType: 'chat'` in all proxy calls

3. **Update `session.service.ts`**
   - Pass `taskType: 'analyze'` for analysis calls

---

## Security Considerations

1. **Frontend never sees dedicated keys**: `VITE_CHAT_API_KEY` and `VITE_RESULT_API_KEY` are NOT set in frontend .env - only backend has them
2. **Proxy is the only access point**: All AI calls go through Django proxy which injects the correct key
3. **Environment separation**: Different keys can have different rate limits, budgets, models

---

## Migration Path

1. Add new env vars to backend (Render, .env)
2. Deploy backend changes
3. Frontend changes are backward compatible (falls back to generic key if task_type not specified)
4. Test each task type independently
5. Remove old generic key usage once verified

---

## Open Questions

1. **Model per task**: Should we add `CHAT_MODEL`, `RESULT_MODEL`, `SESSION_MODEL` env vars?
2. **Rate limiting**: Should proxy implement per-key rate limiting?
3. **Key rotation**: How to handle key rotation without downtime?
4. **Cost monitoring**: Should we add usage logging per task_type?

---

## Files to Modify

### Backend
- `common/services.py` - AIAnalysisService
- `common/api/views.py` - ai_chat_proxy, new analyze endpoint
- `common/api/urls.py` - new route for analyze

### Frontend
- `frontend/services/geminiService.ts` - getKeys, generateContent
- `frontend/services/unifiedChatService.ts` - proxy calls
- `frontend/services/session.service.ts` - analysis calls

### Environment
- Backend: `CHAT_API_KEY`, `RESULT_API_KEY`, `SESSION_API_KEY`
- Frontend: None (keys not exposed)