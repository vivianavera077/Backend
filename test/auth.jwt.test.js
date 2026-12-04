require('./support/env');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { requireSupabaseJwt } = require('../src/middlewares/authJwt');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract } = require('./support/contract');

// App desechable: monta únicamente el middleware bajo prueba, sin añadir rutas de producto.
const buildProbeApp = () => {
  const probe = express();
  probe.get('/protegida', requireSupabaseJwt, (req, res) => {
    res.status(200).json({ data: { userId: req.userId } });
  });
  return probe;
};

let server;

before(async () => {
  server = await startTestServer(buildProbeApp());
});

after(async () => {
  await server.close();
});

test('rechaza con 401 una petición sin cabecera Authorization', async () => {
  const response = await requestJson(server.baseUrl, '/protegida', { method: 'GET' });
  assertErrorContract(response, { status: 401, code: 'TOKEN_MISSING' });
});

test('rechaza con 401 un esquema distinto de Bearer', async () => {
  const response = await requestJson(server.baseUrl, '/protegida', {
    method: 'GET',
    headers: { authorization: 'Basic dXNlcjpwYXNz' },
  });
  assertErrorContract(response, { status: 401, code: 'TOKEN_MISSING' });
});

test('rechaza con 401 un Bearer vacío', async () => {
  const response = await requestJson(server.baseUrl, '/protegida', {
    method: 'GET',
    headers: { authorization: 'Bearer    ' },
  });
  assertErrorContract(response, { status: 401, code: 'TOKEN_MISSING' });
});

test('con Authorization presente pero sin Supabase configurado falla cerrado con 503', async () => {
  const response = await requestJson(server.baseUrl, '/protegida', {
    method: 'GET',
    headers: { authorization: 'Bearer token.de.prueba.no.valido' },
  });
  // No hay red ni proyecto: no se puede verificar el token, así que no se autoriza.
  assertErrorContract(response, { status: 503, code: 'AUTH_UNAVAILABLE' });
});

test('nunca autoriza usando un identificador enviado por el cliente', async () => {
  const response = await requestJson(server.baseUrl, '/protegida?userId=00000000-0000-0000-0000-000000000000', {
    method: 'GET',
    headers: { 'x-user-id': '00000000-0000-0000-0000-000000000000' },
  });
  assert.notEqual(response.status, 200);
  assert.equal(response.body.data, undefined);
});
