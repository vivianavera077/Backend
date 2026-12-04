'use strict';

/**
 * TASK-090 — errores del inventario de maquillaje. Mensajes en español y sin
 * SQL, UUID internos, URL, JWT ni rastros técnicos (contrato TASK-088 §2).
 */

class MakeupServiceError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'MakeupServiceError';
    this.code = code;
    this.status = status;
  }
}

const errores = {
  identidad: () => new MakeupServiceError(
    'IDENTIDAD_INVALIDA', 401, 'No se pudo identificar a la usuaria.',
  ),
  validacion: (mensaje = 'Los datos enviados no son válidos.') =>
    new MakeupServiceError('VALIDATION_ERROR', 400, mensaje),
  noEncontrado: (mensaje = 'No encontramos el producto en tu maquillaje.') =>
    new MakeupServiceError('NO_ENCONTRADO', 404, mensaje),
  servicioNoDisponible: () => new MakeupServiceError(
    'SERVICIO_NO_DISPONIBLE', 503,
    'El inventario de maquillaje no está disponible en este momento.',
  ),
};

module.exports = { MakeupServiceError, errores };
