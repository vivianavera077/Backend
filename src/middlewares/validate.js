const validate = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Los datos enviados no son válidos.',
        details: result.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    });
  }
  req.body = result.data;
  return next();
};

/**
 * Igual que `validate`, pero para la cadena de consulta. Se Guarda el resultado
 * en `req.parsedQuery` para no mutar `req.query` (Express 4 lo permite, pero
 * las versiones nuevas lo exponen como solo lectura).
 */
const validateQuery = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.query);
  if (!result.success) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Los datos enviados no son válidos.',
        details: result.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    });
  }
  req.parsedQuery = result.data;
  return next();
};

module.exports = { validate, validateQuery };
