import { ChatContext, AnalysisResult } from '../types.ts';

interface CacheEntry {
  context: string;
  sources: string[];
  timestamp: number;
  tokenCount: number;
}

interface CacheKey {
  userId: string;
  sessionId: string | undefined;
  contextType: ChatContext;
  queryHash: string;
}

class ContextCache {
  private memoryCache = new Map<string, CacheEntry>();
  private readonly TTL = 5 * 60 * 1000; // 5 minutes
  private readonly MAX_ENTRIES = 200;
  private readonly STORAGE_KEY = 'mindpath_context_cache_';

  private getStorageKey(userId: string): string {
    return `${this.STORAGE_KEY}${userId}`;
  }

  private generateQueryHash(query: string): string {
    let hash = 0;
    for (let i = 0; i < query.length; i++) {
      hash = ((hash << 5) - hash) + query.charCodeAt(i);
      hash |= 0;
    }
    return hash.toString(36);
  }

  private buildCacheKey(userId: string, sessionId: string | undefined, contextType: ChatContext, query: string): string {
    const queryHash = this.generateQueryHash(query);
    const sessionPart = sessionId || 'general';
    return `${userId}:${sessionPart}:${contextType}:${queryHash}`;
  }

  get(userId: string, sessionId: string | undefined, contextType: ChatContext, query: string): CacheEntry | null {
    const key = this.buildCacheKey(userId, sessionId, contextType, query);
    
    // Check memory cache first
    const memoryEntry = this.memoryCache.get(key);
    if (memoryEntry && Date.now() - memoryEntry.timestamp < this.TTL) {
      return memoryEntry;
    }
    
    // Check localStorage cache
    try {
      const storageKey = this.getStorageKey(userId);
      const stored = localStorage.getItem(storageKey);
      if (stored) {
        const cache = JSON.parse(stored);
        const entry = cache[key];
        if (entry && Date.now() - entry.timestamp < this.TTL) {
          // Promote to memory cache
          this.memoryCache.set(key, entry);
          return entry;
        }
      }
    } catch {
      // Ignore storage errors
    }
    
    return null;
  }

  set(userId: string, sessionId: string | undefined, contextType: ChatContext, query: string, entry: CacheEntry): void {
    const key = this.buildCacheKey(userId, sessionId, contextType, query);
    
    // Add to memory cache
    this.memoryCache.set(key, entry);
    
    // Enforce memory cache size limit
    if (this.memoryCache.size > this.MAX_ENTRIES) {
      const firstKey = this.memoryCache.keys().next().value;
      if (firstKey) this.memoryCache.delete(firstKey);
    }
    
    // Persist to localStorage
    try {
      const storageKey = this.getStorageKey(userId);
      let cache: Record<string, CacheEntry> = {};
      const stored = localStorage.getItem(storageKey);
      if (stored) {
        cache = JSON.parse(stored);
      }
      cache[key] = entry;
      
      // Clean expired entries and enforce size
      const now = Date.now();
      Object.keys(cache).forEach(k => {
        if (now - cache[k].timestamp > this.TTL) {
          delete cache[k];
        }
      });
      
      // Keep only most recent entries
      const entries = Object.entries(cache);
      if (entries.length > this.MAX_ENTRIES * 2) {
        entries.sort((a, b) => b[1].timestamp - a[1].timestamp);
        cache = Object.fromEntries(entries.slice(0, this.MAX_ENTRIES * 2));
      }
      
      localStorage.setItem(storageKey, JSON.stringify(cache));
    } catch {
      // Ignore storage errors (quota exceeded, etc.)
    }
  }

  invalidate(userId: string, sessionId?: string): void {
    const prefix = sessionId ? `${userId}:${sessionId}` : userId;
    
    // Clear from memory cache
    for (const key of this.memoryCache.keys()) {
      if (key.startsWith(prefix)) {
        this.memoryCache.delete(key);
      }
    }
    
    // Clear from localStorage
    try {
      const storageKey = this.getStorageKey(userId);
      const stored = localStorage.getItem(storageKey);
      if (stored) {
        const cache = JSON.parse(stored);
        Object.keys(cache).forEach(key => {
          if (key.startsWith(prefix)) {
            delete cache[key];
          }
        });
        localStorage.setItem(storageKey, JSON.stringify(cache));
      }
    } catch {
      // Ignore errors
    }
  }

  clearUserCache(userId: string): void {
    this.invalidate(userId);
  }

  // Get cache stats for monitoring
  getStats(userId: string): { memoryEntries: number; storageEntries: number; hitRate: number } {
    let storageEntries = 0;
    try {
      const storageKey = this.getStorageKey(userId);
      const stored = localStorage.getItem(storageKey);
      if (stored) {
        storageEntries = Object.keys(JSON.parse(stored)).length;
      }
    } catch {
      // Ignore
    }
    
    return {
      memoryEntries: this.memoryCache.size,
      storageEntries,
      hitRate: 0, // Would need hit/miss counters for accurate rate
    };
  }
}

export const contextCache = new ContextCache();

// Helper function to cache context building
export async function getCachedContext(
  userId: string,
  sessionId: string | undefined,
  contextType: ChatContext,
  query: string,
  buildFn: () => Promise<{ context: string; sources: string[] }>
): Promise<{ context: string; sources: string[] }> {
  const cached = contextCache.get(userId, sessionId, contextType, query);
  if (cached) {
    return { context: cached.context, sources: cached.sources };
  }
  
  const result = await buildFn();
  
  // Only cache if context is substantial
  if (result.context.length > 100) {
    const tokenCount = Math.ceil(result.context.length / 4);
    contextCache.set(userId, sessionId, contextType, query, {
      ...result,
      timestamp: Date.now(),
      tokenCount,
    });
  }
  
  return result;
}