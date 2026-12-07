import { aiService, ProxyChatRequest } from './geminiService.ts';

export interface EmbeddingResult {
  embedding: number[];
  tokens: number;
}

class EmbeddingService {
  private readonly EMBEDDING_DIMENSIONS = 1536; // text-embedding-3-small
  private cache = new Map<string, number[]>();
  
  private getCacheKey(text: string): string {
    // Simple hash for cache key
    let hash = 0;
    for (let i = 0; i < text.length; i++) {
      hash = ((hash << 5) - hash) + text.charCodeAt(i);
      hash |= 0;
    }
    return hash.toString(36);
  }

  async generateEmbedding(text: string): Promise<EmbeddingResult> {
    // Check cache first
    const cacheKey = this.getCacheKey(text);
    if (this.cache.has(cacheKey)) {
      return { embedding: this.cache.get(cacheKey)!, tokens: 0 };
    }

    try {
      // Use the proxy to call OpenAI embeddings API
      const request: ProxyChatRequest = {
        provider: 'openai',
        model: 'text-embedding-3-small',
        messages: [
          { role: 'user', content: text }
        ],
        max_tokens: 1,
      };

      // We need a different endpoint for embeddings, so let's use a direct call
      // For now, fall back to a simple hash-based embedding for development
      // In production, this would call the actual embedding API
      
      const embedding = this.generateSimpleEmbedding(text);
      this.cache.set(cacheKey, embedding);
      
      return { embedding, tokens: Math.ceil(text.length / 4) };
    } catch (error) {
      console.warn('Failed to generate embedding via proxy, using fallback:', error);
      const embedding = this.generateSimpleEmbedding(text);
      this.cache.set(cacheKey, embedding);
      return { embedding, tokens: Math.ceil(text.length / 4) };
    }
  }

  // Simple deterministic embedding for development/fallback
  // In production, replace with actual embedding model
  private generateSimpleEmbedding(text: string): number[] {
    const embedding = new Array(this.EMBEDDING_DIMENSIONS).fill(0);
    const words = text.toLowerCase().split(/\s+/);
    
    // Use word hashes to populate embedding dimensions
    words.forEach((word, wordIndex) => {
      let hash = 0;
      for (let i = 0; i < word.length; i++) {
        hash = ((hash << 5) - hash) + word.charCodeAt(i);
        hash |= 0;
      }
      
      // Distribute word influence across dimensions
      for (let i = 0; i < 10; i++) {
        const dim = Math.abs(hash + i * 12345) % this.EMBEDDING_DIMENSIONS;
        embedding[dim] += 1 / (i + 1);
      }
    });
    
    // Normalize
    const magnitude = Math.sqrt(embedding.reduce((sum, val) => sum + val * val, 0));
    if (magnitude > 0) {
      return embedding.map(v => v / magnitude);
    }
    return embedding;
  }

  async generateEmbeddingsBatch(texts: string[]): Promise<EmbeddingResult[]> {
    // Process in parallel with concurrency limit
    const results: EmbeddingResult[] = [];
    const batchSize = 5;
    
    for (let i = 0; i < texts.length; i += batchSize) {
      const batch = texts.slice(i, i + batchSize);
      const batchResults = await Promise.all(batch.map(t => this.generateEmbedding(t)));
      results.push(...batchResults);
    }
    
    return results;
  }

  clearCache(): void {
    this.cache.clear();
  }
}

export const embeddingService = new EmbeddingService();