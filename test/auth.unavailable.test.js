require('./support/env');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { isSupabaseConfigured } = require('../src/config/supabase');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract } = require('./support/contract');

let server;

before(async () => {
  server = await startTestServer();
});

after(async () => {
  await server.close();
});

test('sin variables de Supabase el cliente no se crea (no hay llamada de red)', () => {
  assert.equal(isSupabaseConfigured(), false);
});

test('RF-101: register responde 503 controlado cuando Supabase no está configurado', async () => {
  const response = await requestJson(server.baseUrl, '/api/v1/auth/register', {
    body: {
      nombre: 'Viviana',
      email: 'viviana@example.com',
      password: 'secreto123',
      confirmPassword: 'secreto123',
      consent: true,
    },
  });
  const error = assertErrorContract(response, { status: 503, code: 'AUTH_UNAVAILABLE' });
  assert.ok(error.message.length > 0);
});

test('RF-103: login responde 503 controlado cuando Supabase no está configurado', async () => {
  const response = await requestJson(server.baseUrl, '/api/v1/auth/login', {
    body: { email: 'viviana@example.com', password: 'secreto123' },
  });
  assertErrorContract(response, { status: 503, code: 'AUTH_UNAVAILABLE' });
});

test('el error de servicio no revela detalles internos ni credenciales', async () => {
  const response = await requestJson(server.baseUrl, '/api/v1/auth/login', {
    body: { email: 'otra@example.com', password: 'secreto123' },
  });
  assert.equal(response.status, 503);
  assert.equal(response.raw.includes('supabase'), false, 'no debe exponer configuración interna');
  assert.equal(response.raw.includes('secreto123'), false, 'no debe repetir la contraseña recibida');
});

test('ruta desconocida bajo /api/v1 responde contrato de error 404', async () => {
  const response = await requestJson(server.baseUrl, '/api/v1/prendas', { method: 'GET' });
  assertErrorContract(response, { status: 404, code: 'ROUTE_NOT_FOUND' });
});
