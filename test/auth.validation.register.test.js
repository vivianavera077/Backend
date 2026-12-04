require('./support/env');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract, assertValidationDetails, findDetail } = require('./support/contract');

let server;

const validBody = (overrides = {}) => ({
  nombre: 'Viviana',
  email: 'viviana@example.com',
  password: 'secreto123',
  confirmPassword: 'secreto123',
  consent: true,
  ...overrides,
});

const postRegister = (body) => requestJson(server.baseUrl, '/api/v1/auth/register', { body });

before(async () => {
  server = await startTestServer();
});

after(async () => {
  await server.close();
});

test('RF-102: rechaza un correo con formato inválido', async () => {
  const response = await postRegister(validBody({ email: 'correo-invalido' }));
  const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
  const details = assertValidationDetails(error);
  assert.ok(findDetail(details, 'email'), 'debe señalar el campo email');
});

test('RF-102: rechaza un correo vacío', async () => {
  const response = await postRegister(validBody({ email: '   ' }));
  const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
  assert.ok(findDetail(assertValidationDetails(error), 'email'));
});

test('RF-102: rechaza un correo que no es texto', async () => {
  const response = await postRegister(validBody({ email: 12345 }));
  const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
  assert.ok(findDetail(assertValidationDetails(error), 'email'));
});

test('RF-102 / D-03: rechaza contraseña de menos de 8 caracteres', async () => {
  const response = await postRegister(validBody({ password: '1234567', confirmPassword: '1234567' }));
  const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
  const detail = findDetail(assertValidationDetails(error), 'password');
  assert.ok(detail, 'debe señalar el campo password');
  assert.equal(detail.message, 'La contraseña debe tener al menos 8 caracteres.');
});

test('RF-102: acepta la frontera de 8 caracteres y no responde 400', async () => {
  const response = await postRegister(validBody({ password: 'abcdefgh', confirmPassword: 'abcdefgh' }));
  assert.notEqual(response.status, 400, `no debe fallar la validación: ${response.raw}`);
  assert.equal(response.status, 503);
  assert.equal(response.body.error.code, 'AUTH_UNAVAILABLE');
});

test('RF-102: rechaza contraseña de más de 72 caracteres', async () => {
  const long = 'a'.repeat(73);
  const response = await postRegister(validBody({ password: long, confirmPassword: long }));
  const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
  assert.ok(findDetail(assertValidationDetails(error), 'password'));
});

test('RF-102: rechaza contraseñas que no coinciden', async () => {
  const response = await postRegister(validBody({ confirmPassword: 'otraClave123' }));
  const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
  const details = assertValidationDetails(error);
  assert.ok(findDetail(details, 'confirmPassword'));
  assert.equal(findDetail(details, 'confirmPassword').message, 'Las contraseñas no coinciden.');
});

test('RF-102: exige el consentimiento explícito', async () => {
  const response = await postRegister(validBody({ consent: false }));
  const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
  assert.ok(findDetail(assertValidationDetails(error), 'consent'));
});

test('RF-102: exige consentimiento cuando el campo falta', async () => {
  const body = validBody();
  delete body.consent;
  const response = await postRegister(body);
  const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
  assert.ok(findDetail(assertValidationDetails(error), 'consent'));
});

test('RF-102: un cuerpo vacío devuelve todos los campos obligatorios señalados', async () => {
  const response = await postRegister({});
  const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
  const details = assertValidationDetails(error);
  for (const field of ['email', 'password', 'confirmPassword', 'consent']) {
    assert.ok(findDetail(details, field), `debe señalar el campo ${field}`);
  }
});

test('RF-102: no acepta nombre de tipo no textual', async () => {
  const response = await postRegister(validBody({ nombre: 42 }));
  const error = assertErrorContract(response, { status: 400, code: 'VALIDATION_ERROR' });
  assert.ok(findDetail(assertValidationDetails(error), 'nombre'));
});
