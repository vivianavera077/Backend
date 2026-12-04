const errorHandler = (err, req, res, next) => {
  const statusCode = Number.isInteger(err && err.status) ? err.status : 500;
  const isClientError = statusCode >= 400 && statusCode < 500;
  const code = (err && err.code) || (isClientError ? 'REQUEST_INVALID' : 'INTERNAL_ERROR');
  const message = isClientError ? (err && err.message) || 'La solicitud no se pudo procesar.' : 'Error interno del servidor.';

  if (!isClientError) {
    console.error('[StyleMate API] error interno:', err);
  }

  return res.status(statusCode).json({ error: { code, message } });
};

module.exports = errorHandler;
