"""API views for Clinical Insights and Counselling Sessions."""

from rest_framework import viewsets, status, filters
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.response import Response
from rest_framework.permissions import AllowAny
from django.db.models import Count
from django.utils import timezone
from django.conf import settings
import requests
import json
import os

from common.models import ClinicalInsight, CounsellingSession
from .serializers import (
    ClinicalInsightSerializer,
    ClinicalInsightCreateSerializer,
    ClinicalInsightStatsSerializer,
    CounsellingSessionSerializer,
    CounsellingSessionListSerializer,
)


class ClinicalInsightViewSet(viewsets.ModelViewSet):
    """ViewSet for ClinicalInsight model with semantic search support."""

    queryset = ClinicalInsight.objects.all()
    serializer_class = ClinicalInsightSerializer
    filter_backends = [filters.OrderingFilter, filters.SearchFilter]
    search_fields = ['pattern', 'recommendation']
    ordering_fields = ['created_at', 'confidence_score', 'usage_count']
    ordering = ['-created_at']

    def get_serializer_class(self):
        if self.action == 'create':
            return ClinicalInsightCreateSerializer
        return ClinicalInsightSerializer

    def get_queryset(self):
        queryset = ClinicalInsight.objects.all()

        # Filter by session type
        session_type = self.request.query_params.get('session_type')
        if session_type:
            queryset = queryset.filter(session_type=session_type)

        # Filter by minimum confidence
        min_confidence = self.request.query_params.get('min_confidence')
        if min_confidence:
            queryset = queryset.filter(confidence_score__gte=float(min_confidence))

        # Filter by user
        user = self.request.user
        if user.is_authenticated:
            queryset = queryset.filter(user=user)

        return queryset

    def perform_create(self, serializer):
        """Create insight with optional embedding."""
        embedding = serializer.validated_data.pop('embedding', None)
        insight = serializer.save(user=self.request.user if self.request.user.is_authenticated else None)
        if embedding:
            insight.set_embedding(embedding)
            insight.save(update_fields=['embedding'])
        return insight

    @action(detail=False, methods=['get'], url_path='stats')
    def stats(self, request):
        """Get statistics about stored insights."""
        queryset = self.get_queryset()
        total = queryset.count()

        by_type = dict(
            queryset.values('session_type')
            .annotate(count=Count('id'))
            .values_list('session_type', 'count')
        )

        if total < 5:
            level = 'Novice'
        elif total < 15:
            level = 'Practitioner'
        else:
            level = 'Senior Specialist'

        serializer = ClinicalInsightStatsSerializer({
            'total_sessions_learned': total,
            'experience_level': level,
            'by_session_type': by_type,
        })
        return Response(serializer.data)

    @action(detail=False, methods=['get'], url_path='context/(?P<session_type>[^/.]+)')
    def context(self, request, session_type=None):
        """Get learning context for a session type (used by AI service)."""
        limit = int(request.query_params.get('limit', 3))
        insights = ClinicalInsight.objects.filter(
            session_type=session_type
        ).order_by('-confidence_score', '-created_at')[:limit]

        if not insights.exists():
            return Response({'context': ''})

        context_lines = [
            f"PREVIOUS LEARNINGS FROM SUCCESSFUL SESSIONS (Session Type: {session_type}):"
        ]
        for idx, insight in enumerate(insights, 1):
            context_lines.append(
                f"{idx}. Observed Pattern: {insight.pattern}. Clinical Rule: {insight.recommendation}"
            )
        context_lines.append("")
        context_lines.append("INSTRUCTION: Use these past patterns to make your current analysis more precise.")

        return Response({'context': '\n'.join(context_lines)})

    @action(detail=False, methods=['post'], url_path='semantic-search')
    def semantic_search(self, request):
        """Semantic search using pgvector (PostgreSQL) or Python fallback (SQLite)."""
        query_embedding = request.data.get('embedding')
        session_type = request.data.get('session_type')
        limit = request.data.get('limit', 5)
        threshold = request.data.get('threshold', 0.7)
        user_id = request.data.get('user_id')

        if not query_embedding:
            return Response(
                {'error': 'embedding is required'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Check database vendor
        from django.db import connection
        vendor = connection.vendor  # 'postgresql' or 'sqlite'

        if vendor == 'postgresql':
            return self._semantic_search_postgresql(
                query_embedding, session_type, limit, threshold, user_id
            )
        else:
            return self._semantic_search_sqlite(
                query_embedding, session_type, limit, threshold, user_id
            )

    def _semantic_search_postgresql(self, query_embedding, session_type, limit, threshold, user_id):
        """PostgreSQL pgvector similarity search."""
        from django.db import connection
        import struct

        query_vector = struct.pack(f'{len(query_embedding)}f', *query_embedding)

        with connection.cursor() as cursor:
            sql = '''
                SELECT id, session_type, pattern, recommendation, confidence_score,
                       1 - (embedding <=> %s::vector) as similarity
                FROM common_clinicalinsight
                WHERE embedding IS NOT NULL
            '''
            params = [query_vector]

            if session_type:
                sql += ' AND session_type = %s'
                params.append(session_type)

            if user_id:
                sql += ' AND user_id = %s'
                params.append(user_id)

            sql += ' AND (1 - (embedding <=> %s::vector)) > %s'
            params.extend([query_vector, threshold])

            sql += ' ORDER BY embedding <=> %s::vector LIMIT %s'
            params.extend([query_vector, limit])

            cursor.execute(sql, params)
            rows = cursor.fetchall()

        results = []
        for row in rows:
            results.append({
                'id': row[0],
                'session_type': row[1],
                'pattern': row[2],
                'recommendation': row[3],
                'confidence_score': row[4],
                'similarity': float(row[5]),
            })

        return Response({'results': results})

    def _semantic_search_sqlite(self, query_embedding, session_type, limit, threshold, user_id):
        """SQLite fallback: fetch all embeddings and compute cosine similarity in Python."""
        from django.db import connection
        import math

        # Build query to fetch all relevant insights with embeddings
        sql = '''
            SELECT id, session_type, pattern, recommendation, confidence_score, embedding
            FROM common_clinicalinsight
            WHERE embedding IS NOT NULL
        '''
        params = []

        if session_type:
            sql += ' AND session_type = %s'
            params.append(session_type)

        if user_id:
            sql += ' AND user_id = %s'
            params.append(user_id)

        with connection.cursor() as cursor:
            cursor.execute(sql, params)
            rows = cursor.fetchall()

        # Compute cosine similarity in Python
        query_norm = math.sqrt(sum(v * v for v in query_embedding))
        if query_norm == 0:
            return Response({'results': []})

        results = []
        for row in rows:
            insight_id, stype, pattern, recommendation, confidence_score, embedding_blob = row
            if not embedding_blob:
                continue

            # Unpack binary embedding
            import struct
            dim = len(embedding_blob) // 4
            try:
                embedding = struct.unpack(f'{dim}f', embedding_blob)
            except struct.error:
                continue

            # Cosine similarity
            dot_product = sum(a * b for a, b in zip(query_embedding, embedding))
            embedding_norm = math.sqrt(sum(v * v for v in embedding))
            if embedding_norm == 0:
                continue

            similarity = dot_product / (query_norm * embedding_norm)

            if similarity >= threshold:
                results.append({
                    'id': insight_id,
                    'session_type': stype,
                    'pattern': pattern,
                    'recommendation': recommendation,
                    'confidence_score': confidence_score,
                    'similarity': float(similarity),
                })

        # Sort by similarity descending and limit
        results.sort(key=lambda x: x['similarity'], reverse=True)
        results = results[:limit]

        return Response({'results': results})

    @action(detail=True, methods=['post'], url_path='increment-usage')
    def increment_usage(self, request, pk=None):
        """Increment usage count when insight is used."""
        insight = self.get_object()
        insight.usage_count += 1
        insight.save(update_fields=['usage_count', 'updated_at'])
        return Response({'usage_count': insight.usage_count})


class CounsellingSessionViewSet(viewsets.ModelViewSet):
    """ViewSet for CounsellingSession model."""

    queryset = CounsellingSession.objects.all()
    filter_backends = [filters.OrderingFilter, filters.SearchFilter]
    ordering_fields = ['created_at', 'updated_at', 'status']
    ordering = ['-updated_at']

    def get_serializer_class(self):
        if self.action == 'list':
            return CounsellingSessionListSerializer
        return CounsellingSessionSerializer

    def get_queryset(self):
        # Users can only see their own sessions
        user = self.request.user
        if user.is_authenticated:
            return CounsellingSession.objects.filter(user=user)
        return CounsellingSession.objects.none()

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)

    @action(detail=False, methods=['get'], url_path='stats')
    def stats(self, request):
        """Get statistics about user's sessions."""
        queryset = self.get_queryset()
        total = queryset.count()
        completed = queryset.filter(status='completed').count()
        in_progress = queryset.filter(status='in_progress').count()

        by_type = dict(
            queryset.values('session_type')
            .annotate(count=Count('id'))
            .values_list('session_type', 'count')
        )

        return Response({
            'total_sessions': total,
            'completed_sessions': completed,
            'in_progress_sessions': in_progress,
            'by_session_type': by_type,
        })

    @action(detail=True, methods=['post'], url_path='retry')
    def retry(self, request, pk=None):
        """Retry session from a specific step."""
        session = self.get_object()
        step = request.data.get('step')
        
        if not step:
            return Response(
                {'error': 'step is required'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Reset progress from the failed step onwards
        new_progress = {
            'current_step': step,
            'phase1_generated': False,
            'mcq_completed': False,
            'assessment_completed': False,
            'analysis_completed': False,
            'last_error': None,
            'error_step': None,
            'assessment_phase': 'INITIAL',
            'current_question_index': 0,
            'assessment_questions': [],
        }

        # Preserve completed phases before the retry step
        step_order = ['WELCOME', 'SESSION_SELECTION', 'NOTES_PROMPT', 'NOTES_INPUT', 'MCQ_PHASE', 'GENERATING_PHASE1', 'ASSESSMENT', 'ANALYZING', 'RESULTS', 'ERROR']
        try:
            step_index = step_order.index(step)
        except ValueError:
            step_index = 0

        if step_index > step_order.index('MCQ_PHASE'):
            new_progress['mcq_completed'] = session.mcq_completed
        if step_index > step_order.index('GENERATING_PHASE1'):
            new_progress['phase1_generated'] = session.phase1_generated
        if step_index > step_order.index('ASSESSMENT'):
            new_progress['assessment_completed'] = session.assessment_completed
            new_progress['assessment_phase'] = session.assessment_phase
            new_progress['current_question_index'] = session.current_question_index
            new_progress['assessment_questions'] = session.assessment_questions
        elif step == 'ASSESSMENT':
            new_progress['assessment_phase'] = session.assessment_phase
            new_progress['current_question_index'] = session.current_question_index
            new_progress['assessment_questions'] = session.assessment_questions
        if step_index > step_order.index('ANALYZING'):
            new_progress['analysis_completed'] = session.analysis_completed

        session.status = 'in_progress'
        for key, value in new_progress.items():
            setattr(session, key, value)
        session.save()

        return Response(CounsellingSessionSerializer(session).data)

    @action(detail=True, methods=['post'], url_path='complete')
    def complete(self, request, pk=None):
        """Complete a session with results."""
        session = self.get_object()
        result = request.data.get('result')

        if not result:
            return Response(
                {'error': 'result is required'},
                status=status.HTTP_400_BAD_REQUEST
            )

        # Generate title based on result
        type_labels = {
            'school': 'Academic',
            'medical': 'Medical',
            'psychological': 'Psychological',
            'career': 'Career',
            'relationship': 'Relationship',
        }
        label = type_labels.get(session.session_type, session.session_type)
        from datetime import datetime
        date = datetime.now().strftime('%b %d')
        archetype = result.get('archetype', '') if isinstance(result, dict) else ''
        archetype_str = f' — {archetype}' if archetype else ''
        session.title = f'{label} Session{archetype_str} ({date})'

        session.status = 'completed'
        session.current_step = 'RESULTS'
        session.analysis_completed = True
        session.last_error = None
        session.error_step = None
        session.result = result
        session.save()

        return Response(CounsellingSessionSerializer(session).data)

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
            {'questionText': a.get('questionText', ''), 'userResponse': a.get('userResponse', '')}
            for a in session.assessment_answers
        ]
        
        # Call AI analysis
        try:
            from common.services import analyze_session_answers
            result = analyze_session_answers(answers, session.session_type, str(session.user_id) if session.user_id else None)
        except Exception as e:
            return Response(
                {'error': f'AI analysis failed: {str(e)}'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )
        
        # Generate title based on result
        type_labels = {
            'school': 'Academic',
            'medical': 'Medical',
            'psychological': 'Psychological',
            'career': 'Career',
            'relationship': 'Relationship',
        }
        label = type_labels.get(session.session_type, session.session_type)
        from datetime import datetime
        date = datetime.now().strftime('%b %d')
        archetype = result.get('archetype', '') if isinstance(result, dict) else ''
        archetype_str = f' — {archetype}' if archetype else ''
        session.title = f'{label} Session{archetype_str} ({date})'
        
        session.status = 'completed'
        session.current_step = 'RESULTS'
        session.analysis_completed = True
        session.last_error = None
        session.error_step = None
        session.result = result
        session.save()
        
        # Trigger insight extraction and cross-session analysis asynchronously
        try:
            from common.tasks import extract_insights_task
            extract_insights_task.delay(str(session.id))
        except ImportError:
            # Celery not configured, run synchronously
            try:
                from common.services import InsightExtractionService
                InsightExtractionService.extract_from_session(session)
            except Exception:
                pass
        
        try:
            from common.services import CrossSessionAnalysisService
            CrossSessionAnalysisService.update_user_embedding(str(session.user_id), session)
        except Exception:
            pass
        
        return Response(CounsellingSessionSerializer(session).data)



# ---------------------------------------------------------------------------
# Authenticated AI gateway views (all LLM traffic goes through common.ai_gateway)
# ---------------------------------------------------------------------------

import re as _re

from rest_framework.permissions import IsAuthenticated
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.decorators import throttle_classes

from common.ai_gateway import run_chat, run_operation
from common.throttles import SubscriptionQuotaThrottle, record_tokens, get_quota_remaining

AI_MAX_MESSAGES = 40
AI_MAX_MESSAGE_CHARS = 8000
AI_MAX_TOTAL_CHARS = 20000
AI_MAX_PAYLOAD_BYTES = 200000
ALLOWED_OPERATIONS = {'questions', 'rapport', 'deep_dive', 'analysis', 'meta_insight'}
ALLOWED_SESSION_TYPES = {'school', 'medical', 'psychological', 'career', 'relationship'}


def _payload_too_large(request) -> bool:
    try:
        return len(request.body or b'') > AI_MAX_PAYLOAD_BYTES
    except Exception:
        return False


def _clean_messages(messages):
    if not isinstance(messages, list) or not messages:
        return None, 'messages are required'
    if len(messages) > AI_MAX_MESSAGES:
        return None, f'too many messages (max {AI_MAX_MESSAGES})'
    clean = []
    total = 0
    for msg in messages:
        if not isinstance(msg, dict):
            return None, 'invalid message'
        role = msg.get('role')
        if role not in ('user', 'assistant'):
            continue
        content = msg.get('content')
        if not isinstance(content, str) or not content.strip():
            continue
        if len(content) > AI_MAX_MESSAGE_CHARS:
            return None, f'message too long (max {AI_MAX_MESSAGE_CHARS} chars)'
        total += len(content)
        if total > AI_MAX_TOTAL_CHARS:
            return None, f'total message length too large (max {AI_MAX_TOTAL_CHARS} chars)'
        clean.append({'role': role, 'content': content})
    if not clean:
        return None, 'no valid user/assistant messages'
    return clean, None


@api_view(['POST'])
@permission_classes([IsAuthenticated])
@throttle_classes([ScopedRateThrottle, SubscriptionQuotaThrottle])
def ai_chat_proxy(request):
    """Authenticated AI chat endpoint. Ignores client provider/model."""
    if _payload_too_large(request):
        return Response({'error': 'Payload too large'}, status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)

    messages, error = _clean_messages(request.data.get('messages', []))
    if error:
        return Response({'error': error}, status=status.HTTP_400_BAD_REQUEST)

    session_type = request.data.get('session_type')
    if session_type and session_type not in ALLOWED_SESSION_TYPES:
        session_type = None

    try:
        result, meta = run_chat(
            messages, user=request.user, session_type=session_type, return_meta=True
        )
    except Exception as exc:
        return Response({'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

    record_tokens(request.user, meta.get('tokens', 0))
    return Response({
        'response': result.get('response', ''),
        'model': meta.get('model', ''),
        'provider': meta.get('provider', ''),
        'tokens': meta.get('tokens', 0),
        'quota': get_quota_remaining(request.user),
    })


ai_chat_proxy.cls.throttle_scope = 'ai_chat'


@api_view(['POST'])
@permission_classes([IsAuthenticated])
@throttle_classes([ScopedRateThrottle, SubscriptionQuotaThrottle])
def ai_operation(request):
    """Run a named AI operation. Client never selects provider or model."""
    if _payload_too_large(request):
        return Response({'error': 'Payload too large'}, status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)

    operation = request.data.get('operation')
    if operation not in ALLOWED_OPERATIONS:
        return Response({'error': 'unsupported operation'}, status=status.HTTP_400_BAD_REQUEST)

    session_type = request.data.get('session_type')
    if session_type not in ALLOWED_SESSION_TYPES:
        return Response({'error': 'invalid session_type'}, status=status.HTTP_400_BAD_REQUEST)

    payload = request.data.get('payload') or {}
    if not isinstance(payload, dict):
        return Response({'error': 'payload must be an object'}, status=status.HTTP_400_BAD_REQUEST)

    try:
        result, meta = run_operation(
            operation, payload, user=request.user, session_type=session_type, return_meta=True
        )
    except Exception as exc:
        return Response({'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

    record_tokens(request.user, meta.get('tokens', 0))
    return Response(result)


ai_operation.cls.throttle_scope = 'ai_operation'


@api_view(['POST'])
@permission_classes([IsAuthenticated])
@throttle_classes([ScopedRateThrottle, SubscriptionQuotaThrottle])
def ai_session_operation(request, session_id, operation):
    """Run an AI operation against a session the requesting user owns."""
    if operation not in ALLOWED_OPERATIONS:
        return Response({'error': 'unsupported operation'}, status=status.HTTP_400_BAD_REQUEST)
    if _payload_too_large(request):
        return Response({'error': 'Payload too large'}, status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)

    try:
        session = CounsellingSession.objects.get(id=session_id, user=request.user)
    except CounsellingSession.DoesNotExist:
        return Response({'error': 'session not found'}, status=status.HTTP_404_NOT_FOUND)

    payload = {
        'answers': session.assessment_answers or [],
        'counselor_notes': session.counselor_notes,
        'mcq_answers': session.mcq_answers or [],
    }
    extra = request.data.get('payload') if isinstance(request.data, dict) else None
    if isinstance(extra, dict):
        payload.update(extra)

    try:
        result, meta = run_operation(
            operation,
            payload,
            user=request.user,
            session_type=session.session_type,
            return_meta=True,
        )
    except Exception as exc:
        return Response({'error': str(exc)}, status=status.HTTP_502_BAD_GATEWAY)

    record_tokens(request.user, meta.get('tokens', 0))
    return Response(result)


ai_session_operation.cls.throttle_scope = 'ai_operation'
