require('./support/env');

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { PNG } = require('pngjs');

const {
  PALETTE,
  MAX_IMAGE_BYTES,
  isValidImageBytes,
  hasImageIntegrity,
  isWithinSizeLimit,
  nearestColor,
  mapRgbToPalette,
  detectDominantColor,
} = require('../src/services/color.service');
const {
  nullColorResult,
  decodeBase64,
  extractBytes,
  detectDominantColor: colorHandler,
} = require('../src/controllers/color.controller');
const { bodyParsers } = require('../src/routes/color.routes');
const { startTestServer, requestJson } = require('./support/server');
const { assertErrorContract } = require('./support/contract');

const solidPng = (r, g, b) => {
  const png = new PNG({ width: 64, height: 64 });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
};

const requestBytes = async (baseUrl, bytes) => {
  const response = await fetch(`${baseUrl}/api/v1/garments/dominant-color`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: bytes,
  });
  const raw = await response.text();
  return { status: response.status, body: raw ? JSON.parse(raw) : null, raw };
};

// App desechable: misma ruta y parseadores, con auth simulada (sin Supabase).
const buildProbeApp = () => {
  const probe = express();
  probe.post(
    '/api/v1/garments/dominant-color',
    ...bodyParsers,
    (req, res, next) => { req.userId = '00000000-0000-0000-0000-000000000001'; next(); },
    colorHandler,
  );
  return probe;
};

let realServer;
let probeServer;

before(async () => {
  realServer = await startTestServer();
  probeServer = await startTestServer(buildProbeApp());
});

after(async () => {
  await realServer.close();
  await probeServer.close();
});

// --- Normalización RGB → paleta -------------------------------------------

test('la paleta tiene 11 IDs legibles únicos con hex válido', () => {
  assert.equal(PALETTE.length, 11);
  const ids = PALETTE.map((c) => c.id);
  assert.equal(new Set(ids).size, 11);
  assert.deepEqual(ids, [
    'negro', 'blanco', 'gris', 'azul', 'rojo', 'verde',
    'amarillo', 'rosa', 'morado', 'beige', 'cafe',
  ]);
  for (const color of PALETTE) {
    assert.match(color.hex, /^#[0-9A-F]{6}$/);
    assert.equal(typeof color.nombre, 'string');
    assert.ok(color.nombre.length > 0);
  }
});

test('mapRgbToPalette normaliza hex y RGB al color más cercano', () => {
  assert.equal(mapRgbToPalette('#C62828').id, 'rojo');
  assert.equal(mapRgbToPalette('#FF0000').id, 'rojo');
  assert.equal(mapRgbToPalette('#FFFFFF').id, 'blanco');
  assert.equal(mapRgbToPalette({ r: 33, g: 33, b: 33 }).id, 'negro');
  assert.equal(mapRgbToPalette('#1976D2').id, 'azul');
  assert.equal(mapRgbToPalette('no-es-hex'), null);
});

test('nearestColor devuelve confianza acotada entre 0 y 1', () => {
  const exact = nearestColor('#8B5CF6');
  assert.equal(exact.color.id, 'morado');
  assert.equal(exact.confianza, 1);
  const approximate = nearestColor('#C42C2C');
  assert.equal(approximate.color.id, 'rojo');
  assert.ok(approximate.confianza > 0 && approximate.confianza < 1);
});

// --- Magic bytes y tamaño --------------------------------------------------

test('magic bytes: JPG y PNG válidos; texto o truncado inválido', () => {
  assert.equal(isValidImageBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 1])), true);
  assert.equal(isValidImageBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.equal(isValidImageBytes(Buffer.from('esto no es una imagen')), false);
  assert.equal(isValidImageBytes(Buffer.from([0xff, 0xd8])), false);
  assert.equal(isValidImageBytes(null), false);
});

test('integridad estructural rechaza PNG/JPG truncados antes de Jimp', () => {
  assert.equal(hasImageIntegrity(solidPng(198, 40, 40)), true);
  assert.equal(hasImageIntegrity(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])), false);
  assert.equal(hasImageIntegrity(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9])), true);
  assert.equal(hasImageIntegrity(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xde, 0xad])), false);
});

test('límite de tamaño: 10 MB permitido, 10 MB + 1 rechazado', () => {
  assert.equal(isWithinSizeLimit({ length: MAX_IMAGE_BYTES }), true);
  assert.equal(isWithinSizeLimit({ length: MAX_IMAGE_BYTES + 1 }), false);
  assert.equal(isWithinSizeLimit(null), false);
});

test('base64 estricto rechaza caracteres inválidos y longitud no múltiplo de 4', () => {
  assert.equal(decodeBase64('not-valid!'), null);
  assert.equal(decodeBase64('abc'), null);
  assert.equal(decodeBase64(''), null);
  assert.deepEqual(extractBytes({ body: { image_base64: '%%%%' } }), null);
});

// --- Detección fallida → null ---------------------------------------------

test('detección fallida devuelve null (bytes corruptos, no imagen, tipo ajeno)', async () => {
  assert.equal(await detectDominantColor(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])), null);
  assert.equal(await detectDominantColor(Buffer.from('texto plano')), null);
  assert.equal(await detectDominantColor(null), null);
});

// --- Endpoint con JWT real -------------------------------------------------

test('JWT ausente responde 401 y no expone datos', async () => {
  const response = await requestJson(realServer.baseUrl, '/api/v1/garments/dominant-color', {
    method: 'POST',
    body: { image_base64: solidPng(198, 40, 40).toString('base64') },
  });
  assertErrorContract(response, { status: 401, code: 'TOKEN_MISSING' });
});

// --- Controlador end-to-end con auth simulada ------------------------------

test('octet-stream JPG/PNG válido detecta rojo con confianza', async () => {
  const response = await requestBytes(probeServer.baseUrl, solidPng(198, 40, 40));
  assert.equal(response.status, 200);
  assert.equal(response.body.data.color_id, 'rojo');
  assert.equal(response.body.data.color_nombre, 'Rojo');
  assert.ok(response.body.data.hex_origen.startsWith('#'));
  assert.ok(response.body.data.confianza > 0);
});

test('JSON con image_base64 válido detecta azul', async () => {
  const response = await requestJson(probeServer.baseUrl, '/api/v1/garments/dominant-color', {
    method: 'POST',
    body: { image_base64: solidPng(25, 118, 210).toString('base64') },
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.data.color_id, 'azul');
});

test('bytes corruptos con magic válido degradan a 200 con color_id null', async () => {
  const response = await requestBytes(
    probeServer.baseUrl,
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xde, 0xad, 0xbe, 0xef]),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data, nullColorResult());
});

test('base64 inválido y body sin tipo degradan a 200 con color_id null', async () => {
  const badBase64 = await requestJson(probeServer.baseUrl, '/api/v1/garments/dominant-color', {
    method: 'POST',
    body: { image_base64: '%%%%' },
  });
  assert.equal(badBase64.status, 200);
  assert.deepEqual(badBase64.body.data, nullColorResult());

  const noBody = await fetch(`${probeServer.baseUrl}/api/v1/garments/dominant-color`, { method: 'POST' });
  assert.equal(noBody.status, 200);
  assert.deepEqual(await noBody.json(), { data: nullColorResult() });
});

test('cuerpo mayor a 10 MB degrada a 200 con color_id null', async () => {
  const oversized = Buffer.alloc(MAX_IMAGE_BYTES + 2, 0);
  oversized[0] = 0xff;
  oversized[1] = 0xd8;
  oversized[2] = 0xff;
  oversized[oversized.length - 2] = 0xff;
  oversized[oversized.length - 1] = 0xd9;
  const response = await requestBytes(probeServer.baseUrl, oversized);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data, nullColorResult());
});
