/*
 * Project: MediaTracker AI
 * Copyright (C) 2026 Victor Ramones
 * Licensed under the GNU General Public License v3.0
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { GoogleGenAI } from '@google/genai';
import { GEMINI_MODEL, generateGeminiContent } from '../geminiModel';

type GenerateContent = (params: unknown) => Promise<unknown>;

const fakeAi = () => {
  const generateContent = vi.fn<GenerateContent>();
  return {
    generateContent,
    ai: { models: { generateContent } } as unknown as GoogleGenAI,
  };
};

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

const grounded = { contents: 'hi', config: { tools: [{ googleSearch: {} }] } };
const plain = { contents: 'hi', config: { temperature: 0.2 } };

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('generateGeminiContent', () => {
  it('sends the current model on the happy path', async () => {
    const { ai, generateContent } = fakeAi();
    generateContent.mockResolvedValueOnce({ text: 'ok' });

    const response = await generateGeminiContent(ai, grounded);

    expect(response).toEqual({ text: 'ok' });
    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(generateContent.mock.calls[0][0]).toMatchObject({ model: GEMINI_MODEL });
  });

  it('falls back to the next model when the primary is retired (404)', async () => {
    const { ai, generateContent } = fakeAi();
    generateContent
      .mockRejectedValueOnce(httpError(404))
      .mockResolvedValueOnce({ text: 'ok' });

    const response = await generateGeminiContent(ai, plain);

    expect(response).toEqual({ text: 'ok' });
    expect(generateContent).toHaveBeenCalledTimes(2);
    const secondModel = (generateContent.mock.calls[1][0] as { model: string }).model;
    expect(secondModel).not.toBe(GEMINI_MODEL);
  });

  it('retries a grounded call without tools when the plan refuses grounding', async () => {
    const { ai, generateContent } = fakeAi();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    generateContent
      .mockRejectedValueOnce(httpError(403))
      .mockResolvedValueOnce({ text: 'ok' });

    const response = await generateGeminiContent(ai, grounded);

    expect(response).toEqual({ text: 'ok' });
    expect(generateContent).toHaveBeenCalledTimes(2);
    const retry = generateContent.mock.calls[1][0] as {
      model: string;
      config?: { tools?: unknown };
    };
    expect(retry.model).toBe(GEMINI_MODEL);
    expect(retry.config?.tools).toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });

  it('retries without tools for any 4xx grounding rejection (e.g. 429)', async () => {
    const { ai, generateContent } = fakeAi();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    generateContent
      .mockRejectedValueOnce(httpError(429))
      .mockResolvedValueOnce({ text: 'ok' });

    const response = await generateGeminiContent(ai, grounded);

    expect(response).toEqual({ text: 'ok' });
    expect(generateContent).toHaveBeenCalledTimes(2);
    const retry = generateContent.mock.calls[1][0] as { config?: { tools?: unknown } };
    expect(retry.config?.tools).toBeUndefined();
  });

  it('throws a real error untouched instead of masking it', async () => {
    const { ai, generateContent } = fakeAi();
    generateContent.mockRejectedValueOnce(httpError(500));

    await expect(generateGeminiContent(ai, grounded)).rejects.toMatchObject({ status: 500 });
    expect(generateContent).toHaveBeenCalledTimes(1);
  });

  it('does not retry without tools when there were no tools to drop', async () => {
    const { ai, generateContent } = fakeAi();
    generateContent.mockRejectedValueOnce(httpError(400));

    await expect(generateGeminiContent(ai, plain)).rejects.toMatchObject({ status: 400 });
    expect(generateContent).toHaveBeenCalledTimes(1);
  });

  it('throws the last error when every model is retired', async () => {
    const { ai, generateContent } = fakeAi();
    generateContent.mockRejectedValue(httpError(404));

    await expect(generateGeminiContent(ai, plain)).rejects.toMatchObject({ status: 404 });
    expect(generateContent.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});
