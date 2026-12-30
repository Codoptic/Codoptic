import { generateImage, type IMAGE_MODELS } from '@/lib/agent/freerouter/client';
import type { ImageRequest, ModelInfo, ProviderAdapter, ProviderCall } from '../types';

/**
 * FreeRouter's free picture models, through the existing FreeRouter client (POST /images/generations, one picture per
 * call). It takes a prompt only: no editing and no reference pictures, which the catalogue already says.
 */
export const freerouterAdapter: ProviderAdapter = {
  provider: 'freerouter',
  async generate(model: ModelInfo, req: ImageRequest, call: ProviderCall): Promise<Uint8Array[]> {
    const out: Uint8Array[] = [];
    for (let i = 0; i < req.count; i++) {
      const image = await generateImage(
        { prompt: req.prompt, model: model.apiModel as (typeof IMAGE_MODELS)[number], size: req.size },
        { signal: call.signal },
      );
      out.push(new Uint8Array(Buffer.from(image.b64, 'base64')));
    }
    return out;
  },
};
