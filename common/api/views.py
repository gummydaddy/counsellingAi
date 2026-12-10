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
    permission_classes = []  # Adjust for production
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
    permission_classes = []  # Adjust for production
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
        
        # Call AI analysis with RESULT_API_KEY
        try:
            from common.services import analyze_session_answers
            result = analyze_session_answers(answers, session.session_type, str(session.user_id) if session.user_id else None, task_type='generate-result')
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


@api_view(['POST'])
@permission_classes([AllowAny])
def ai_chat_proxy(request):
    """
    Proxy endpoint for AI chat requests to avoid CORS issues.
    Accepts: { provider, model, messages, context, temperature, max_tokens, task_type }
    Returns: { response, tokens, model }
    Handles: OpenAI, OpenRouter, Anthropic, Kira AI, Google Gemini
    task_type: 'chat' | 'analyze' | 'generate-result' | 'default' - determines which API key to use
    """
    try:
        provider = request.data.get('provider', 'gemini')
        model = request.data.get('model')
        messages = request.data.get('messages', [])
        temperature = request.data.get('temperature', 0.7)
        max_tokens = request.data.get('max_tokens', 2000)
        stream = request.data.get('stream', False)
        task_type = request.data.get('task_type', 'default')  # 'chat' | 'analyze' | 'generate-result' | 'default'
        
        if not messages:
            return Response(
                {'error': 'messages are required'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        # Get API keys from environment with task-specific keys
        api_keys = {
            'gemini': os.environ.get('GEMINI_API_KEY') or getattr(settings, 'GEMINI_API_KEY', ''),
            'openrouter': os.environ.get('OPENROUTER_API_KEY') or getattr(settings, 'OPENROUTER_API_KEY', ''),
            'openai': os.environ.get('OPENAI_API_KEY') or getattr(settings, 'OPENAI_API_KEY', ''),
            'anthropic': os.environ.get('ANTHROPIC_API_KEY') or getattr(settings, 'ANTHROPIC_API_KEY', ''),
            'groq': os.environ.get('GROQ_API_KEY') or getattr(settings, 'GROQ_API_KEY', ''),
            'kira': os.environ.get('KIRA_API_KEY') or getattr(settings, 'KIRA_API_KEY', ''),
            # Task-specific keys
            'chat': os.environ.get('CHAT_API_KEY') or getattr(settings, 'CHAT_API_KEY', ''),
            'analyze': os.environ.get('SESSION_API_KEY') or getattr(settings, 'SESSION_API_KEY', ''),
            'generate-result': os.environ.get('RESULT_API_KEY') or getattr(settings, 'RESULT_API_KEY', ''),
        }
        
        # Determine which key to use based on task_type
        task_key = api_keys.get(task_type)
        if task_key:
            # Use task-specific key with auto-detected provider
            from common.services import AIAnalysisService
            service = AIAnalysisService()
            provider = service._detect_provider(task_key)
            api_key = task_key
        else:
            # Fall back to provider-specific key
            api_key = api_keys.get(provider)
            if not api_key and provider != 'gemini':
                return Response(
                    {'error': f'No API key configured for provider: {provider}'},
                    status=status.HTTP_500_INTERNAL_SERVER_ERROR
                )
        
        # Route to appropriate provider
        if provider == 'gemini':
            return _proxy_gemini(api_key, model or 'gemini-3-flash-preview', messages, temperature, max_tokens)
        elif provider in ['openrouter', 'openai', 'groq']:
            return _proxy_openai_compatible(provider, api_key, model, messages, temperature, max_tokens)
        elif provider == 'anthropic':
            return _proxy_anthropic(api_key, model or 'claude-3-5-sonnet-20241022', messages, temperature, max_tokens)
        elif provider == 'kira':
            return _proxy_kira(api_key, model or 'kira-mini-1.0', messages, temperature, max_tokens)
        else:
            return Response(
                {'error': f'Unsupported provider: {provider}'},
                status=status.HTTP_400_BAD_REQUEST
            )
            
    except Exception as e:
        return Response(
            {'error': str(e)},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR
        )


def _proxy_gemini(api_key: str, model: str, messages: list, temperature: float, max_tokens: int):
    """Proxy request to Google Gemini API."""
    if not api_key:
        return Response(
            {'error': 'Gemini API key not configured'},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR
        )
    
    # Convert messages to Gemini format
    system_instruction = ''
    contents = []
    
    for msg in messages:
        if msg.get('role') == 'system':
            system_instruction = msg.get('content', '')
        else:
            role = 'user' if msg.get('role') == 'user' else 'model'
            contents.append({
                'role': role,
                'parts': [{'text': msg.get('content', '')}]
            })
    
    url = f'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}'
    
    payload = {
        'contents': contents,
        'generationConfig': {
            'temperature': temperature,
            'maxOutputTokens': max_tokens,
        }
    }
    
    if system_instruction:
        payload['systemInstruction'] = {'parts': [{'text': system_instruction}]}
    
    response = requests.post(url, json=payload, timeout=60)
    
    if not response.ok:
        return Response(
            {'error': f'Gemini API error: {response.status_code} - {response.text}'},
            status=status.HTTP_502_BAD_GATEWAY
        )
    
    data = response.json()
    text = data.get('candidates', [{}])[0].get('content', {}).get('parts', [{}])[0].get('text', '')
    
    return Response({
        'response': text,
        'model': model,
        'provider': 'gemini',
        'tokens': data.get('usageMetadata', {}).get('totalTokenCount', 0),
    })


def _proxy_openai_compatible(provider: str, api_key: str, model: str, messages: list, temperature: float, max_tokens: int):
    """Proxy request to OpenAI-compatible APIs (OpenRouter, OpenAI, Groq)."""
    if not api_key:
        return Response(
            {'error': f'{provider} API key not configured'},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR
        )
    
    base_urls = {
        'openrouter': 'https://openrouter.ai/api/v1',
        'openai': 'https://api.openai.com/v1',
        'groq': 'https://api.groq.com/openai/v1',
    }
    
    default_models = {
        'openrouter': 'google/gemini-flash-1.5',
        'openai': 'gpt-4o',
        'groq': 'llama-3.3-70b-versatile',
    }
    
    url = f'{base_urls[provider]}/chat/completions'
    
    headers = {
        'Authorization': f'Bearer {api_key}',
        'Content-Type': 'application/json',
    }
    
    if provider == 'openrouter':
        headers['HTTP-Referer'] = 'https://mindpath.app'
        headers['X-Title'] = 'MindPath AI'
    
    payload = {
        'model': model or default_models[provider],
        'messages': messages,
        'temperature': temperature,
        'max_tokens': max_tokens,
    }
    
    response = requests.post(url, json=payload, headers=headers, timeout=60)
    
    if not response.ok:
        return Response(
            {'error': f'{provider} API error: {response.status_code} - {response.text}'},
            status=status.HTTP_502_BAD_GATEWAY
        )
    
    data = response.json()
    text = data.get('choices', [{}])[0].get('message', {}).get('content', '')
    
    return Response({
        'response': text,
        'model': data.get('model', model or default_models[provider]),
        'provider': provider,
        'tokens': data.get('usage', {}).get('total_tokens', 0),
    })


def _proxy_anthropic(api_key: str, model: str, messages: list, temperature: float, max_tokens: int):
    """Proxy request to Anthropic API."""
    if not api_key:
        return Response(
            {'error': 'Anthropic API key not configured'},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR
        )
    
    # Convert messages to Anthropic format
    system = ''
    anthropic_messages = []
    
    for msg in messages:
        if msg.get('role') == 'system':
            system = msg.get('content', '')
        else:
            anthropic_messages.append({
                'role': msg.get('role'),
                'content': msg.get('content', '')
            })
    
    url = 'https://api.anthropic.com/v1/messages'
    
    headers = {
        'x-api-key': api_key,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
    }
    
    payload = {
        'model': model,
        'max_tokens': max_tokens,
        'temperature': temperature,
        'messages': anthropic_messages,
    }
    
    if system:
        payload['system'] = system
    
    response = requests.post(url, json=payload, headers=headers, timeout=60)
    
    if not response.ok:
        return Response(
            {'error': f'Anthropic API error: {response.status_code} - {response.text}'},
            status=status.HTTP_502_BAD_GATEWAY
        )
    
    data = response.json()
    text = data.get('content', [{}])[0].get('text', '')
    
    return Response({
        'response': text,
        'model': model,
        'provider': 'anthropic',
        'tokens': data.get('usage', {}).get('output_tokens', 0) + data.get('usage', {}).get('input_tokens', 0),
    })


def _proxy_kira(api_key: str, model: str, messages: list, temperature: float, max_tokens: int):
    """Proxy request to Kira AI API."""
    if not api_key:
        return Response(
            {'error': 'Kira AI API key not configured'},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR
        )
    
    url = 'https://kiraai.vn/api/v1/chat/completions'
    
    headers = {
        'Authorization': f'Bearer {api_key}',
        'Content-Type': 'application/json',
    }
    
    payload = {
        'model': model,
        'messages': messages,
        'temperature': temperature,
        'max_tokens': max_tokens,
    }
    
    response = requests.post(url, json=payload, headers=headers, timeout=60)
    
    if not response.ok:
        return Response(
            {'error': f'Kira AI error: {response.status_code} - {response.text}'},
            status=status.HTTP_502_BAD_GATEWAY
        )
    
    data = response.json()
    text = data.get('choices', [{}])[0].get('message', {}).get('content', '')
    
    return Response({
        'response': text,
        'model': model,
        'provider': 'kira',
        'tokens': data.get('usage', {}).get('total_tokens', 0),
    })


@api_view(['POST'])
@permission_classes([AllowAny])
def ai_analyze_proxy(request):
    """
    Proxy endpoint for AI analysis requests (session analysis, question generation).
    Uses SESSION_API_KEY for session analysis tasks.
    Accepts: { messages, temperature, max_tokens, schema_type }
    Returns: { response, tokens, model }
    """
    try:
        messages = request.data.get('messages', [])
        temperature = request.data.get('temperature', 0.1)
        max_tokens = request.data.get('max_tokens', 4000)
        schema_type = request.data.get('schema_type', 'analysis')  # 'analysis' | 'questions' | 'rapport' | 'metaInsight'
        
        if not messages:
            return Response(
                {'error': 'messages are required'},
                status=status.HTTP_400_BAD_REQUEST
            )
        
        # Use SESSION_API_KEY for analysis tasks
        api_key = os.environ.get('SESSION_API_KEY') or getattr(settings, 'SESSION_API_KEY', '')
        if not api_key:
            # Fall back to generic keys
            api_key = os.environ.get('GEMINI_API_KEY') or getattr(settings, 'GEMINI_API_KEY', '')
            if not api_key:
                api_key = os.environ.get('OPENAI_API_KEY') or getattr(settings, 'OPENAI_API_KEY', '')
        
        if not api_key:
            return Response(
                {'error': 'No API key configured for analysis tasks'},
                status=status.HTTP_500_INTERNAL_SERVER_ERROR
            )
        
        # Determine provider from key
        from common.services import AIAnalysisService
        service = AIAnalysisService()
        provider = service._detect_provider(api_key)
        
        # Route to appropriate provider
        if provider == 'gemini':
            return _proxy_gemini(api_key, 'gemini-3-flash-preview', messages, temperature, max_tokens)
        elif provider in ['openrouter', 'openai', 'groq']:
            return _proxy_openai_compatible(provider, api_key, None, messages, temperature, max_tokens)
        elif provider == 'anthropic':
            return _proxy_anthropic(api_key, 'claude-3-5-sonnet-20241022', messages, temperature, max_tokens)
        elif provider == 'kira':
            return _proxy_kira(api_key, 'kira-mini-1.0', messages, temperature, max_tokens)
        else:
            return Response(
                {'error': f'Unsupported provider: {provider}'},
                status=status.HTTP_400_BAD_REQUEST
            )
            
    except Exception as e:
        return Response(
            {'error': str(e)},
            status=status.HTTP_500_INTERNAL_SERVER_ERROR
        )
