'use strict';

/**
 * TASK-122 — errores del API administrativo (/api/v1/admin).
 *
 * Mensajes en español y sin detalles técnicos: nunca se exponen correos
 * completos, tokens, SQL, rutas internas ni rastros. Los códigos siguen el
 * contrato CT-ADM-01 §3. `details` solo transporta datos no personales
 * (por ejemplo la versión actual de una fila para el conflicto de versión).
 */
class AdminServiceError extends Error {
  constructor(code, status, message, details) {
    super(message);
    this.name = 'AdminServiceError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

const errores = Object.freeze({
  accesoDenegado: () =>
    new AdminServiceError('ADMIN_ACCESS_DENIED', 403,
      'No tienes autorización administrativa vigente.'),
  cuentaSuspendida: () =>
    new AdminServiceError('ACCOUNT_SUSPENDED', 403,
      'La cuenta está suspendida para usar StyleMate.'),
  noEncontrado: (mensaje = 'No encontramos el recurso solicitado.') =>
    new AdminServiceError('NOT_FOUND', 404, mensaje),
  conflictoVersion: (versionActual) =>
    new AdminServiceError('VERSION_CONFLICT', 409,
      'La información cambió desde que la consultaste. Recarga antes de intentar de nuevo.',
      versionActual === undefined ? undefined : { versionActual }),
  autosuspension: () =>
    new AdminServiceError('SELF_SUSPENSION', 409,
      'No puedes suspender tu propia cuenta administrativa.'),
  ultimoAdministrador: () =>
    new AdminServiceError('LAST_ADMIN', 409,
      'No puedes suspender al último administrador activo.'),
  conflictoIdempotencia: () =>
    new AdminServiceError('IDEMPOTENCY_CONFLICT', 409,
      'El identificador de acción ya se usó con datos distintos.'),
  claveDuplicada: () =>
    new AdminServiceError('CLAVE_DUPLICADA', 409,
      'Ya existe un valor con esa clave para el tipo indicado.'),
  catalogoBaseProtegido: () =>
    new AdminServiceError('CATALOG_BASE_PROTECTED', 409,
      'Los valores base del catálogo no pueden desactivarse ni cambiar de significado.'),
  validacion: (mensaje = 'Los datos enviados no son válidos.') =>
    new AdminServiceError('VALIDATION_ERROR', 400, mensaje),
  servicioNoDisponible: () =>
    new AdminServiceError('AUTH_UNAVAILABLE', 503,
      'El servicio no está disponible en este momento. Inténtalo más tarde.'),
});

module.exports = { AdminServiceError, errores };
