import { ChatContext, AnalysisResult, Answer, SessionType, CHAT_CONTEXTS, ChatContextConfig } from '../types.ts';
import { chatMemoryService, ChatMessage } from './chatMemoryService.ts';
import { KnowledgeBaseService } from './knowledgeBaseService.ts';
import { crossSessionAnalysis, UserEmbedding } from './crossSessionAnalysis.ts';
import { aiService } from './geminiService.ts';
import { authService } from './auth.service.ts';

export interface UnifiedChatInput {
  userId: string;
  sessionId?: string;
  context: ChatContext;
  message: string;
  result?: AnalysisResult;
  answers?: Answer[];
  sessionType?: SessionType;
}

export interface UnifiedChatResponse {
  response: string;
  contextUsed: ChatContext;
  sources: string[];
  tokensUsed?: number;
}

const SYSTEM_PROMPTS: Record<ChatContext, string> = {
  general: `You are a compassionate, professional counseling AI. Provide supportive, empathetic guidance without medical diagnoses. Help users explore their thoughts and feelings with warmth and practical insights.`,
  
  knowledge_base: `You are a knowledgeable counseling AI with access to clinical insights and session patterns. Reference relevant clinical knowledge and patterns when helpful. Cite sources when referencing specific insights.`,
  
  medical: `You are a Senior MBBS, MD Physician. Provide medical counseling context: differential diagnosis considerations, precautions, and general health guidance. Always include disclaimer that this is not a substitute for professional medical evaluation. Never prescribe controlled substances.`,
  
  psychological: `You are a Senior Clinical Psychologist. Analyze mental patterns, emotional regulation, defense mechanisms, and subconscious drivers. Identify root causes and suggest therapeutic approaches. Use depth psychology frameworks.`,
  
  career: `You are an Executive Career Coach & Strategy Consultant. Analyze ambition, leadership potential, and strategic thinking. Create actionable career roadmaps with concrete steps. Think like a CEO mentor.`,
  
  relationship: `You are a Senior Relationship Consultant. Analyze attachment styles, conflict patterns, communication dynamics, and interpersonal needs. Provide strategies for healthier relationships. Mediator mindset.`,
  
  school: `You are a School Counselor and Academic Career Advisor. Mentor mindset. Analyze learning patterns, academic potential, social development, and future planning. Create academic and career roadmaps for students.`,
  
  cross_session: `You are a Clinical Supervisor with access to the user's complete session history across all domains. Identify cross-cutting patterns, trait evolution, risk trends, and archetype consistency. Provide meta-insights about the user's psychological profile.`,
};

const CONTEXT_SOURCE_LABELS: Record<ChatContext, string> = {
  general: 'General Counseling',
  knowledge_base: 'Clinical Knowledge Base',
  medical: 'Medical Counseling Framework',
  psychological: 'Psychological Analysis Framework',
  career: 'Career Strategy Framework',
  relationship: 'Relationship Dynamics Framework',
  school: 'Academic Counseling Framework',
  cross_session: 'Cross-Session Pattern Analysis',
};

interface SessionContextData {
  answers: Answer[];
  result: AnalysisResult | null;
  counselorNotes: string | null;
  sessionType: SessionType;
}

async function getCurrentSessionContext(sessionId: string, userId: string): Promise<SessionContextData | null> {
  try {
    const { sessionService } = await import('./session.service.ts');
    const session = await sessionService.getSession(userId, sessionId);
    if (!session) return null;
    
    return {
      answers: session.assessmentAnswers,
      result: session.result,
      counselorNotes: session.counselorNotes,
      sessionType: session.sessionType,
    };
  } catch {
    return null;
  }
}

function buildSessionAwarenessPrompt(sessionContext: SessionContextData | null): string {
  if (!sessionContext) return '';
  
  const { answers, result, counselorNotes, sessionType } = sessionContext;
  let prompt = `\n\nCURRENT SESSION AWARENESS (${sessionType.toUpperCase()}):\n`;
  
  if (counselorNotes) {
    prompt += `Counselor Notes: ${counselorNotes}\n`;
  }
  
  if (answers && answers.length > 0) {
    prompt += `Session Responses (${answers.length} answers):\n`;
    answers.slice(-5).forEach(a => {
      prompt += `- Q: ${a.questionText}\n  A: ${a.userResponse}\n`;
    });
    if (answers.length > 5) {
      prompt += `... and ${answers.length - 5} more responses\n`;
    }
  }
  
  if (result) {
    prompt += `\nSession Results:\n`;
    prompt += `- Archetype: ${result.archetype}\n`;
    prompt += `- Risk Level: ${result.riskAssessment.level}\n`;
    prompt += `- Key Traits: ${Object.entries(result.traits).map(([k, v]) => `${k}: ${v}`).join(', ')}\n`;
    if (result.counselingAdvice) {
      prompt += `- Counseling Advice: ${result.counselingAdvice}\n`;
    }
  }
  
  return prompt;
}

async function buildKnowledgeBaseContext(userId: string, message: string, sessionType?: SessionType): Promise<{ context: string; sources: string[] }> {
  const sources: string[] = [];
  let context = '';
  
  try {
    const kbContext = await KnowledgeBaseService.getLearningContext(sessionType || 'general');
    if (kbContext) {
      context += `\n\nRELEVANT CLINICAL KNOWLEDGE:\n${kbContext}\n`;
      sources.push('Clinical Knowledge Base');
    }
  } catch (e) {
    console.warn('Failed to fetch KB context:', e);
  }
  
  return { context, sources };
}

async function buildSessionTypeContext(userId: string, contextType: ChatContext, sessionType: SessionType | undefined): Promise<{ context: string; sources: string[] }> {
  const sources: string[] = [];
  let context = '';
  
  try {
    const kbContext = await KnowledgeBaseService.getLearningContext(sessionType || contextType === 'medical' ? 'medical' : 
      contextType === 'psychological' ? 'psychological' : 
      contextType === 'career' ? 'career' : 
      contextType === 'relationship' ? 'relationship' : 'school');
    if (kbContext) {
      context += `\n\n${contextType.toUpperCase()} DOMAIN KNOWLEDGE:\n${kbContext}\n`;
      sources.push(`${contextType} Domain Knowledge`);
    }
  } catch (e) {
    console.warn(`Failed to fetch ${contextType} context:`, e);
  }
  
  return { context, sources };
}

async function buildCrossSessionContext(userId: string, currentSessionType?: SessionType): Promise<{ context: string; sources: string[] }> {
  const sources: string[] = [];
  let context = '';
  
  try {
    const enhancedContext = await crossSessionAnalysis.getEnhancedContext(userId, currentSessionType || 'school');
    if (enhancedContext) {
      context += `\n\nCROSS-SESSION PATTERNS:\n${enhancedContext}\n`;
      sources.push('Cross-Session Analysis');
    }
    
    const embedding = crossSessionAnalysis.getUserEmbedding(userId);
    if (embedding) {
      context += `\n\nUSER EMBEDDING PROFILE (${embedding.sessionCount} sessions):\n`;
      context += `- Archetype History: ${embedding.archetypeHistory.join(', ')}\n`;
      context += `- Avg Traits: ${embedding.traitVector.map((v, i) => 
        ['Empathy', 'Logic', 'Integrity', 'Ambition', 'Resilience', 'Social Calibration'][i] + ': ' + Math.round(v * 100)
      ).join(', ')}\n`;
      sources.push('User Embedding Profile');
    }
  } catch (e) {
    console.warn('Failed to fetch cross-session context:', e);
  }
  
  return { context, sources };
}

export async function sendUnifiedChat(input: UnifiedChatInput): Promise<UnifiedChatResponse> {
  const { userId, sessionId, context, message, result, answers, sessionType } = input;
  
  let sessionContext: SessionContextData | null = null;
  if (sessionId) {
    sessionContext = await getCurrentSessionContext(sessionId, userId);
  } else if (result) {
    sessionContext = {
      answers: answers || [],
      result,
      counselorNotes: null,
      sessionType: sessionType || 'school',
    };
  }
  
  const sessionAwareness = buildSessionAwarenessPrompt(sessionContext);
  
  let contextContent = '';
  const allSources: string[] = [];
  
  switch (context) {
    case 'knowledge_base': {
      const kbResult = await buildKnowledgeBaseContext(userId, message, sessionContext?.sessionType);
      contextContent += kbResult.context;
      allSources.push(...kbResult.sources);
      break;
    }
    
    case 'medical':
    case 'psychological':
    case 'career':
    case 'relationship':
    case 'school': {
      const stResult = await buildSessionTypeContext(userId, context, sessionContext?.sessionType);
      contextContent += stResult.context;
      allSources.push(...stResult.sources);
      break;
    }
    
    case 'cross_session': {
      const csResult = await buildCrossSessionContext(userId, sessionContext?.sessionType);
      contextContent += csResult.context;
      allSources.push(...csResult.sources);
      break;
    }
    
    case 'general':
    default:
      break;
  }
  
  if (sessionContext?.result) {
    contextContent += `\n\nLATEST SESSION RESULT:\n`;
    contextContent += `- Archetype: ${sessionContext.result.archetype}\n`;
    contextContent += `- Risk: ${sessionContext.result.riskAssessment.level}\n`;
    contextContent += `- Advice: ${sessionContext.result.counselingAdvice}\n`;
    allSources.push('Current Session Results');
  }
  
  const systemPrompt = SYSTEM_PROMPTS[context];
  const fullPrompt = `${systemPrompt}${contextContent}${sessionAwareness}\n\nUSER MESSAGE: ${message}\n\nProvide a helpful, empathetic response. Reference relevant context when applicable.`;
  
  const chatSchema = {
    type: 'OBJECT',
    properties: {
      response: { type: 'STRING' },
      suggestions: { type: 'ARRAY', items: { type: 'STRING' } },
    },
    required: ['response'],
  };
  
  try {
    const res = await aiService.generateContent<any>(fullPrompt, chatSchema, systemPrompt);
    const responseText = res.response || "I'm here to help. Could you tell me more about what you'd like to explore?";
    
    return {
      response: responseText,
      contextUsed: context,
      sources: [...new Set(allSources)],
      tokensUsed: Math.ceil(fullPrompt.length / 4) + Math.ceil(responseText.length / 4),
    };
  } catch (error) {
    console.error('Unified chat error:', error);
    
    const fallbackResponses: Record<ChatContext, string> = {
      general: "I'm having trouble connecting right now. Please try again in a moment.",
      knowledge_base: "I couldn't access the knowledge base. Let me try a general response instead.",
      medical: "I'm unable to provide medical context at the moment. For medical concerns, please consult a healthcare professional.",
      psychological: "I'm having difficulty accessing psychological frameworks. Please try again shortly.",
      career: "I couldn't access career strategy frameworks right now. Please try again.",
      relationship: "I'm having trouble with relationship analysis tools. Please try again in a moment.",
      school: "I couldn't access academic counseling resources. Please try again.",
      cross_session: "I couldn't retrieve your cross-session patterns. Please try again later.",
    };
    
    return {
      response: fallbackResponses[context],
      contextUsed: context,
      sources: [],
    };
  }
}

export function getAvailableContexts(hasSession: boolean, hasResult: boolean, sessionType?: SessionType): ChatContext[] {
  const allContexts: ChatContext[] = [
    'general',
    'knowledge_base',
    'medical',
    'psychological',
    'career',
    'relationship',
    'school',
    'cross_session',
  ];
  
  return allContexts.filter(ctx => {
    const config = CHAT_CONTEXTS.find(c => c.id === ctx);
    if (!config) return true;
    
    if (config.requiresSession && !hasSession) return false;
    if (config.requiresResult && !hasResult) return false;
    
    return true;
  });
}

export function getDefaultContext(hasSession: boolean, sessionType?: SessionType): ChatContext {
  if (hasSession && sessionType) {
    const sessionTypeContextMap: Record<SessionType, ChatContext> = {
      medical: 'medical',
      psychological: 'psychological',
      career: 'career',
      relationship: 'relationship',
      school: 'school',
    };
    return sessionTypeContextMap[sessionType] || 'general';
  }
  return 'general';
}

export function getContextConfig(context: ChatContext): ChatContextConfig | undefined {
  return CHAT_CONTEXTS.find(c => c.id === context);
}

export { CHAT_CONTEXTS } from '../types.ts';
export type { ChatContextConfig } from '../types.ts';