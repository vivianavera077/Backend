const assert = require('node:assert/strict');

/**
 * Contrato común de error acordado en TASK-003 Fase 3:
 * { error: { code, message, details? } } y nunca rastros internos.
 */
const assertErrorContract = (response, { status, code }) => {
  assert.equal(response.status, status, `estado HTTP inesperado: ${response.status} (${response.raw})`);
  assert.ok(response.body, 'la respuesta debe ser JSON');
  assert.deepEqual(Object.keys(response.body), ['error'], 'el cuerpo de error solo debe contener la clave "error"');

  const { error } = response.body;
  assert.equal(typeof error.code, 'string');
  assert.equal(error.code, code);
  assert.equal(typeof error.message, 'string');
  assert.ok(error.message.length > 0, 'el mensaje de error no debe estar vacío');
  assert.ok(!/stack|at \w+ \(/i.test(response.raw), 'la respuesta no debe filtrar rastros internos');
  return error;
};

const assertValidationDetails = (error) => {
  assert.ok(Array.isArray(error.details), 'el error 400 debe incluir details');
  assert.ok(error.details.length > 0, 'details no debe estar vacío');
  for (const detail of error.details) {
    assert.equal(typeof detail.path, 'string');
    assert.equal(typeof detail.message, 'string');
  }
  return error.details;
};

const findDetail = (details, path) => details.find((detail) => detail.path === path);

module.exports = { assertErrorContract, assertValidationDetails, findDetail };
