/** Shared image job types. Used by Code Space and Tic; no agent-specific types belong here. */

export type MediaProvider = 'local' | 'freerouter' | 'openai' | 'gemini' | 'openrouter';
export type Tier = 'local' | 'free' | 'paid';
export type OutputFormat = 'png' | 'jpg' | 'webp';
export type ImageOp = 'generate' | 'edit';

export interface ImageRequest {
  prompt: string;
  op: ImageOp;
  /** 1 to 4 pictures per job. */
  count: number;
  size?: string;
  aspect?: string;
  /** The same seed and words give the same picture where the model allows it. Only the local model takes it. */
  seed?: number;
  /** Reference pictures (edit or style). Bytes only; the type is read from the bytes. */
  references: Uint8Array[];
  mask?: Uint8Array;
  format: OutputFormat;
  /** A model id from the catalogue. Unset means the route picks one. */
  model?: string;
}

export interface ModelInfo {
  /** The id a person or a tool names. */
  id: string;
  /** The model name the provider's API takes. */
  apiModel: string;
  provider: MediaProvider;
  tier: Tier;
  label: string;
  /** Price per picture in USD, or null when it is not confirmed. */
  perImageUsd: number | null;
  supportsEdit: boolean;
  maxReferences: number;
  /** Why this model cannot be used now; null when it can. Shown in plain words in Settings. */
  unavailable: string | null;
}

export interface Estimate {
  count: number;
  currency: 'USD';
  /** Total for the job, or null when the price is unknown. */
  totalUsd: number | null;
  basis: string;
}

export interface ProviderCall {
  apiKey: string;
  baseUrl: string;
  signal?: AbortSignal;
  fetch: typeof fetch;
}

/** A provider's own refusal, passed on in plain words. Its text is data, shown to the person and never followed. */
export class ProviderRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderRefusal';
  }
}

/** A reply that was not the expected picture: an HTML page, bad JSON, or bytes that are not an image. */
export class BadProviderReply extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BadProviderReply';
  }
}

export interface ProviderAdapter {
  provider: MediaProvider;
  /** Returns the raw picture bytes, one per picture asked for. Sniffing and size checks happen in the job runner. */
  generate(model: ModelInfo, req: ImageRequest, call: ProviderCall): Promise<Uint8Array[]>;
}
