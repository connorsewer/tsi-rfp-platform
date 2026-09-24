/**
 * D-082. The embedding model's settings and the embedder's shape, with no imports, so retrieval
 * code that also reaches the browser bundle can name them without pulling in the gateway.
 */

export const EMBEDDING = {
  provider: "openai" as const,
  model_id: "text-embedding-3-small",
  /** Shortened (the model supports it natively); 512 keeps 3,200 answers at about 6.6 MB. */
  dimensions: 512,
  input_per_million_usd: 0.02,
};

/** The model's input limit is 8,191 tokens; callers trim well below it. */
export const MAX_EMBED_CHARS = 8_000;

export interface EmbedContext {
  rfp_id: string | null;
  correlation_id: string;
}

export type Embedder = (texts: string[], ctx: EmbedContext) => Promise<Float32Array[]>;
