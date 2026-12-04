'use strict';

/**
 * TASK-056 — errores del historial. Mensajes en español y sin detalles
 * técnicos: nunca se exponen UUID, SQL, JWT, URLs ni rastros internos.
 */
class HistoryServiceError extends Error {
  constructor(code, status, message) {
    super(message);
    this.name = 'HistoryServiceError';
    this.code = code;
    this.status = status;
  }
}

const errores = Object.freeze({
  noEncontrado: (mensaje = 'No encontramos el registro en tu historial.') =>
    new HistoryServiceError('NO_ENCONTRADO', 404, mensaje),
  fechaFutura: (mensaje = 'No puedes registrar una fecha en el futuro.') =>
    new HistoryServiceError('FECHA_FUTURA', 400, mensaje),
  duplicado: (mensaje = 'Ya existe un registro para esa fecha.') =>
    new HistoryServiceError('DUPLICADO', 409, mensaje),
  identidad: () =>
    new HistoryServiceError('IDENTIDAD_NO_VALIDA', 401, 'No se pudo identificar a la usuaria.'),
  servicioNoDisponible: () =>
    new HistoryServiceError('SERVICIO_NO_DISPONIBLE', 503,
      'El historial no está disponible en este momento. Inténtalo de nuevo.'),
});

module.exports = { HistoryServiceError, errores };
