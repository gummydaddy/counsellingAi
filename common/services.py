"""
AI Analysis Service for generating counseling results from session data.
Ported from frontend geminiService.ts to Python for backend use.
"""
import json
import os
import requests
from typing import Dict, List, Any, Optional
from django.conf import settings


class AIAnalysisService:
    """Service for generating AI analysis from session answers."""
    
    def __init__(self):
        self.max_context_tokens = 1500
    
    def _get_api_keys(self) -> Dict[str, str]:
        """Get API keys from environment."""
        return {
            'gemini': os.environ.get('GEMINI_API_KEY') or getattr(settings, 'GEMINI_API_KEY', ''),
            'openrouter': os.environ.get('OPENROUTER_API_KEY') or getattr(settings, 'OPENROUTER_API_KEY', ''),
            'openai': os.environ.get('OPENAI_API_KEY') or getattr(settings, 'OPENAI_API_KEY', ''),
            'anthropic': os.environ.get('ANTHROPIC_API_KEY') or getattr(settings, 'ANTHROPIC_API_KEY', ''),
            'groq': os.environ.get('GROQ_API_KEY') or getattr(settings, 'GROQ_API_KEY', ''),
            'kira': os.environ.get('KIRA_API_KEY') or getattr(settings, 'KIRA_API_KEY', ''),
            # Dedicated keys for specific tasks
            'chat': os.environ.get('CHAT_API_KEY') or getattr(settings, 'CHAT_API_KEY', ''),
            'result': os.environ.get('RESULT_API_KEY') or getattr(settings, 'RESULT_API_KEY', ''),
            'session': os.environ.get('SESSION_API_KEY') or getattr(settings, 'SESSION_API_KEY', ''),
        }
    
    def _detect_provider(self, key: str) -> str:
        """Detect provider from API key format."""
        if key.startswith('sk-or-'):
            return 'openrouter'
        if key.startswith('sk-ant-'):
            return 'anthropic'
        if key.startswith('gsk_'):
            return 'groq'
        if key.startswith('sk-'):
            return 'openai'
        if key.startswith('kira_'):
            return 'kira'
        return 'gemini'
    
    def _get_active_config(self) -> Dict[str, str]:
        """Get active AI provider configuration."""
        keys = self._get_api_keys()
        
        if keys['gemini']:
            return {'api_key': keys['gemini'], 'provider': 'gemini'}
        if keys['openrouter']:
            return {'api_key': keys['openrouter'], 'provider': 'openrouter'}
        if keys['openai']:
            return {'api_key': keys['openai'], 'provider': 'openai'}
        if keys['anthropic']:
            return {'api_key': keys['anthropic'], 'provider': 'anthropic'}
        if keys['groq']:
            return {'api_key': keys['groq'], 'provider': 'groq'}
        if keys['kira']:
            return {'api_key': keys['kira'], 'provider': 'kira'}
        
        # Generic key fallback
        generic = os.environ.get('VITE_API_KEY') or os.environ.get('API_KEY') or ''
        if generic:
            return {'api_key': generic, 'provider': self._detect_provider(generic)}
        
        raise ValueError("No API key configured")

    def _get_task_config(self, task_type: str) -> Dict[str, str]:
        """Get AI provider configuration for a specific task type.
        
        Args:
            task_type: 'chat' | 'analyze' | 'generate-result' | 'default'
        """
        keys = self._get_api_keys()
        
        # Task-specific keys
        task_keys = {
            'chat': 'chat',
            'analyze': 'session',
            'generate-result': 'result',
        }
        
        task_key = task_keys.get(task_type)
        if task_key and keys.get(task_key):
            return {'api_key': keys[task_key], 'provider': self._detect_provider(keys[task_key])}
        
        # Fall back to default provider selection
        return self._get_active_config()

    def _get_chat_config(self) -> Dict[str, str]:
        """Get config for chat tasks."""
        return self._get_task_config('chat')

    def _get_analyze_config(self) -> Dict[str, str]:
        """Get config for session analysis tasks."""
        return self._get_task_config('analyze')

    def _get_result_config(self) -> Dict[str, str]:
        """Get config for result generation tasks."""
        return self._get_task_config('generate-result')

    def _get_api_key_for_provider(self, provider: str) -> str:
        """Get API key for a specific provider."""
        keys = self._get_api_keys()
        return keys.get(provider, '')

    def _summarize_qa(self, answers: List[Dict[str, Any]]) -> str:
        """Summarize QA history to fit within token budget."""
        full = "\n\n".join([f"Q: {a['questionText']}\nA: {a['userResponse']}" for a in answers])
        est_tokens = len(full) // 4
        
        if est_tokens <= self.max_context_tokens:
            return full
        
        # Keep first 2 and last 3, summarize middle
        keep_first = 2
        keep_last = 3
        middle = answers[keep_first:-keep_last]
        
        result = "\n\n".join([f"Q: {a['questionText']}\nA: {a['userResponse']}" for a in answers[:keep_first]])
        
        if middle:
            themes = self._extract_themes(middle)
            result += f"\n[{len(middle)} responses summarized: {themes}]\n\n"
        
        result += "\n\n".join([f"Q: {a['questionText']}\nA: {a['userResponse']}" for a in answers[-keep_last:]])
        return result
    
    def _extract_themes(self, answers: List[Dict[str, Any]]) -> str:
        """Extract themes from answers."""
        texts = " ".join([a['questionText'].lower() for a in answers])
        themes = []
        if any(k in texts for k in ['feel', 'emotion', 'anxiety', 'depress']):
            themes.append('emotional')
        if any(k in texts for k in ['goal', 'want', 'hope', 'future']):
            themes.append('goals')
        if any(k in texts for k in ['challenge', 'problem', 'difficult', 'struggle']):
            themes.append('challenges')
        if any(k in texts for k in ['relationship', 'partner', 'friend', 'family']):
            themes.append('relationships')
        if any(k in texts for k in ['career', 'job', 'work', 'profession']):
            themes.append('career')
        if any(k in texts for k in ['health', 'medical', 'symptom', 'pain']):
            themes.append('health')
        return ", ".join(themes) if themes else "various topics"
    
    def _get_role_instructions(self, session_type: str) -> str:
        """Get role-specific instructions for the AI."""
        roles = {
            'medical': 'You are a Senior MBBS, MD Physician. Act as a diagnostic specialist. Analyze symptoms/history. Provide "Professional Diagnosis", "Primary Precautions", "Primary Medicines" (OTC only). Professional, clinical tone.',
            'psychological': 'You are a Senior Clinical Psychologist. Analyze mental patterns, emotional regulation, defense mechanisms. Identify "Root Causes", suggest "Therapeutic Remedies". Deep subconscious analysis.',
            'career': 'You are an Executive Career Coach & Strategy Consultant. Analyze ambition, leadership, logic. Create "Professional Executive Plan", 5-step "Strategic Action Plan". Think like a CEO.',
            'relationship': 'You are a Senior Relationship Consultant. Analyze attachment styles, conflict resolution, vulnerability. Provide "Interpersonal Health Strategy". Mediator mindset.',
            'school': 'You are a School Counselor and Academic Career Advisor. Mentor and recruiter mindset. Analyze learning mindset, potential, social calibration. Create "Future Career Roadmap".',
        }
        return roles.get(session_type, roles['school'])
    
    def _build_analysis_prompt(self, answers: List[Dict[str, Any]], session_type: str, cross_session_context: str = '') -> str:
        """Build the analysis prompt."""
        role = self._get_role_instructions(session_type)
        formatted_qa = self._summarize_qa(answers)
        
        prompt = f"""Perform a complete professional analysis for {session_type} counseling session.

Cross-Session Context:
{cross_session_context}

User Answers: {formatted_qa}

Provide a complete JSON response with all required fields."""
        return prompt
    
    def _call_gemini(self, api_key: str, prompt: str, schema: Dict) -> Dict:
        """Call Google Gemini API."""
        if not api_key:
            raise ValueError("Gemini API key not configured")
        
        model = 'gemini-3-flash-preview'
        url = f'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}'
        
        payload = {
            'contents': [{'parts': [{'text': prompt}]}],
            'generationConfig': {
                'responseMimeType': 'application/json',
                'responseSchema': schema,
                'temperature': 0.1,
            }
        }
        
        response = requests.post(url, json=payload, timeout=60)
        response.raise_for_status()
        data = response.json()
        
        text = data.get('candidates', [{}])[0].get('content', {}).get('parts', [{}])[0].get('text', '')
        return json.loads(text)
    
    def _call_openai_compatible(self, api_key: str, base_url: str, model: str, prompt: str, system_prompt: str) -> Dict:
        """Call OpenAI-compatible API (OpenRouter, OpenAI, Groq)."""
        if not api_key:
            raise ValueError(f"API key not configured for {base_url}")
        
        url = f'{base_url}/chat/completions'
        headers = {
            'Authorization': f'Bearer {api_key}',
            'Content-Type': 'application/json',
        }
        
        if 'openrouter' in base_url:
            headers['HTTP-Referer'] = 'https://mindpath.app'
            headers['X-Title'] = 'MindPath AI'
        
        payload = {
            'model': model,
            'messages': [
                {'role': 'system', 'content': system_prompt},
                {'role': 'user', 'content': prompt}
            ],
            'temperature': 0.1,
            'response_format': {'type': 'json_object'},
        }
        
        response = requests.post(url, json=payload, headers=headers, timeout=60)
        response.raise_for_status()
        data = response.json()
        
        text = data.get('choices', [{}])[0].get('message', {}).get('content', '')
        return json.loads(text)
    
    def _call_anthropic(self, api_key: str, prompt: str, system_prompt: str) -> Dict:
        """Call Anthropic API."""
        if not api_key:
            raise ValueError("Anthropic API key not configured")
        
        url = 'https://api.anthropic.com/v1/messages'
        headers = {
            'x-api-key': api_key,
            'anthropic-version': '2023-06-01',
            'content-type': 'application/json',
        }
        
        payload = {
            'model': 'claude-3-5-sonnet-20241022',
            'max_tokens': 4000,
            'system': system_prompt,
            'messages': [{'role': 'user', 'content': prompt}]
        }
        
        response = requests.post(url, json=payload, headers=headers, timeout=60)
        response.raise_for_status()
        data = response.json()
        
        text = data.get('content', [{}])[0].get('text', '')
        return json.loads(text)

    def _call_kira(self, api_key: str, prompt: str, system_prompt: str) -> Dict:
        """Call Kira AI API (OpenAI-compatible at https://kiraai.vn/api/v1)."""
        if not api_key:
            raise ValueError("Kira AI API key not configured")
        
        # Get Kira model from environment, default to kira-mini-1.0
        model = os.environ.get('KIRA_MODEL') or os.environ.get('VITE_KIRA_MODEL') or 'kira-mini-1.0'
        # Safeguard: if model looks like an API key (starts with kira_), use default
        if model.startswith('kira_'):
            model = 'kira-mini-1.0'
        
        url = 'https://kiraai.vn/api/v1/chat/completions'
        headers = {
            'Authorization': f'Bearer {api_key}',
            'Content-Type': 'application/json',
        }
        
        # Kira may not support response_format: json_object, so we don't use it
        # Instead we rely on the system prompt to enforce JSON output
        payload = {
            'model': model,
            'messages': [
                {'role': 'system', 'content': system_prompt},
                {'role': 'user', 'content': prompt}
            ],
            'temperature': 0.1,
            'max_tokens': 4000,
        }
        
        response = requests.post(url, json=payload, headers=headers, timeout=60)
        response.raise_for_status()
        data = response.json()
        
        text = data.get('choices', [{}])[0].get('message', {}).get('content', '')
        return json.loads(text)
    
    def analyze_session(self, answers: List[Dict[str, Any]], session_type: str, user_id: Optional[str] = None, task_type: str = 'analyze') -> Dict:
        """
        Main entry point: analyze session answers and return complete analysis result.
        
        Args:
            answers: List of {'questionText': str, 'userResponse': str}
            session_type: One of 'school', 'medical', 'psychological', 'career', 'relationship'
            user_id: Optional user ID for cross-session context
            task_type: Task type for API key selection ('chat' | 'analyze' | 'generate-result' | 'default')
             
        Returns:
            Complete analysis result dict matching AnalysisResult type
        """
        config = self._get_task_config(task_type)
        api_key = config['api_key']
        provider = config['provider']
        
        # Analysis schema (same as frontend)
        schema = {
            'type': 'OBJECT',
            'properties': {
                'archetype': {'type': 'STRING'},
                'archetypeDescription': {'type': 'STRING'},
                'riskAssessment': {
                    'type': 'OBJECT',
                    'properties': {
                        'level': {'type': 'STRING'},
                        'flags': {'type': 'ARRAY', 'items': {'type': 'STRING'}},
                        'isConcern': {'type': 'BOOLEAN'},
                        'detailedAnalysis': {'type': 'STRING'}
                    },
                    'required': ['level', 'flags', 'isConcern', 'detailedAnalysis']
                },
                'traits': {
                    'type': 'OBJECT',
                    'properties': {
                        'empathy': {'type': 'NUMBER'}, 'logic': {'type': 'NUMBER'}, 
                        'integrity': {'type': 'NUMBER'}, 'ambition': {'type': 'NUMBER'},
                        'resilience': {'type': 'NUMBER'}, 'social_calibration': {'type': 'NUMBER'}
                    },
                    'required': ['empathy', 'logic', 'integrity', 'ambition', 'resilience', 'social_calibration']
                },
                'careerPathSuggestions': {
                    'type': 'ARRAY',
                    'items': {
                        'type': 'OBJECT',
                        'properties': {'title': {'type': 'STRING'}, 'description': {'type': 'STRING'}, 'strategicFit': {'type': 'STRING'}},
                        'required': ['title', 'description', 'strategicFit']
                    }
                },
                'counselingAdvice': {'type': 'STRING'},
                'professionalDiagnosis': {'type': 'STRING'},
                'suggestedActionPlan': {'type': 'ARRAY', 'items': {'type': 'STRING'}},
                'primaryPrecautions': {'type': 'ARRAY', 'items': {'type': 'STRING'}},
                'suggestedMedicines': {'type': 'ARRAY', 'items': {'type': 'STRING'}},
                'rootCauses': {'type': 'ARRAY', 'items': {'type': 'STRING'}},
                'interpersonalStrategy': {'type': 'STRING'}
            },
            'required': ['archetype', 'archetypeDescription', 'riskAssessment', 'traits', 'careerPathSuggestions', 'counselingAdvice']
        }
        
        # Build system prompt with schema
        role = self._get_role_instructions(session_type)
        system_prompt = f"""{role}

IMPORTANT: You must output ONLY valid JSON matching this schema:
{json.dumps(schema, separators=(',', ':'))}"""
        
        prompt = self._build_analysis_prompt(answers, session_type)
        
        prompt = self._build_analysis_prompt(answers, session_type)
        
        # Try providers in order with fallback
        provider_order = ['gemini', 'openrouter', 'openai', 'groq', 'anthropic', 'kira']
        
        # Move the configured provider to the front if it's in the list
        if provider in provider_order:
            provider_order.remove(provider)
            provider_order.insert(0, provider)
        
        last_error = None
        for attempt_provider in provider_order:
            attempt_key = self._get_api_key_for_provider(attempt_provider)
            if not attempt_key:
                continue
                
            try:
                if attempt_provider == 'gemini':
                    result = self._call_gemini(attempt_key, prompt, schema)
                elif attempt_provider in ['openrouter', 'openai', 'groq']:
                    base_urls = {
                        'openrouter': 'https://openrouter.ai/api/v1',
                        'openai': 'https://api.openai.com/v1',
                        'groq': 'https://api.groq.com/openai/v1',
                    }
                    models = {
                        'openrouter': 'google/gemini-flash-1.5',
                        'openai': 'gpt-4o',
                        'groq': 'llama-3.3-70b-versatile',
                    }
                    result = self._call_openai_compatible(attempt_key, base_urls[attempt_provider], models[attempt_provider], prompt, system_prompt)
                elif attempt_provider == 'anthropic':
                    result = self._call_anthropic(attempt_key, prompt, system_prompt)
                elif attempt_provider == 'kira':
                    result = self._call_kira(attempt_key, prompt, system_prompt)
                else:
                    continue
                
                # Ensure session_type is in result
                result['sessionType'] = session_type
                return result
                
            except (requests.exceptions.RequestException, json.JSONDecodeError) as e:
                last_error = e
                continue
        
        # If all providers failed
        if last_error:
            if isinstance(last_error, json.JSONDecodeError):
                raise RuntimeError(f"Invalid JSON response from all AI providers: {str(last_error)}")
            raise RuntimeError(f"All AI providers failed. Last error: {str(last_error)}")
        raise RuntimeError("No AI providers available (no API keys configured)")


# Singleton instance
ai_analysis_service = AIAnalysisService()


# Convenience function
def analyze_session_answers(answers: List[Dict[str, Any]], session_type: str, user_id: Optional[str] = None, task_type: str = 'analyze') -> Dict:
    """Analyze session answers and return complete result."""
    return ai_analysis_service.analyze_session(answers, session_type, user_id, task_type)