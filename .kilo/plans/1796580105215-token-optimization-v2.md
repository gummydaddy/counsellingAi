# Token Optimization Plan: Reduce Context Variables Per Context Type

## Current Problem
Token usage has increased drastically in both sessions and chat. The current implementation includes too much context for each chat context type, especially when the user only needs domain-specific guidance.

## Root Cause Analysis

### Chat Token Usage (unifiedChatService.ts)
| Context Type | Current Sections Included | Estimated Tokens |
|--------------|--------------------------|------------------|
| general | session_awareness + session_result | ~800-1500 |
| knowledge_base | session_awareness + session_result + KB (3 chunks) | ~1500-2500 |
| medical/psych/career/rel/school | session_awareness + session_result + domain_KB (3 chunks) | ~1500-2500 |
| cross_session | session_awareness + session_result + cross_session (1500 tokens) | ~2500-3500 |

**Problem**: Every context type includes `session_awareness` (full Q&A history or summary) + `session_result` (full result) + domain-specific KB. For a school counselor chat, user doesn't need medical KB or cross-session patterns.

### Session Analysis Token Usage (geminiService.ts:659-676)
- Sends full Q&A history (summarized) + cross-session context
- `analyzeStudentAnswers` includes cross-session context by default
- No per-session-type token budget

## Optimization Strategy

### Phase 1: Chat Context Minimalism (High Impact)

**Principle**: Each context type gets ONLY what it absolutely needs.

| Context Type | Required Context | Remove |
|--------------|------------------|--------|
| **general** | session_awareness (last 3 Q&A only) | session_result, KB, cross-session |
| **knowledge_base** | KB semantic search (3 chunks) only | session_awareness, session_result, domain KB, cross-session |
| **medical** | session_result (minimal: archetype + risk + diagnosis/precautions/medicines) + medical KB | session_awareness, other domain KBs, cross-session |
| **psychological** | session_result (minimal: archetype + risk + root causes/advice) + psych KB | session_awareness, other domain KBs, cross-session |
| **career** | session_result (minimal: archetype + risk + action plan/career paths) + career KB | session_awareness, other domain KBs, cross-session |
| **relationship** | session_result (minimal: archetype + risk + interpersonal strategy) + rel KB | session_awareness, other domain KBs, cross-session |
| **school** | session_result (minimal: archetype + risk + action plan/career paths) + school KB | session_awareness, other domain KBs, cross-session |
| **cross_session** | cross_session patterns (max 1500) only | session_awareness, session_result, domain KBs |

### Phase 2: Session Analysis Optimization (Medium Impact)

**analyzeStudentAnswers** (geminiService.ts:659):
- Add `maxTokens` parameter
- Only include cross-session context for specific session types that benefit
- School/medical: include cross-session baseline
- Career/relationship: minimal cross-session

### Phase 3: Session Awareness Reduction

**buildSessionAwarenessPrompt** (unifiedChatService.ts:138):
- For domain contexts (medical, psychological, etc.): only include last 2 Q&A + result summary
- For general: last 5 Q&A
- Never include full answer history in chat context

## Decisions Confirmed

1. **General context**: NO session_result ✓
2. **Domain contexts**: YES session_result (minimal: archetype + risk + 1 key field) ✓
3. **Cross-session**: Just patterns, NO session_result ✓
4. **Knowledge_base**: Only KB, NO session_result ✓