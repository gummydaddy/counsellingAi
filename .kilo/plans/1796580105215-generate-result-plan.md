# Plan: Add "Generate Result" Button for Incomplete Sessions

## Problem
- Sessions can reach "completed" status without results being generated (AI failure, network error, etc.)
- ResultsView shows "Session In Progress" message when `result` is missing
- No way to regenerate results from existing session data
- Users/counselors need a manual "Generate Result" option

## Solution Overview
Add a new API endpoint to generate results from existing session data, and expose a "Generate Result" button in ResultsView for sessions that have assessment data but no result.

---

## Backend Changes

### 1. Add `generate-result` endpoint to `CounsellingSessionViewSet`
**File**: `common/api/views.py`

```python
@action(detail=True, methods=['post'], url_path='generate-result')
def generate_result(self, request, pk=None):
    """Generate AI analysis result from existing session data."""
    session = self.get_object()
    
    # Validate session has required data
    if not session.assessment_answers:
        return Response(
            {'error': 'No assessment answers found. Cannot generate result.'},
            status=status.HTTP_400_BAD_REQUEST
        )
    
    # Convert stored answers to format expected by AI service
    answers = [
        Answer(questionText=a['questionText'], userResponse=a['userResponse'])
        for a in session.assessment_answers
    ]
    
    # Call AI analysis (reuse existing logic from geminiService)
    # This would be a new service function or imported from the analysis module
    result = await analyze_session_answers(answers, session.session_type, session.user_id)
    
    # Save result
    type_labels = {...}
    label = type_labels.get(session.session_type, session.session_type)
    date = datetime.now().strftime('%b %d')
    archetype = result.get('archetype', '')
    session.title = f'{label} Session{f" — {archetype}" if archetype else ""} ({date})'
    
    session.status = 'completed'
    session.current_step = 'RESULTS'
    session.analysis_completed = True
    session.last_error = None
    session.error_step = None
    session.result = result
    session.save()
    
    # Trigger insight extraction and cross-session analysis
    extract_insights_from_session(session)
    update_cross_session_analysis(session.user_id, session)
    
    return Response(CounsellingSessionSerializer(session).data)
```

### 2. Create shared AI analysis function
**File**: `common/services.py` (new) or add to existing

Extract the `analyzeStudentAnswers` logic from frontend into a shared Python service that can be called from the API.

---

## Frontend Changes

### 3. Modify `ResultsView.tsx` to show "Generate Result" button
**File**: `frontend/components/ResultsView.tsx`

- Remove the early return guard (lines 22-40)
- Show session data (answers, notes) even when result is missing
- Add "Generate Result" button when:
  - `sessionId` is provided
  - `assessment_answers` exist in session
  - `result` is missing or incomplete
- Button calls new `generateResult` function

### 4. Add `generateResult` to `sessionService.ts`
**File**: `frontend/services/session.service.ts`

```typescript
async generateResult(userId: string, sessionId: string): Promise<CounsellingSession | null> {
  const data = await apiRequest<SessionDetailResponse>(
    `${SESSIONS_API_BASE}/${sessionId}/generate-result/`,
    { method: 'POST' }
  );
  return this.mapSessionDetail(data);
}
```

### 5. Update `App.tsx` to pass session data to ResultsView
**File**: `frontend/App.tsx`

- Pass `session` object (with `assessment_answers`, `counselor_notes`, etc.) to ResultsView
- Handle the case where ResultsView triggers result generation and needs to re-render with new result

---

## Data Flow

```
User clicks "Generate Result" in ResultsView
    → sessionService.generateResult(userId, sessionId)
    → POST /api/common/sessions/{id}/generate-result/
    → Backend fetches session.assessment_answers
    → Calls AI analysis (Python port of analyzeStudentAnswers)
    → Saves result to session.result
    → Returns updated session
    → Frontend re-renders ResultsView with result
    → ChatSession also gets updated result
```

---

## Key Considerations

### 1. Session State Requirements
Only allow generation when:
- `session.assessment_answers` exists and has data
- `session.status` is 'completed' OR 'in_progress' with `assessment_completed=true`

### 2. AI Service Reuse
The frontend `analyzeStudentAnswers` (geminiService.ts:659) needs a Python equivalent. Options:
- Port the logic to `common/services.py`
- Call the frontend logic via a subprocess (not recommended)
- Use the same Gemini API from Python

### 3. Error Handling
- If AI generation fails, return error but don't change session status
- Show user-friendly error in ResultsView
- Allow retry

### 4. Permissions
- User can only generate results for their own sessions
- Counselors (if implemented) can generate for assigned sessions

---

## Implementation Order

1. **Backend**: Add `generate-result` endpoint + Python AI analysis function
2. **Frontend**: Add `generateResult` to sessionService
3. **Frontend**: Modify ResultsView to show button and handle generation
4. **Frontend**: Update App.tsx to pass full session data
5. **Test**: Verify flow works for both API and localStorage fallback

---

## Files to Modify

| File | Changes |
|------|---------|
| `common/api/views.py` | Add `generate_result` action |
| `common/services.py` | New: Python AI analysis function |
| `frontend/services/session.service.ts` | Add `generateResult` method |
| `frontend/components/ResultsView.tsx` | Remove guard, add button, handle generation |
| `frontend/App.tsx` | Pass session data to ResultsView |

---

## Validation Steps

1. Create a session, complete assessment, but don't call complete endpoint
2. Navigate to ResultsView - should show "Generate Result" button
3. Click button - should generate result and display it
4. Verify result is saved to backend
5. Verify ChatSession works with new result
6. Test error case: empty assessment_answers → shows error
7. Test retry after failure