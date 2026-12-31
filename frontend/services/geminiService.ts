import { Answer, AnalysisResult, Question, MCQAnswer, SessionType } from "../types.ts";
import { authService } from "./auth.service.ts";

// --- Types & Interfaces ---

export type AIProvider = 'gemini' | 'openrouter' | 'openai' | 'anthropic' | 'groq' | 'kira';

export interface ProxyChatRequest {
  provider?: AIProvider;
  session_type?: SessionType;
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
}

export interface ProxyChatResponse {
  response: string;
  model: string;
  provider: string;
  tokens: number;
}

export interface StreamChunk {
  content: string;
  done: boolean;
}

type OperationName = 'questions' | 'rapport' | 'deep_dive' | 'analysis' | 'meta_insight';

// --- Constants ---

const FALLBACK_QUESTIONS = [
  { text: "What is the main challenge you are facing right now?", category: "general" },
  { text: "How does this situation make you feel?", category: "emotional" },
  { text: "What specific outcome are you hoping for?", category: "goal" },
  { text: "Have you tried any solutions so far? If so, what?", category: "action" },
  { text: "What support do you feel you need most?", category: "needs" }
];

// --- Transport helpers ---

const getApiBaseUrl = (): string =>
  (import.meta as any).env?.VITE_API_BASE_URL || 'http://localhost:8000/api';

const getAuthHeaders = (): Record<string, string> => {
  const token = authService.getAccessToken();
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
};

async function postJson<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`${getApiBaseUrl()}${path}`, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error((err as any).error || `Request failed: ${response.statusText}`);
  }
  return response.json();
}

// --- Service Implementation ---

class AIService {
  private readonly MAX_CONTEXT_TOKENS = 1500;

  async chatViaProxy(request: ProxyChatRequest): Promise<ProxyChatResponse> {
    const payload = {
      messages: request.messages,
      session_type: request.session_type,
    };
    return postJson<ProxyChatResponse>('/common/ai/chat/', payload);
  }

  async *streamChatViaProxy(request: ProxyChatRequest): AsyncGenerator<StreamChunk> {
    const res = await this.chatViaProxy(request);
    if (res.response) {
      yield { content: res.response, done: false };
    }
    yield { content: '', done: true };
  }

  // Summarize QA history to fit within token budget (kept for parity).
  public summarizeQA(answers: Answer[]): string {
    const full = answers.map(a => `Q: ${a.questionText}\nA: ${a.userResponse}`).join("\n\n");
    const estTokens = Math.ceil(full.length / 4);
    if (estTokens <= this.MAX_CONTEXT_TOKENS) return full;

    const keepFirst = 2;
    const keepLast = 3;
    const middle = answers.slice(keepFirst, -keepLast);
    let result = answers.slice(0, keepFirst).map(a => `Q: ${a.questionText}\nA: ${a.userResponse}`).join("\n\n");
    if (middle.length > 0) {
      result += `\n[${middle.length} responses summarized]\n\n`;
    }
    result += answers.slice(-keepLast).map(a => `Q: ${a.questionText}\nA: ${a.userResponse}`).join("\n\n");
    return result;
  }
}

export const aiService = new AIService();

async function runOperation<T>(operation: OperationName, sessionType: SessionType, payload: Record<string, unknown>): Promise<T> {
  return postJson<T>('/common/ai/operation/', {
    operation,
    session_type: sessionType,
    payload,
  });
}

const extractQuestions = (raw: any): Array<{ text: string; category: string }> => {
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.questions)) return raw.questions;
  return [];
};

// --- Public operations (server-side gateway) ---

export const generatePhase1Questions = async (
  mcqAnswers: MCQAnswer[] | null,
  sessionType: SessionType,
  counselorNotes: string | null = null,
  _userId?: string
): Promise<Question[]> => {
  try {
    const raw = await runOperation<any>('questions', sessionType, {
      mcq_answers: mcqAnswers || [],
      counselor_notes: counselorNotes || '',
    });
    const data = extractQuestions(raw);
    if (!data.length) throw new Error('empty questions');
    return data.map((q, idx) => ({
      id: 50 + idx,
      text: q.text || "Follow up question...",
      category: q.category || "general",
      isDynamic: true,
    }));
  } catch (error) {
    console.error("Phase 1 Generation failed, using fallback:", error);
    return FALLBACK_QUESTIONS.map((q, idx) => ({
      id: 50 + idx,
      text: q.text,
      category: q.category,
      isDynamic: true,
    }));
  }
};

export const generateRapportQuestion = async (previousAnswers: Answer[], sessionType: SessionType): Promise<Question> => {
  try {
    const raw = await runOperation<{ text: string; category?: string }>('rapport', sessionType, {
      answers: previousAnswers,
    });
    return { id: 75, text: raw?.text || "How are you feeling?", category: "rapport", isDynamic: true };
  } catch (e) {
    return { id: 75, text: "How does this make you feel overall?", category: "rapport", isDynamic: true };
  }
};

export const generateDeepDiveQuestions = async (previousAnswers: Answer[], sessionType: SessionType): Promise<Question[]> => {
  try {
    const raw = await runOperation<any>('deep_dive', sessionType, {
      answers: previousAnswers,
    });
    const data = extractQuestions(raw);
    return data.map((q, idx) => ({
      id: 100 + idx,
      text: q.text || "Elaborate further...",
      category: q.category || "deep_dive",
      isDynamic: true,
    }));
  } catch (error) {
    return FALLBACK_QUESTIONS.map((q, idx) => ({
      id: 100 + idx,
      text: "Could you tell me more about that?",
      category: "deep_dive",
      isDynamic: true,
    }));
  }
};

export const analyzeStudentAnswers = async (answers: Answer[], sessionType: SessionType, _userId?: string): Promise<AnalysisResult> => {
  const res = await runOperation<AnalysisResult>('analysis', sessionType, { answers });
  if (res) res.sessionType = sessionType;
  return res || ({} as AnalysisResult);
};

export const generateMetaInsight = async (result: AnalysisResult, answers: Answer[]): Promise<{ pattern: string; recommendation: string }> => {
  try {
    const res = await runOperation<{ pattern: string; recommendation: string }>(
      'meta_insight',
      result.sessionType || 'school',
      { result, answers }
    );
    return res || { pattern: "Undetermined", recommendation: "Standard protocol" };
  } catch (e) {
    return { pattern: "Undetermined", recommendation: "Standard protocol" };
  }
};
