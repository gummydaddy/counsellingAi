# Plan: Fix ResultsView Unlock & Kira AI JSON Error

## Issues to Fix

### 1. ResultsView Still "Locked"
**Current State**: ResultsView has a guard at lines 35-52 that shows "Session In Progress" when:
- No result (`hasResult = false`) AND
- Can't generate (`canGenerateResult = false`)

This happens when there's no `sessionId`, no `userId`, or no `answers`. The user wants the result section **completely unlocked** - always accessible, showing whatever data exists.

### 2. Kira AI "Invalid JSON Response" Error
**Root Cause**: 
- `common/services.py` detects Kira as a provider (lines 39-40, 57-58)
- But `analyze_session()` method (lines 284-311) only handles: gemini, openrouter, openai, groq, anthropic
- Kira falls through to `else` branch → raises "Provider kira not supported"
- The error message "invalid JSON response from kira" suggests either:
  a) The frontend geminiService.ts is being called instead (which has Kira support but may return malformed JSON)
  b) There's a partial Kira implementation somewhere

**Frontend geminiService.ts** has `_generateKira` method (lines 507-561) that uses `response_format: { type: "json_object" }` but Kira API may not support this format.

## Proposed Fixes

### Fix 1: Unlock ResultsView Completely
**File**: `frontend/components/ResultsView.tsx`
- Remove the "Session In Progress" guard (lines 35-52)
- Always render the ResultsView with available data
- Show "Generate Result" button when `answers.length > 0` and `!hasResult`
- Show result data when `hasResult`
- Show session info (answers, notes) even without result

### Fix 2: Fix Kira AI Support in Backend
**File**: `common/services.py`
- Add `_call_kira` method similar to other providers
- Handle Kira's API format (OpenAI-compatible at `https://kiraai.vn/api/v1`)
- **Critical**: Kira may not support `response_format: { type: "json_object" }` - need to test without it
- Add kira to the provider handling in `analyze_session()` (after line 298)

### Fix 3: Provider Fallback Chain
**File**: `common/services.py`
- If primary provider fails (Kira returns invalid JSON), automatically fall back to next available provider
- Add retry logic with provider switching

---

## Implementation Plan

### Task 1: Unlock ResultsView (frontend/components/ResultsView.tsx)
- Remove lines 35-52 (the "Session In Progress" early return)
- Modify the "canGenerateResult" logic to just check `answers.length > 0 && !hasResult`
- Always render the main ResultsView layout
- Conditionally show: result data OR generate button OR session info

### Task 2: Add Kira Support to Backend (common/services.py)
- Add `_call_kira` method
- Add 'kira' to provider handling in `analyze_session()`
- Test without `response_format: json_object` if Kira doesn't support it

### Task 3: Add Provider Fallback (common/services.py)
- Create ordered provider list: [primary, gemini, openrouter, groq, openai, anthropic]
- Try each until one succeeds
- Log which provider was used

---

## Questions for Clarification

1. **Should Kira be the primary provider or a fallback?** The current config prioritizes keys in order: gemini → openrouter → openai → anthropic → groq → kira. Should we keep this order?

2. **What's the Kira API key format?** The detection uses `kira_` prefix. Is this correct for the user's Kira API key?

3. **Does Kira API support `response_format: { type: "json_object" }`**? The frontend uses it but it may cause the "invalid JSON" error if Kira doesn't support it.

4. **Should we also fix the frontend geminiService.ts Kira implementation?** The error might be coming from frontend calls too.

---

## Files to Modify

| File | Changes |
|------|---------|
| `frontend/components/ResultsView.tsx` | Remove guard, always render |
| `common/services.py` | Add Kira support, provider fallback |