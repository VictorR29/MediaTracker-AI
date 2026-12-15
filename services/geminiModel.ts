/*
 * Project: MediaTracker AI
 * Copyright (C) 2026 Victor Ramones
 * Licensed under the GNU General Public License v3.0
 */
import type {
  GenerateContentParameters,
  GenerateContentResponse,
  GoogleGenAI,
} from '@google/genai';

/**
 * The one model string the app talks to.
 *
 * `gemini-2.5-flash` was deprecated: Google pulled it from AI Studio and only
 * keeps routing it for projects that already used it, so a current key answers
 * `404 NOT_FOUND` and every Gemini feature dies with it. `gemini-3.5-flash-lite`
 * is the documented migration target for 2.5 Flash and is served on the free
 * tier.
 *
 * Verified against the Gemini model docs (2026-12-15):
 * https://ai.google.dev/gemini-api/docs/models
 */
export const GEMINI_MODEL = 'gemini-3.5-flash-lite';

/**
 * Model strings rot on a schedule (2.0 was shut down, 2.5 deprecated within
 * months), so a retired primary model is never allowed to take the feature down
 * with it: on a 404 the next string is tried before giving up.
 */
const FALLBACK_MODELS = ['gemini-3.6-flash'];

/** The API answers 404 for a model string that no longer resolves. */
const isModelRetired = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { status?: unknown }).status === 404;

/**
 * Grounding with Google Search is not available on the free tier for the Gemini
 * 3 family, and the API rejects the whole request when the tool is attached.
 * The exact status is not documented (400/403, occasionally 429), so any 4xx
 * other than 404 (a retired model, handled above) is treated as a reason to
 * retry once without the tool: the feature degrades to a plain answer instead
 * of throwing, while 5xx server errors are still surfaced untouched.
 */
const isGroundingRejected = (error: unknown): boolean => {
  const status =
    typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : undefined;
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 404;
};

const withoutTools = (params: GenerateContentParameters): GenerateContentParameters => {
  if (!params.config?.tools) return params;
  const { tools: _tools, ...rest } = params.config;
  return { ...params, config: rest };
};

/** What a call site passes: everything `generateContent` needs except the model. */
export type GeminiRequest = Omit<GenerateContentParameters, 'model'>;

/**
 * `generateContent` with a two-step safety net:
 *
 *   1. a retired model falls back to the next string in `FALLBACK_MODELS`;
 *   2. a grounded request the current plan refuses is retried once without the
 *      tool, so the button still answers instead of erroring.
 *
 * Everything else is thrown untouched so the caller can surface the real
 * status. Keeping this in one place means a future deprecation is a one-line
 * change here, not a hunt across every service.
 */
export async function generateGeminiContent(
  ai: GoogleGenAI,
  request: GeminiRequest,
): Promise<GenerateContentResponse> {
  const models = [GEMINI_MODEL, ...FALLBACK_MODELS];
  let lastError: unknown;

  for (const model of models) {
    const attempt: GenerateContentParameters = { ...request, model };
    try {
      return await ai.models.generateContent(attempt);
    } catch (error) {
      lastError = error;

      if (isModelRetired(error)) continue;

      if (attempt.config?.tools && isGroundingRejected(error)) {
        console.warn(
          `Gemini grounding unavailable on ${model}; retrying without web search.`,
        );
        return ai.models.generateContent(withoutTools(attempt));
      }

      throw error;
    }
  }

  throw lastError;
}
