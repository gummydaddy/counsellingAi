"""Compatibility layer: AI analysis now delegates to the server-side gateway."""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from common.ai_gateway import run_operation


class AIAnalysisService:
    """Thin wrapper kept for existing imports."""

    def analyze_session(
        self,
        answers: List[Dict[str, Any]],
        session_type: str,
        user_id: Optional[str] = None,
        user=None,
    ) -> Dict[str, Any]:
        return run_operation(
            "analysis",
            {"answers": answers, "user_id": user_id},
            user=user,
            session_type=session_type,
        )


ai_analysis_service = AIAnalysisService()


def analyze_session_answers(
    answers: List[Dict[str, Any]],
    session_type: str,
    user_id: Optional[str] = None,
    user=None,
) -> Dict[str, Any]:
    """Analyze session answers and return the complete result."""
    return ai_analysis_service.analyze_session(
        answers, session_type, user_id=user_id, user=user
    )
