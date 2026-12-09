'use strict';

/**
 * TASK-156: puerto del motor de IA externo (Groq), inyectable para probar sin
 * red. La clave vive solo en el entorno del backend (`GROQ_API_KEY`) y nunca se
 * registra, se devuelve ni se incluye en los errores.
 */

const env = require('../config/env');

const GROQ_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_MODEL = 'llama-3.1-8b-instant';
const DEFAULT_TIMEOUT_MS = 15000;

const createGroqError = (code, message) => {
  const error = new Error(message);
  error.code = code;
  return error;
};

const createGroqClient = ({
  apiKey = env.groqApiKey,
  model = env.groqModel || DEFAULT_MODEL,
  fetchImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) => {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  const modelName = typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_MODEL;
  const limiteMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;

  const isConfigured = () => key.length > 0;

  /**
   * Envía el prompt y devuelve SOLO el texto de la respuesta. Cualquier fallo
   * se traduce a `GROQ_ERROR` sin incluir clave, cabeceras, cuerpo remoto ni
   * detalles de conexión.
   */
  const complete = async ({ system, user, temperature = 0.4, maxTokens = 1400 } = {}) => {
    if (!isConfigured()) {
      throw createGroqError('GROQ_NOT_CONFIGURED', 'El motor de IA no está configurado.');
    }
    const doFetch = fetchImpl || globalThis.fetch;
    if (typeof doFetch !== 'function') {
      throw createGroqError('GROQ_ERROR', 'El motor de IA no respondió.');
    }

    let response;
    try {
      response = await doFetch(GROQ_ENDPOINT, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model: modelName,
          temperature,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: String(system || '') },
            { role: 'user', content: String(user || '') },
          ],
        }),
        signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(limiteMs)
          : undefined,
      });
    } catch (error) {
      void error; // el error original puede contener datos de conexión
      throw createGroqError('GROQ_ERROR', 'El motor de IA no respondió.');
    }

    if (!response || response.ok !== true) {
      throw createGroqError('GROQ_ERROR', 'El motor de IA no respondió.');
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      void error;
      throw createGroqError('GROQ_ERROR', 'El motor de IA no respondió.');
    }

    const content = data && Array.isArray(data.choices) && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : '';
    if (typeof content !== 'string' || !content.trim()) {
      throw createGroqError('GROQ_ERROR', 'El motor de IA no respondió.');
    }
    return content;
  };

  return { isConfigured, complete, model: modelName };
};

module.exports = { createGroqClient, GROQ_ENDPOINT, DEFAULT_MODEL };
