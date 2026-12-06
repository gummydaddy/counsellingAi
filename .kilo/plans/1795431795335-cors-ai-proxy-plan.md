# CORS Fix: Proxy External AI API Calls Through Django Backend

## Problem
Frontend (https://test.counsel.socyfie.com) makes direct browser calls to external AI APIs:
- **Kira AI** (https://kiraai.vn/api/v1/chat/completions) - **failing with CORS**
- OpenRouter/OpenAI-compatible APIs
- Anthropic (works due to `dangerously-allow-browser` header)

Error: `Origin https://test.counsel.socyfie.com is not allowed by Access-Control-Allow-Origin`

## Root Cause
External AI APIs don't have CORS configured for the frontend's production domain. Browser blocks cross-origin requests.

## Solution: Django Backend Proxy
Create a proxy endpoint in Django that:
1. Accepts AI requests from frontend (with user's API key in Authorization header)
2. Forwards to external API server-to-server (no CORS)
3. Returns response to frontend

## Architecture

```
Frontend (browser) → Django Backend (/api/ai/proxy/) → External AI API (kiraai.vn, OpenRouter, etc.)
```

## Implementation Plan

### 1. Backend: AI Proxy View (`common/api/views.py`)

```python
@action(detail=False, methods=['post'], url_path='ai-proxy')
def ai_proxy(self, request):
    """
    Proxy endpoint for external AI API calls.
    Frontend sends: { provider, model, messages, temperature, max_tokens, ... }
    Backend forwards to appropriate external API.
    """
    provider = request.data.get('provider')  # 'openai', 'openrouter', 'anthropic', 'kira'
    api_key = request.headers.get('Authorization', '').replace('Bearer ', '')
    
    # Validate provider
    allowed_providers = ['openai', 'openrouter', 'anthropic', 'kira']
    if provider not in allowed_providers:
        return Response({'error': 'Invalid provider'}, status=400)
    
    # Forward request to external API
    # ... implementation
```

### 2. Backend: URL Route (`common/api/urls.py`)
```python
path('ai-proxy/', views.AIProxyView.as_view(), name='ai-proxy')
```

### 3. Frontend: Update AI Service (`geminiService.ts`)

Replace direct `fetch()` calls with proxy calls:
```typescript
// Instead of: fetch('https://kiraai.vn/api/v1/chat/completions', ...)
// Use: fetch('/api/common/ai-proxy/', { provider: 'kira', ... })
```

### 4. Configuration
- Add `AI_PROXY_ENABLED` setting
- Store provider base URLs in Django settings (not frontend)
- Rate limiting on proxy endpoint

## Security Considerations
- ✅ API keys never exposed to frontend (already in Authorization header)
- ✅ Validate provider against allowlist
- ✅ Rate limit per user/IP
- ✅ Log proxy requests for audit
- ✅ Timeout external calls (30s max)

## Providers to Support
| Provider | Base URL | Auth Header |
|----------|----------|-------------|
| OpenAI | https://api.openai.com/v1 | Bearer |
| OpenRouter | https://openrouter.ai/api/v1 | Bearer |
| Anthropic | https://api.anthropic.com/v1 | x-api-key |
| Kira AI | https://kiraai.vn/api/v1 | Bearer |

## Migration Path
1. Deploy backend proxy first
2. Update frontend to use proxy (feature flag)
3. Test with each provider
4. Remove direct external API calls from frontend

## Validation
- [ ] Kira AI calls work from production frontend
- [ ] OpenRouter calls work
- [ ] Anthropic calls work
- [ ] Rate limiting works
- [ ] Error handling for provider failures
- [ ] Request/response logging for debugging