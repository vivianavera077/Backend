require('./support/env');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const errorHandler = require('../src/middlewares/errorHandler');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract } = require('./support/contract');

const buildBrokenApp = () => {
  const broken = express();
  broken.use(express.json({ limit: '16kb' }));
  broken.get('/rompe', () => {
    throw new Error('detalle interno que no debe salir');
  });
  broken.use(errorHandler);
  return broken;
};

let server;
let originalConsoleError;

before(async () => {
  originalConsoleError = console.error;
  console.error = () => {};
  server = await startTestServer(buildBrokenApp());
});

after(async () => {
  console.error = originalConsoleError;
  await server.close();
});

test('un fallo no controlado responde 500 con contrato y sin filtrar detalles', async () => {
  const response = await requestJson(server.baseUrl, '/rompe', { method: 'GET' });
  const error = assertErrorContract(response, { status: 500, code: 'INTERNAL_ERROR' });
  assert.equal(error.message, 'Error interno del servidor.');
  assert.equal(response.raw.includes('detalle interno'), false);
});

test('JSON malformado responde 400 controlado', async () => {
  const response = await fetch(`${server.baseUrl}/rompe`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{ email: ',
  });
  const raw = await response.text();
  assert.equal(response.status, 400);
  const body = JSON.parse(raw);
  assert.equal(typeof body.error.code, 'string');
  assert.equal(raw.includes('detalle interno'), false);
});

test('un cuerpo mayor al límite responde 413 controlado', async () => {
  const response = await requestJson(server.baseUrl, '/rompe', {
    method: 'POST',
    body: { relleno: 'x'.repeat(20 * 1024) },
  });
  assert.equal(response.status, 413);
  assert.equal(typeof response.body.error.code, 'string');
});
