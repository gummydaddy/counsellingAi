
/**
 * PRODUCTION ARCHITECTURE NOTE:
 * This service acts as the "Data Access Layer" (DAL).
 * 
 * CURRENT STATE: Uses 'DjangoBackendProvider' for PostgreSQL persistence via Django REST API.
 * FALLBACK: LocalStorageProvider for offline/demo mode.
 */

const STORAGE_KEY = 'mindpath_global_knowledge';
// API base URL - configurable via VITE_API_BASE_URL env var
// Development: '/api' (proxied to localhost:8000) - insights at '/api/common/insights/'
// Production (Vercel): 'https://your-backend.onrender.com/api' - insights at '/api/common/insights/'
import { authService } from './auth.service.ts';

const API_BASE = (import.meta as any).env?.VITE_API_BASE_URL || 'http://localhost:8000/api';
const INSIGHTS_API_BASE = `${API_BASE}/common`;

const authHeaders = (): Record<string, string> => {
  const token = authService.getAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
};

export interface ClinicalInsight {
  id?: string;
  sessionType: string;
  pattern: string;
  recommendation: string;
  confidenceScore?: number;
  usageCount?: number;
  createdAt?: string;
  timestamp?: number;
  userId?: string;
  embedding?: number[];
}

export interface SemanticSearchResult {
  id: string;
  sessionType: string;
  pattern: string;
  recommendation: string;
  confidenceScore: number;
  similarity: number;
}

// --- 1. THE ADAPTER INTERFACE (The Contract) ---
// Any database you use in the future must satisfy this contract.
interface DataProvider {
  getInsights(): Promise<ClinicalInsight[]>;
  addInsight(insight: ClinicalInsight): Promise<void>;
  getStats(): Promise<{ totalSessionsLearned: number; experienceLevel: string }>;
  getContext(sessionType: string): Promise<string>;
  semanticSearch(embedding: number[], sessionType?: string, limit?: number, threshold?: number, userId?: string): Promise<SemanticSearchResult[]>;
}

// --- 2. DJANGO BACKEND PROVIDER (Production) ---
const DjangoBackendProvider: DataProvider = {
  async getInsights(): Promise<ClinicalInsight[]> {
    try {
      const response = await fetch(`${INSIGHTS_API_BASE}/insights/`, { headers: authHeaders() });
      if (!response.ok) throw new Error('Failed to fetch insights');
      const data = await response.json();
      // Handle paginated response
      return (data.results || data).map((item: any) => ({
        id: item.id,
        sessionType: item.session_type,
        pattern: item.pattern,
        recommendation: item.recommendation,
        confidenceScore: item.confidence_score,
        usageCount: item.usage_count,
        createdAt: item.created_at,
        timestamp: item.created_at ? new Date(item.created_at).getTime() : Date.now(),
        userId: item.user_id,
      }));
    } catch (error) {
      console.warn('Django backend unavailable, falling back to localStorage:', error);
      return LocalStorageProvider.getInsights();
    }
  },

  async addInsight(insight: ClinicalInsight): Promise<void> {
    try {
      const response = await fetch(`${INSIGHTS_API_BASE}/insights/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          session_type: insight.sessionType,
          pattern: insight.pattern,
          recommendation: insight.recommendation,
          confidence_score: insight.confidenceScore || 0.8,
          user_id: insight.userId,
        }),
      });
      if (!response.ok) throw new Error('Failed to add insight');
    } catch (error) {
      console.warn('Django backend unavailable, falling back to localStorage:', error);
      return LocalStorageProvider.addInsight(insight);
    }
  },

  async getStats(): Promise<{ totalSessionsLearned: number; experienceLevel: string }> {
    try {
      const response = await fetch(`${INSIGHTS_API_BASE}/insights/stats/`, { headers: authHeaders() });
      if (!response.ok) throw new Error('Failed to fetch stats');
      return await response.json();
    } catch (error) {
      console.warn('Django backend unavailable, falling back to localStorage:', error);
      return LocalStorageProvider.getStats();
    }
  },

  async getContext(sessionType: string): Promise<string> {
    try {
      // Limit to top 3 insights by confidence score
      const response = await fetch(`${INSIGHTS_API_BASE}/insights/context/${sessionType}/?limit=3`, { headers: authHeaders() });
      if (!response.ok) throw new Error('Failed to fetch context');
      const data = await response.json();
      return data.context || '';
    } catch (error) {
      console.warn('Django backend unavailable, falling back to localStorage:', error);
      return LocalStorageProvider.getContext?.(sessionType) || '';
    }
  },

  async semanticSearch(embedding: number[], sessionType?: string, limit = 5, threshold = 0.7, userId?: string): Promise<SemanticSearchResult[]> {
    try {
      const body: any = {
        embedding,
        limit,
        threshold,
      };
      if (sessionType) body.session_type = sessionType;
      if (userId) body.user_id = userId;

      const response = await fetch(`${INSIGHTS_API_BASE}/insights/semantic-search/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error('Semantic search failed');
      const data = await response.json();
      return data.results || [];
    } catch (error) {
      console.warn('Django backend semantic search unavailable, falling back to localStorage:', error);
      return LocalStorageProvider.semanticSearch(embedding, sessionType, limit, threshold, userId);
    }
  },
};

// --- 3. LOCAL STORAGE IMPLEMENTATION (Fallback/Demo) ---
const LocalStorageProvider: DataProvider = {
  getInsights: async () => {
    const data = localStorage.getItem(STORAGE_KEY);
    return data ? JSON.parse(data) : [];
  },

  addInsight: async (insight: ClinicalInsight) => {
    const data = localStorage.getItem(STORAGE_KEY);
    const insights: ClinicalInsight[] = data ? JSON.parse(data) : [];
    
    // Keep only the most recent 20 high-quality insights
    const updated = [insight, ...insights].slice(0, 20);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  },

  getStats: async () => {
    const data = localStorage.getItem(STORAGE_KEY);
    const insights = data ? JSON.parse(data) : [];
    return {
      totalSessionsLearned: insights.length,
      experienceLevel: insights.length < 5 ? 'Novice' : insights.length < 15 ? 'Practitioner' : 'Senior Specialist'
    };
  },

  getContext: async (sessionType: string): Promise<string> => {
    const data = localStorage.getItem(STORAGE_KEY);
    const insights: ClinicalInsight[] = data ? JSON.parse(data) : [];
    const relevant = insights
      .filter(i => i.sessionType === sessionType)
      .sort((a, b) => (b.confidenceScore || 0) - (a.confidenceScore || 0))
      .slice(0, 3); // Limit to top 3 by confidence score
    
    if (relevant.length === 0) return "";

    return `
      PREVIOUS LEARNINGS FROM SUCCESSFUL SESSIONS (Session Type: ${sessionType}):
      ${relevant.map((i, idx) => `${idx + 1}. Observed Pattern: ${i.pattern}. Clinical Rule: ${i.recommendation}`).join('\n')}
      
      INSTRUCTION: Use these past patterns to make your current analysis more precise.
    `;
  },

  semanticSearch: async (embedding: number[], sessionType?: string, limit = 5, threshold = 0.7, userId?: string): Promise<SemanticSearchResult[]> => {
    const data = localStorage.getItem(STORAGE_KEY);
    const insights: ClinicalInsight[] = data ? JSON.parse(data) : [];
    
    // Filter by session type and user if provided
    let filtered = insights;
    if (sessionType) {
      filtered = filtered.filter(i => i.sessionType === sessionType);
    }
    if (userId) {
      filtered = filtered.filter(i => i.userId === userId);
    }
    
    // Simple cosine similarity for localStorage fallback
    const cosineSimilarity = (a: number[], b: number[]): number => {
      if (a.length !== b.length) return 0;
      const dotProduct = a.reduce((sum, val, i) => sum + val * b[i], 0);
      const magnitudeA = Math.sqrt(a.reduce((sum, val) => sum + val * val, 0));
      const magnitudeB = Math.sqrt(b.reduce((sum, val) => sum + val * val, 0));
      if (magnitudeA === 0 || magnitudeB === 0) return 0;
      return dotProduct / (magnitudeA * magnitudeB);
    };
    
    const results = filtered
      .filter(i => i.embedding) // Only insights with embeddings
      .map(i => ({
        ...i,
        similarity: cosineSimilarity(embedding, i.embedding!),
      }))
      .filter(i => i.similarity > threshold)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);
    
    return results.map(r => ({
      id: r.id || '',
      sessionType: r.sessionType,
      pattern: r.pattern,
      recommendation: r.recommendation,
      confidenceScore: r.confidenceScore || 0,
      similarity: r.similarity,
    }));
  },
};

// --- 4. EXPORTED SERVICE (Uses the chosen Provider) ---
// Use Django backend in production, localStorage as fallback
const CurrentProvider: DataProvider = DjangoBackendProvider;

export const KnowledgeBaseService = {
  getInsights: () => CurrentProvider.getInsights(),
  
  addInsight: (insight: ClinicalInsight) => CurrentProvider.addInsight(insight),
  
  getStats: () => CurrentProvider.getStats(),

  // This helper combines data logic with business logic
  getLearningContext: async (sessionType: string): Promise<string> => {
    return CurrentProvider.getContext(sessionType);
  },

  // Semantic search with user filtering
  semanticSearch: async (embedding: number[], sessionType?: string, limit = 5, threshold = 0.7, userId?: string): Promise<SemanticSearchResult[]> => {
    return CurrentProvider.semanticSearch(embedding, sessionType, limit, threshold, userId);
  },

  // NEW: Semantic search with query text - generates embedding and returns formatted context
  semanticSearchWithQuery: async (query: string, sessionType?: string, limit = 3, threshold = 0.7, userId?: string): Promise<{ context: string; sources: string[] }> => {
    try {
      const { embeddingService } = await import('./embeddingService.ts');
      const { embedding } = await embeddingService.generateEmbedding(query);
      const results = await CurrentProvider.semanticSearch(embedding, sessionType, limit, threshold, userId);
      
      if (results.length === 0) {
        return { context: '', sources: [] };
      }
      
      const context = `
RELEVANT CLINICAL KNOWLEDGE (Semantic Search):
${results.map((r, i) => `${i + 1}. [${r.sessionType}] ${r.pattern} → ${r.recommendation} (similarity: ${(r.similarity * 100).toFixed(1)}%)`).join('\n')}
`;
      
      return { 
        context, 
        sources: ['Clinical Knowledge Base (Semantic)'] 
      };
    } catch (error) {
      console.warn('Semantic search failed, falling back to getLearningContext:', error);
      const fallbackContext = await CurrentProvider.getContext(sessionType || 'general');
      return { 
        context: fallbackContext ? `\n\nRELEVANT CLINICAL KNOWLEDGE:\n${fallbackContext}\n` : '', 
        sources: ['Clinical Knowledge Base'] 
      };
    }
  },
};
