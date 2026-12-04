const {
  hasImageIntegrity,
  isWithinSizeLimit,
  detectDominantColor,
} = require('../services/color.service');

/**
 * TASK-009 / Fase 5 — Controlador de detección de color dominante.
 * Toda entrada inválida degrada a 200 con color_id:null; el único 4xx
 * posible (401) lo emite el middleware JWT antes de este controlador.
 */

const nullColorResult = () => Object.freeze({
  color_id: null,
  color_nombre: null,
  hex_origen: null,
  confianza: 0,
});

/** Decodifica base64 estricto; devuelve null si no es base64 válido. */
const decodeBase64 = (value) => {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return null;
  const buffer = Buffer.from(trimmed, 'base64');
  if (buffer.toString('base64') !== trimmed) return null;
  return buffer.length > 0 ? buffer : null;
};

/** Acepta `application/octet-stream` (Buffer) o `{ image_base64 }` (JSON). */
const extractBytes = (req) => {
  const body = req && req.body;
  if (Buffer.isBuffer(body)) return body;
  if (body && typeof body.image_base64 === 'string') return decodeBase64(body.image_base64);
  return null;
};

const detectDominantColorHandler = async (req, res, next) => {
  try {
    // req.userId viene del claim `sub` verificado; nunca se usa un ID del cliente.
    void req.userId;

    const bytes = extractBytes(req);
    if (!bytes || !hasImageIntegrity(bytes) || !isWithinSizeLimit(bytes)) {
      return res.status(200).json({ data: nullColorResult() });
    }

    const result = await detectDominantColor(bytes);
    if (!result) {
      return res.status(200).json({ data: nullColorResult() });
    }
    return res.status(200).json({ data: result });
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  nullColorResult,
  decodeBase64,
  extractBytes,
  detectDominantColor: detectDominantColorHandler,
};
