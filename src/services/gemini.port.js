'use strict';

/**
 * TASK-171: puerto del proveedor de respaldo del motor de IA (Google Gemini)
 * por HTTP directo, sin SDK, inyectable para probar sin red.
 *
 * La clave vive solo en el entorno del backend (`GEMINI_API_KEY`) y forma parte
 * de la URL de la petición, así que NUNCA se registra, se devuelve ni se incluye
 * en un error: los errores usan mensajes genéricos.
 */

const env = require('../config/env');

const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const DEFAULT_MODEL = 'gemini-1.5-flash';
const DEFAULT_TIMEOUT_MS = 15000;

const createGeminiError = (code, message) => {
  const error = new Error(message);
  error.code = code;
  return error;
};

const createGeminiClient = ({
  apiKey = env.geminiApiKey,
  model = env.geminiModel || DEFAULT_MODEL,
  fetchImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) => {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  const modelName = typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_MODEL;
  const limiteMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS;

  const isConfigured = () => key.length > 0;

  /**
   * Envía el prompt y devuelve SOLO el texto concatenado de
   * `candidates[0].content.parts`. Cualquier fallo (HTTP no exitoso, timeout,
   * red, bloqueo de seguridad, cuerpo inválido o texto vacío) se traduce a
   * `GEMINI_ERROR` sin incluir clave, URL, cabeceras, cuerpo remoto ni detalles
   * de conexión.
   */
  const complete = async ({ system, user, temperature = 0.4, maxTokens = 1400 } = {}) => {
    if (!isConfigured()) {
      throw createGeminiError('GEMINI_NOT_CONFIGURED', 'El motor de IA no está configurado.');
    }
    const doFetch = fetchImpl || globalThis.fetch;
    if (typeof doFetch !== 'function') {
      throw createGeminiError('GEMINI_ERROR', 'El motor de IA no respondió.');
    }

    let response;
    try {
      response = await doFetch(
        `${GEMINI_API_BASE}/${encodeURIComponent(modelName)}:generateContent?key=${encodeURIComponent(key)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            system_instruction: { parts: [{ text: String(system || '') }] },
            contents: [{ role: 'user', parts: [{ text: String(user || '') }] }],
            generationConfig: { temperature, maxOutputTokens: maxTokens },
          }),
          signal: typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
            ? AbortSignal.timeout(limiteMs)
            : undefined,
        },
      );
    } catch (error) {
      void error; // el error original puede contener clave, URL o datos de conexión
      throw createGeminiError('GEMINI_ERROR', 'El motor de IA no respondió.');
    }

    if (!response || response.ok !== true) {
      throw createGeminiError('GEMINI_ERROR', 'El motor de IA no respondió.');
    }

    let data;
    try {
      data = await response.json();
    } catch (error) {
      void error;
      throw createGeminiError('GEMINI_ERROR', 'El motor de IA no respondió.');
    }

    const bloqueado = Boolean(data && data.promptFeedback && data.promptFeedback.blockReason);
    const contenido = data && Array.isArray(data.candidates) && data.candidates[0]
      ? data.candidates[0].content
      : null;
    const partes = contenido && Array.isArray(contenido.parts) ? contenido.parts : [];
    const texto = partes
      .filter((parte) => parte && typeof parte.text === 'string')
      .map((parte) => parte.text)
      .join('');

    if (bloqueado || !texto.trim()) {
      throw createGeminiError('GEMINI_ERROR', 'El motor de IA no respondió.');
    }
    return texto;
  };

  return { isConfigured, complete, model: modelName };
};

module.exports = { createGeminiClient, GEMINI_API_BASE, DEFAULT_MODEL, DEFAULT_TIMEOUT_MS };
