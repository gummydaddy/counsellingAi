# Unified Chat System with Context Selection

## Overview
Add a ChatGPT/Claude-style chat interface accessible from:
1. **Session Selection Screen** (new - before starting any session)
2. **Session Chat** (existing - during/after session)
3. **Results View Chat** (existing - after analysis)

With a **context dropdown** to select response context:
- **General** - No session context, general counseling (+ current session awareness if active)
- **Knowledge Base** - Semantic search from ClinicalInsight embeddings + session results context (+ current session awareness if active)
- **Medical** - Medical counseling context (diagnosis, precautions, medications) (+ current session awareness if active)
- **Psychological** - Psychological counseling context (root causes, therapeutic focus, mental patterns) (+ current session awareness if active)
- **Career** - Career counseling context (strategic roadmap, action plans, career paths) (+ current session awareness if active)
- **Relationship** - Relationship counseling context (interpersonal strategy, attachment, communication) (+ current session awareness if active)
- **School** - School counseling context (academic roadmap, learning patterns, future planning) (+ current session awareness if active)
- **Cross Session** - User's historical patterns across all sessions (+ current session awareness if active)

## Current State
- ✅ `ChatSession.tsx` - Chat in ResultsView (session-bound)
- ✅ `chatMemoryService.ts` - LocalStorage-based chat memory per session
- ✅ `KnowledgeBaseService` - Django backend with pgvector semantic search
- ✅ `crossSessionAnalysis` - LocalStorage-based user embeddings
- ✅ `ClinicalInsight` model - User-linked insights with embeddings

## Implementation Plan

### 1. New Types (`frontend/types.ts`)
```typescript
export type ChatContext = 'general' | 'knowledge_base' | 'medical' | 'psychological' | 'career' | 'relationship' | 'school' | 'cross_session';

export interface ChatContextConfig {
  id: ChatContext;
  label: string;
  description: string;
  icon: string;
  requiresSession: boolean;
  requiresResult: boolean;
  sessionType?: SessionType; // For session-type-specific contexts
}

export const CHAT_CONTEXTS: ChatContextConfig[] = [
  { id: 'general', label: 'General Counseling', description: 'Open conversation, no session context', icon: '💬', requiresSession: false, requiresResult: false },
  { id: 'knowledge_base', label: 'Knowledge Base', description: 'Semantic search from clinical insights + your results', icon: '🧠', requiresSession: false, requiresResult: false },
  { id: 'medical', label: 'Medical', description: 'Diagnosis, precautions, medications', icon: '🩺', requiresSession: false, requiresResult: false, sessionType: 'medical' },
  { id: 'psychological', label: 'Psychological', description: 'Root causes, therapeutic focus, mental patterns', icon: '🧠', requiresSession: false, requiresResult: false, sessionType: 'psychological' },
  { id: 'career', label: 'Career', description: 'Strategic roadmap, action plans, career paths', icon: '💼', requiresSession: false, requiresResult: false, sessionType: 'career' },
  { id: 'relationship', label: 'Relationship', description: 'Interpersonal strategy, attachment, communication', icon: '❤️', requiresSession: false, requiresResult: false, sessionType: 'relationship' },
  { id: 'school', label: 'School', description: 'Academic roadmap, learning patterns, future planning', icon: '🎓', requiresSession: false, requiresResult: false, sessionType: 'school' },
  { id: 'cross_session', label: 'Cross-Session Patterns', description: 'Your historical patterns across all sessions', icon: '🔄', requiresSession: false, requiresResult: false },
];
```

### 2. Unified Chat Service (`frontend/services/unifiedChatService.ts`)
- **Input**: userId, sessionId?, context, message
- **Logic**:
  - All contexts include **current session awareness** (answers, progress, counselor notes) if `sessionId` provided
  - `general` → System prompt (compassionate counselor) + current session context
  - `knowledge_base` → Semantic search via `/api/common/insights/semantic-search/` + user's session results (if any) + ClinicalInsight embeddings + current session context
  - `medical` → Medical system prompt + user's medical session results + medical ClinicalInsights + current session context
  - `psychological` → Psychological system prompt + user's psychological session results + psychological ClinicalInsights + current session awareness
  - `career` → Career system prompt + user's career session results + career ClinicalInsights + current session awareness
  - `relationship` → Relationship system prompt + user's relationship session results + relationship ClinicalInsights + current session awareness
  - `school` → School system prompt + user's school session results + school ClinicalInsights + current session awareness
  - `cross_session` → `crossSessionAnalysis.getEnhancedContext()` + user embeddings + all ClinicalInsights + current session awareness
- **Output**: AI response with source attribution (which context was used)

### 3. Chat Context Selector Component (`frontend/components/ChatContextSelector.tsx`)
- Dropdown/button group next to send button
- Shows available contexts based on session/result availability
- Disabled states with tooltips for unavailable contexts
- Persists user preference per session

### 4. General Chat Component (`frontend/components/GeneralChat.tsx`)
- Standalone chat accessible from SessionSelectionScreen
- Full-screen or sidebar layout
- Context selector always visible
- Accepts optional `sessionId` prop for session awareness in all contexts
- No sessionId required for general/knowledge_base/cross_session (but can be passed)

### 5. Enhanced ChatSession (`frontend/components/ChatSession.tsx`)
- Add context selector to header
- Pass context + **current sessionId** to unifiedChatService (for session awareness in all contexts)
- Maintain backward compatibility with existing session-bound chat

### 6. Session Selection Integration
- Add "Start Chat" button to SessionSelectionScreen
- Opens GeneralChat with pre-selected session type context
- Or add chat sidebar to SessionSelectionScreen

### 7. Backend: Chat Proxy Endpoint (needed for CORS)
- `/api/common/ai/chat/` - Proxies to external AI APIs
- Accepts: `{ provider, model, messages, context, ... }`
- Returns: `{ response, tokens, model }`
- Handles: OpenAI, OpenRouter, Anthropic, Kira AI

### 8. Knowledge Base Integration
- Use existing `/api/common/insights/semantic-search/` with embeddings
- Generate query embedding from user message
- Return top-k relevant insights with similarity scores
- Include in prompt as "Relevant Clinical Knowledge"

## Data Flow

```
User Message → Context Selector → UnifiedChatService
    ↓
Context-Specific Context Building (ALL include current session awareness if sessionId provided):
  • General: System prompt (compassionate counselor) + current session context
  • Knowledge Base: Semantic search (user's ClinicalInsights) + latest session results + current session context
  • Medical: Medical system prompt + medical session results + medical ClinicalInsights + current session context
  • Psychological: Psychological system prompt + psychological session results + psychological ClinicalInsights + current session context
  • Career: Career system prompt + career session results + career ClinicalInsights + current session context
  • Relationship: Relationship system prompt + relationship session results + relationship ClinicalInsights + current session context
  • School: School system prompt + school session results + school ClinicalInsights + current session context
  • Cross-Session: crossSessionAnalysis.getEnhancedContext() + user embeddings + all ClinicalInsights + current session context
    ↓
AI Service (via proxy) → Response
    ↓
chatMemoryService.addMessage() (session-bound)
OR localStorage for general chat
```

## UI Locations

| Location | Access | Contexts Available |
|----------|--------|-------------------|
| SessionSelectionScreen | "Chat" button + sidebar | General, Knowledge Base, Medical, Psychological, Career, Relationship, School, Cross-Session |
| SessionSelectionScreen | Session card hover | Session-type-specific context pre-selected |
| Session Chat (in-progress) | ChatSession header | General, Knowledge Base, [Current Session Type], Cross-Session |
| Results View | ChatSession header | General, Knowledge Base, [Result Session Type], Cross-Session |
| Past Session Detail | ChatSession header | General, Knowledge Base, [Session Type], Cross-Session |

## Technical Decisions (Confirmed)

| Decision | Choice | Rationale |
|----------|--------|-----------|
| **Layout** | Sidebar | Persistent access alongside session/results |
| **General Chat Persistence** | localStorage per user | Separate from session-bound chats |
| **Default Context** | Smart default: session-type-specific if in active session, else `general` | Context-aware UX |
| **Knowledge Base** | User-specific (ClinicalInsight.user) | Creates global KB for platform learning; filters by user_id |
| **Cross-Session** | All user sessions (token-optimized via summarization) | Full pattern detection; fallback to same session_type if tokens exceeded |
| **Session-type contexts without session** | System prompt + general KB | Graceful degradation |
| **Current Session Context Scope** | Answers, progress, counselor notes + result if completed | Complete awareness |
| **Mobile** | Bottom sheet | Touch-friendly |
| **Streaming** | Implement streaming responses | Real-time feel |
| **Context Icons in Bubbles** | Show icon (💬🧠🩺💼❤️🎓🔄) per message | Transparency |

## Validation Scenarios

| Scenario | Expected Behavior |
|----------|-------------------|
| New user, no sessions | General, Knowledge Base, Medical, Psychological, Career, Relationship, School, Cross-Session (all available, but KB/cross-session will be empty; no current session context) |
| User in medical session, no results | All 8 contexts; Medical context + current session answers/notes |
| User completed psychological session | All 8 contexts; "Psychological" context references root causes + current session if different |
| User selects "Knowledge Base" context | Response cites relevant ClinicalInsight patterns + latest session results + current session context |
| User selects "Medical" context (no medical session) | Uses medical system prompt + general knowledge; notes no personal medical session; includes current session if active |
| User switches context mid-chat | New messages use new context; history preserved; current session awareness maintained |
| User selects "Cross-Session" | References patterns across all session types + current session context |
| User in school session, selects "Career" context | Career system prompt + career KB + current school session answers/notes |

## File Changes Required

### New Files
- `frontend/types.ts` - Add ChatContext types
- `frontend/services/unifiedChatService.ts` - Core chat logic
- `frontend/components/ChatContextSelector.tsx` - Context dropdown
- `frontend/components/GeneralChat.tsx` - Standalone chat
- `frontend/components/SessionSelectionScreen.tsx` - Add chat access

### Modified Files
- `frontend/components/ChatSession.tsx` - Add context selector
- `frontend/services/geminiService.ts` - Add proxy support
- `frontend/App.tsx` - Route for GeneralChat
- `common/api/views.py` - Add AI proxy endpoint

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| CORS on external AI APIs | Implement Django proxy endpoint first |
| Token limits with rich contexts | Use chatMemoryService summarization; truncate KB results to top-3 |
| Context switching confusion | Visual indicator of active context; preserve message history |
| Performance on mobile | Lazy-load KB embeddings; debounce context switching |
| Data privacy | All context building client-side; only API keys sent to proxy |