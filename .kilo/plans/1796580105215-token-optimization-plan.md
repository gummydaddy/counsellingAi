# Token Optimization Plan for MindPath AI Counseling System

## Current State Analysis

### Token Usage Hotspots Identified

| Component | Current Behavior | Estimated Tokens/Request |
|-----------|-----------------|-------------------------|
| **ChatSession** | Full context + 10 recent messages + session awareness + KB context | 3,000-8,000 |
| **GeneralChat** | Same as ChatSession + cross-session embedding | 3,000-10,000 |
| **UnifiedChatService** | Appends ALL context types (KB + session-type + cross-session + session awareness) | 4,000-12,000 |
| **KnowledgeBase** | Returns full context strings (20 insights × ~200 tokens each) | 2,000-4,000 |
| **CrossSessionAnalysis** | Returns full embedding + insights + session baselines | 1,500-3,000 |
| **System Prompts** | Verbose role definitions (500-800 tokens each) | 500-800 |
| **Gemini QA Summarization** | Keeps first 2 + last 3, summarizes middle | 1,500 max |

---

## Phase 1: Quick Wins (Week 1) - Low Risk, High Impact

### 1.1 System Prompt Compression
- **Current**: 500-800 tokens per context type
- **Target**: 150-250 tokens per context type
- **Action**: Rewrite all 8 SYSTEM_PROMPTS to be concise while preserving role identity
- **File**: `frontend/services/unifiedChatService.ts:25-52`

### 1.2 Context Budget Enforcement in UnifiedChatService
- **Current**: Unlimited context concatenation
- **Target**: Hard token budget per context type
- **Action**: Add `MAX_CONTEXT_TOKENS = 2000` budget, truncate/prioritize context sections
- **File**: `frontend/services/unifiedChatService.ts:175-235`

### 1.3 KnowledgeBase Context Truncation
- **Current**: Returns full context (20 insights × full text)
- **Target**: Top 3-5 most relevant insights only
- **Action**: Limit `getLearningContext` to top 3 insights by confidence_score
- **File**: `frontend/services/knowledgeBaseService.ts:105-115`

### 1.4 Cross-Session Context Prioritization
- **Current**: Returns embedding + ALL insights + session baselines
- **Target**: Top 3 insights + embedding summary only
- **Action**: Add `maxTokens` parameter to `getEnhancedContext`
- **File**: `frontend/services/crossSessionAnalysis.ts:298-340`

---

## Phase 2: Structural Optimizations (Week 2) - Medium Risk, High Impact

### 2.1 Smart Context Selection (RAG-style)
Instead of appending ALL context types, select ONLY the most relevant:

```typescript
// New strategy per context type:
'general'      -> system_prompt + session_awareness (budget: 1500)
'knowledge_base' -> system_prompt + top_3_KB_chunks + session_awareness (budget: 2000)
'medical'      -> system_prompt + medical_KB_chunks + session_awareness (budget: 2000)
'cross_session' -> system_prompt + top_3_cross_insights + embedding_summary (budget: 2500)
```

### 2.2 Session Awareness Token Budgeting
- **Current**: Includes ALL answers (up to 20+ Q&A pairs)
- **Target**: Last 5 answers + summary of earlier ones
- **Action**: Modify `buildSessionAwarenessPrompt` to use `aiService.summarizeQA()`

### 2.3 Embedding-Based Context Retrieval
- **Current**: Fetches full KB context for session type
- **Target**: Semantic search with query embedding → top-k chunks
- **Action**: Use `KnowledgeBaseService.semanticSearch()` with user message embedding
- **Requires**: Generate embedding for user message (cheap: text-embedding-3-small)

### 2.4 Context Caching Layer
- **Current**: Rebuilds full context on every message
- **Target**: Cache context per (userId, sessionId, contextType) with TTL
- **Action**: Add in-memory + localStorage cache with invalidation on new messages

---

## Phase 3: Advanced Optimizations (Week 3) - Higher Risk, Maximum Impact

### 3.1 Hierarchical Summarization
```
Level 1 (per message):    ~50 tokens  - raw message
Level 2 (per 10 msgs):    ~200 tokens - conversation segment summary  
Level 3 (per session):    ~500 tokens - session summary + key decisions
Level 4 (cross-session):  ~800 tokens - user profile + patterns + trends
```
Only include Level 1-2 in active context, reference Level 3-4 via citations.

### 3.2 Dynamic Context Pruning
- Track which context sections were actually cited in responses
- Drop unused sections after N turns
- Use attention/importance scoring

### 3.3 Model-Specific Optimization
- **Gemini**: Use native `responseSchema` (no JSON in prompt)
- **OpenAI/Claude**: Use `response_format: {type: "json_object"}` + compact schemas
- **All**: Set `max_tokens` per task type (already partially done)

### 3.4 Streaming with Early Token Estimation
- Estimate tokens before sending request
- If > budget, auto-truncate lowest-priority context
- Return token usage metadata for monitoring

---

## Phase 4: Infrastructure & Monitoring (Week 4)

### 4.1 Token Usage Dashboard
- Log: `input_tokens`, `output_tokens`, `context_breakdown` per request
- Track by: context_type, session_type, user_id
- Alert when avg tokens/request > threshold

### 4.2 Prompt Template Versioning
- Store prompt templates in DB with versioning
- A/B test compressed vs verbose prompts
- Rollback capability

### 4.3 Embedding Pipeline for KB
- Pre-compute embeddings for all ClinicalInsights
- Store in pgvector for semantic search
- Batch update on new insights

---

## Implementation Priority Matrix

| Optimization | Effort | Impact | Risk | Phase |
|--------------|--------|--------|------|-------|
| System prompt compression | Low | High | Low | 1 |
| Context budget enforcement | Low | High | Low | 1 |
| KB context truncation | Low | High | Low | 1 |
| Cross-session truncation | Low | Medium | Low | 1 |
| Smart context selection | Medium | Very High | Medium | 2 |
| Session awareness summarization | Medium | High | Low | 2 |
| Embedding-based retrieval | Medium | Very High | Medium | 2 |
| Context caching | Medium | High | Low | 2 |
| Hierarchical summarization | High | Very High | High | 3 |
| Dynamic pruning | High | High | High | 3 |
| Token monitoring | Medium | Medium | Low | 4 |

---

## Target Token Budgets

| Context Type | Current Avg | Target Budget | Reduction |
|--------------|-------------|---------------|-----------|
| general | ~3,500 | 1,500 | 57% |
| knowledge_base | ~6,000 | 2,000 | 67% |
| medical/psych/career/rel/school | ~5,500 | 2,000 | 64% |
| cross_session | ~7,000 | 2,500 | 64% |
| **Overall Average** | **~5,000** | **~1,900** | **62%** |

---

## Key Files to Modify

1. `frontend/services/unifiedChatService.ts` - Core context building logic
2. `frontend/services/chatMemoryService.ts` - Summarization thresholds
3. `frontend/services/knowledgeBaseService.ts` - KB retrieval limits
4. `frontend/services/crossSessionAnalysis.ts` - Cross-session context limits
5. `frontend/services/geminiService.ts` - Schema optimization, token limits
6. `frontend/services/embeddingService.ts` (new) - Query embedding generation
7. `frontend/services/contextCache.ts` (new) - Context caching layer

---

## Validation Plan

1. **Unit Tests**: Token counting accuracy for each context builder
2. **Integration Tests**: End-to-end token budget enforcement
3. **Load Tests**: Measure token usage under realistic conversation flows
4. **A/B Testing**: Compare response quality (compressed vs full context)
5. **Monitoring**: Real-time token usage dashboard

---

## Open Questions for Decision

1. **What's the acceptable quality threshold?** - Need to define evaluation criteria for "good enough" responses with compressed context
2. **Embedding model choice?** - text-embedding-3-small (cheap) vs 3-large (better) vs local?
3. **Cache TTL?** - How long before context becomes stale? (Suggest: 5 min for active chat, 1 hr for idle)
4. **Fallback behavior?** - When token budget exceeded, which context to drop first?
5. **Streaming support?** - Does token estimation need to work with streaming responses?