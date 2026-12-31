import { ChatContext, AnalysisResult, Answer, SessionType, CHAT_CONTEXTS, ChatContextConfig } from '../types.ts';
import { chatMemoryService, ChatMessage } from './chatMemoryService.ts';
import { KnowledgeBaseService } from './knowledgeBaseService.ts';
import { crossSessionAnalysis, UserEmbedding } from './crossSessionAnalysis.ts';
import { aiService } from './geminiService.ts';
import { authService } from './auth.service.ts';
import { contextCache, getCachedContext } from './contextCache.ts';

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
  general: `You are a compassionate counseling AI. Provide supportive, empathetic guidance without medical diagnoses. Help users explore thoughts and feelings with warmth and practical insights. Be concise.`,
  
  knowledge_base: `You are a knowledgeable counseling AI with access to clinical insights. Reference relevant clinical knowledge when helpful. Cite sources. Be concise.`,
  
  medical: `You are an MD Physician. Provide medical counseling: differential diagnosis considerations, precautions, general health guidance. Include disclaimer: not a substitute for professional evaluation. Never prescribe controlled substances. Be concise.`,
  
  psychological: `You are a Clinical Psychologist. Analyze mental patterns, emotional regulation, defense mechanisms. Identify root causes, suggest therapeutic approaches. Use depth psychology frameworks. Be concise.`,
  
  career: `You are an Executive Career Coach. Analyze ambition, leadership, strategic thinking. Create actionable career roadmaps with concrete steps. Think like a CEO mentor. Be concise.`,
  
  relationship: `You are a Relationship Consultant. Analyze attachment styles, conflict patterns, communication dynamics. Provide strategies for healthier relationships. Mediator mindset. Be concise.`,
  
  school: `You are a School Counselor. Analyze learning patterns, academic potential, social development, future planning. Create academic/career roadmaps for students. Mentor mindset. Be concise.`,
  
  cross_session: `You are a Clinical Supervisor with access to user's complete session history. Identify cross-cutting patterns, trait evolution, risk trends, archetype consistency. Provide meta-insights. Be concise.`,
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

// Token budget per context type (input tokens)
const CONTEXT_TOKEN_BUDGETS: Record<ChatContext, number> = {
  general: 1200,
  knowledge_base: 1500,
  medical: 1500,
  psychological: 1500,
  career: 1500,
  relationship: 1500,
  school: 1500,
  cross_session: 2000,
};

// Reserve tokens for system prompt, user message, and response
const SYSTEM_PROMPT_TOKENS = 200;
const USER_MESSAGE_TOKENS = 300;
const RESPONSE_BUFFER = 500;

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function truncateToBudget(text: string, budget: number): string {
  const tokens = estimateTokens(text);
  if (tokens <= budget) return text;
  // Truncate proportionally
  const ratio = budget / tokens;
  const newLength = Math.floor(text.length * ratio);
  return text.slice(0, newLength) + '\n[...truncated]';
}

// Smart context selection: only include relevant context sections per context type
function selectContextSections(
  context: ChatContext,
  availableSections: { section: string; content: string; priority: number }[]
): string {
  const budget = CONTEXT_TOKEN_BUDGETS[context] - SYSTEM_PROMPT_TOKENS - USER_MESSAGE_TOKENS - RESPONSE_BUFFER;
  
  // Sort by priority (higher = more important)
  const sorted = [...availableSections].sort((a, b) => b.priority - a.priority);
  
  let usedTokens = 0;
  const selected: string[] = [];
  
  for (const { content, priority } of sorted) {
    const sectionTokens = estimateTokens(content);
    if (usedTokens + sectionTokens <= budget) {
      selected.push(content);
      usedTokens += sectionTokens;
    } else if (usedTokens < budget * 0.8) {
      // Include partial if we have significant budget left
      const remainingBudget = budget - usedTokens;
      selected.push(truncateToBudget(content, remainingBudget));
      break;
    }
  }
  
  return selected.join('\n\n');
}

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

function buildSessionAwarenessPrompt(sessionContext: SessionContextData | null, contextType: ChatContext = 'general'): string {
  if (!sessionContext) return '';
  
  const { answers, result, counselorNotes, sessionType } = sessionContext;
  
  // For general context: last 3 Q&A only, no result details
  if (contextType === 'general') {
    let prompt = `\n\nCURRENT SESSION AWARENESS (${sessionType.toUpperCase()}):\n`;
    
    if (counselorNotes) {
      prompt += `Counselor Notes: ${counselorNotes}\n`;
    }
    
    if (answers && answers.length > 0) {
      // Only last 3 Q&A for general context
      const recentAnswers = answers.slice(-3);
      prompt += `Recent Responses (${recentAnswers.length} of ${answers.length}):\n`;
      recentAnswers.forEach(a => {
        prompt += `- Q: ${a.questionText}\n  A: ${a.userResponse}\n`;
      });
    }
    
    // NO result details for general context
    return prompt;
  }
  
  // For other contexts that might use this (legacy support)
  let prompt = `\n\nCURRENT SESSION AWARENESS (${sessionType.toUpperCase()}):\n`;
  
  if (counselorNotes) {
    prompt += `Counselor Notes: ${counselorNotes}\n`;
  }
  
  if (answers && answers.length > 0) {
    if (answers.length > 8) {
      const summarized = aiService.summarizeQA(answers);
      prompt += `Session Responses (${answers.length} answers, summarized):\n${summarized}\n`;
    } else {
      prompt += `Session Responses (${answers.length} answers):\n`;
      answers.forEach(a => {
        prompt += `- Q: ${a.questionText}\n  A: ${a.userResponse}\n`;
      });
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

async function buildKnowledgeBaseContext(userId: string, sessionId: string | undefined, message: string, sessionType?: SessionType): Promise<{ context: string; sources: string[] }> {
  return getCachedContext(
    userId,
    sessionId,
    'knowledge_base',
    `kb:${message}:${sessionType || 'general'}`,
    async () => {
      const sources: string[] = [];
      let context = '';
      
      try {
        // Use semantic search with the user's message as query for more relevant results
        const result = await KnowledgeBaseService.semanticSearchWithQuery(message, sessionType, 3, 0.65, userId);
        if (result.context) {
          context += result.context;
          sources.push(...result.sources);
        }
      } catch (e) {
        console.warn('Failed to fetch KB context via semantic search:', e);
        // Fallback to old method
        try {
          const kbContext = await KnowledgeBaseService.getLearningContext(sessionType || 'general');
          if (kbContext) {
            context += `\n\nRELEVANT CLINICAL KNOWLEDGE:\n${kbContext}\n`;
            sources.push('Clinical Knowledge Base');
          }
        } catch (e2) {
          console.warn('Failed to fetch KB context via fallback:', e2);
        }
      }
      
      return { context, sources };
    }
  );
}

async function buildSessionTypeContext(userId: string, sessionId: string | undefined, contextType: ChatContext, sessionType: SessionType | undefined): Promise<{ context: string; sources: string[] }> {
  const cacheKey = `domain:${contextType}:${sessionType || 'auto'}`;
  return getCachedContext(
    userId,
    sessionId,
    contextType,
    cacheKey,
    async () => {
      const sources: string[] = [];
      let context = '';
      
      const targetSessionType = sessionType || contextType === 'medical' ? 'medical' : 
        contextType === 'psychological' ? 'psychological' : 
        contextType === 'career' ? 'career' : 
        contextType === 'relationship' ? 'relationship' : 'school';
      
      try {
        // Use a generic query for the domain type to get relevant insights
        const domainQueries: Record<string, string> = {
          medical: 'medical health diagnosis symptoms treatment',
          psychological: 'mental health therapy psychology emotional',
          career: 'career job professional development growth',
          relationship: 'relationship communication attachment conflict',
          school: 'academic student learning education school',
        };
        
        const query = domainQueries[contextType] || domainQueries.school;
        const result = await KnowledgeBaseService.semanticSearchWithQuery(query, targetSessionType, 3, 0.65, userId);
        if (result.context) {
          context += `\n\n${contextType.toUpperCase()} DOMAIN KNOWLEDGE:\n${result.context}\n`;
          sources.push(...result.sources);
        }
      } catch (e) {
        console.warn(`Failed to fetch ${contextType} context via semantic search:`, e);
        // Fallback
        try {
          const kbContext = await KnowledgeBaseService.getLearningContext(targetSessionType);
          if (kbContext) {
            context += `\n\n${contextType.toUpperCase()} DOMAIN KNOWLEDGE:\n${kbContext}\n`;
            sources.push(`${contextType} Domain Knowledge`);
          }
        } catch (e2) {
          console.warn(`Failed to fetch ${contextType} context via fallback:`, e2);
        }
      }
      
      return { context, sources };
    }
  );
}

async function buildCrossSessionContext(userId: string, sessionId: string | undefined, currentSessionType?: SessionType, maxTokens = 1500): Promise<{ context: string; sources: string[] }> {
  const cacheKey = `cross:${currentSessionType || 'auto'}:${maxTokens}`;
  return getCachedContext(
    userId,
    sessionId,
    'cross_session',
    cacheKey,
    async () => {
      const sources: string[] = [];
      let context = '';
      
      try {
        const enhancedContext = await crossSessionAnalysis.getEnhancedContext(userId, currentSessionType || 'school', maxTokens);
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
  );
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
  
  // Build context sections based on context type - each type gets ONLY what it needs
  const contextSections: { section: string; content: string; priority: number }[] = [];
  const allSources: string[] = [];
  
  switch (context) {
    case 'general': {
      // General: only session awareness (last 3 Q&A), NO session_result, NO KB, NO cross-session
      const sessionAwareness = buildSessionAwarenessPrompt(sessionContext, 'general');
      if (sessionAwareness) {
        contextSections.push({ section: 'session_awareness', content: sessionAwareness, priority: 10 });
      }
      break;
    }
    
    case 'knowledge_base': {
      // Knowledge_base: only KB semantic search (3 chunks), NO session_awareness, NO session_result
      const kbResult = await buildKnowledgeBaseContext(userId, sessionId, message, sessionContext?.sessionType);
      if (kbResult.context) {
        contextSections.push({ section: 'knowledge_base', content: kbResult.context, priority: 10 });
        allSources.push(...kbResult.sources);
      }
      break;
    }
    
    case 'medical':
    case 'psychological':
    case 'career':
    case 'relationship':
    case 'school': {
      // Domain contexts: minimal session_result (archetype + risk + 1 key field) + domain KB
      // NO session_awareness
      if (sessionContext?.result) {
        const r = sessionContext.result;
        let keyField = '';
        switch (context) {
          case 'medical': keyField = r.professionalDiagnosis || r.primaryPrecautions?.join('; ') || ''; break;
          case 'psychological': keyField = r.rootCauses?.join('; ') || r.counselingAdvice || ''; break;
          case 'career': keyField = r.suggestedActionPlan?.join('; ') || r.careerPathSuggestions?.map(c => c.title).join('; ') || ''; break;
          case 'relationship': keyField = r.interpersonalStrategy || r.counselingAdvice || ''; break;
          case 'school': keyField = r.suggestedActionPlan?.join('; ') || r.careerPathSuggestions?.map(c => c.title).join('; ') || ''; break;
        }
        const resultContent = `\n\nSESSION RESULT (${context.toUpperCase()}):\n- Archetype: ${r.archetype}\n- Risk: ${r.riskAssessment.level}\n- Key: ${keyField || r.counselingAdvice || 'N/A'}`;
        contextSections.push({ section: 'session_result', content: resultContent, priority: 9 });
        allSources.push('Current Session Results');
      }
      
      // Add domain-specific KB
      const stResult = await buildSessionTypeContext(userId, sessionId, context, sessionContext?.sessionType);
      if (stResult.context) {
        contextSections.push({ section: 'domain_knowledge', content: stResult.context, priority: 8 });
        allSources.push(...stResult.sources);
      }
      break;
    }
    
    case 'cross_session': {
      // Cross_session: only cross_session patterns (max 1500), NO session_awareness, NO session_result, NO domain KBs
      const csMaxTokens = 1500; // Hard limit for cross-session patterns
      const csResult = await buildCrossSessionContext(userId, sessionId, sessionContext?.sessionType, csMaxTokens);
      if (csResult.context) {
        contextSections.push({ section: 'cross_session', content: csResult.context, priority: 10 });
        allSources.push(...csResult.sources);
      }
      break;
    }
  }
  
  // Apply smart context selection with token budget
  const contextContent = selectContextSections(context, contextSections);
  
  const systemPrompt = SYSTEM_PROMPTS[context];
  const fullPrompt = `${systemPrompt}${contextContent}\n\nUSER MESSAGE: ${message}\n\nProvide a helpful, empathetic response. Reference relevant context when applicable.`;
  
  // Log token usage for monitoring
  const promptTokens = estimateTokens(fullPrompt);
  if (promptTokens > CONTEXT_TOKEN_BUDGETS[context] + RESPONSE_BUFFER) {
    console.warn(`Token budget exceeded for ${context}: ${promptTokens} tokens (budget: ${CONTEXT_TOKEN_BUDGETS[context] + RESPONSE_BUFFER})`);
  }
  
  try {
    const res = await aiService.chatViaProxy({
      session_type: sessionType,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `${contextContent}\n\nUSER MESSAGE: ${message}\n\nProvide a helpful, empathetic response. Reference relevant context when applicable.` },
      ],
    });
    const responseText = res.response || "I'm here to help. Could you tell me more about what you'd like to explore?";
    
    return {
      response: responseText,
      contextUsed: context,
      sources: [...new Set(allSources)],
      tokensUsed: promptTokens + estimateTokens(responseText),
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