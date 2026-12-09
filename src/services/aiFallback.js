'use strict';

/**
 * TASK-171: respaldo del motor de IA.
 *
 * Intenta el proveedor primario (Groq) y, SOLO si está configurado y su
 * petición falla con el error de petición del puerto (`GROQ_ERROR`: 429, 5xx,
 * timeout o red), intenta UNA vez el proveedor de respaldo (Gemini) con el
 * mismo prompt. No cubre respuestas inválidas del contenido (JSON o propuestas
 * rechazadas por el servicio): el respaldo cubre fallos de la petición, no de
 * la calidad del contenido, y no se reintenta en ese caso.
 *
 * Sin clave del proveedor primario se conserva el contrato existente
 * (`GROQ_NOT_CONFIGURED`, 503) y no se toca el respaldo.
 */

const ERROR_PRIMARIO = 'GROQ_ERROR';
const ERROR_PRIMARIO_SIN_CLAVE = 'GROQ_NOT_CONFIGURED';

const createFallbackClient = ({ primary, secondary } = {}) => {
  const primaryConfigured = () => Boolean(
    primary && typeof primary.isConfigured === 'function' && primary.isConfigured(),
  );
  const secondaryConfigured = () => Boolean(
    secondary && typeof secondary.isConfigured === 'function' && secondary.isConfigured(),
  );

  const isConfigured = () => primaryConfigured();

  const complete = async (entrada = {}) => {
    if (!isConfigured()) {
      const error = new Error('El motor de IA no está configurado.');
      error.code = ERROR_PRIMARIO_SIN_CLAVE;
      throw error;
    }

    try {
      return await primary.complete(entrada);
    } catch (error) {
      // Un fallo de configuración o un error ajeno al puerto no se reintenta.
      if (!error || error.code !== ERROR_PRIMARIO) throw error;
      if (!secondaryConfigured()) throw error;
      return secondary.complete(entrada);
    }
  };

  return { isConfigured, complete };
};

module.exports = { createFallbackClient, ERROR_PRIMARIO, ERROR_PRIMARIO_SIN_CLAVE };
