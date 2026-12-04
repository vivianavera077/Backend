require('./support/env');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract, assertValidationDetails, findDetail } = require('./support/contract');

let server;

const postLogin = (body) => requestJson(server.baseUrl, '/api/v1/auth/login', { body });

before(async () => {
  server = await startTestServer();
});

after(async () => {
  await server.close();
});

test('RF-103: rechaza correo inválido antes de consultar credenciales', async () => {
  const response = await postLogin({ email: 'sin-arroba', password: 'secreto123' });
  const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
  assert.ok(findDetail(assertValidationDetails(error), 'email'));
});

test('RF-103 / D-03: rechaza contraseña de menos de 8 caracteres', async () => {
  const response = await postLogin({ email: 'viviana@example.com', password: '1234567' });
  const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
  const detail = findDetail(assertValidationDetails(error), 'password');
  assert.ok(detail);
  assert.equal(detail.message, 'La contraseña debe tener al menos 8 caracteres.');
});

test('RF-103: exige contraseña cuando el campo falta', async () => {
  const response = await postLogin({ email: 'viviana@example.com' });
  const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
  assert.ok(findDetail(assertValidationDetails(error), 'password'));
});

test('RF-103: la validación previa no consume el límite de intentos de login', async () => {
  // El rate limit se aplica después de validar: 12 solicitudes inválidas deben seguir dando 400.
  const responses = [];
  for (let index = 0; index < 12; index += 1) {
    responses.push(await postLogin({ email: 'sin-arroba', password: '1234567' }));
  }
  for (const response of responses) {
    assert.equal(response.status, 400, `solicitud ${JSON.stringify(response.body)} no debía limitarse`);
  }
});
