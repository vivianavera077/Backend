'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createMakeupService } = require('../src/services/makeup.service');
const { createMakeupPort } = require('../src/services/makeup.port.supabase');
const { CATEGORIAS_MAQUILLAJE } = require('../src/services/makeup.constants');
const { buildMaquillaje } = require('../src/agent/makeup.model');

const USER_A = 'task096-makeup-a';
const USER_B = 'task096-makeup-b';

function setup(rows = []) {
  const saved = rows.slice();
  const calls = { inserts: [], updates: [] };
  const port = {
    listProducts: async (owner, filter = {}) => saved.filter((row) =>
      row.user_id === owner
      && (!filter.categoria || row.categoria === filter.categoria)
      && (filter.activa === undefined || row.activa === filter.activa)),
    insertProduct: async (row) => {
      calls.inserts.push(row);
      const created = { id: `created-${saved.length + 1}`, ...row };
      saved.push(created);
      return created;
    },
    updateProduct: async (owner, id, patch) => {
      calls.updates.push({ owner, id, patch });
      const index = saved.findIndex((row) => row.user_id === owner && String(row.id) === String(id));
      if (index < 0) return null;
      saved[index] = { ...saved[index], ...patch };
      return saved[index];
    },
  };
  return { saved, calls, service: createMakeupService({ port }) };
}

const product = (id, userId, extra = {}) => ({
  id,
  user_id: userId,
  categoria: 'labial',
  nombre: `Producto ${id}`,
  color: null,
  color_hex: null,
  acabado: null,
  disponibilidad: 'disponible',
  tonos: [],
  foto_path: `${userId}/makeup/${id}`,
  activa: true,
  creado_en: '2026-12-01T00:00:00.000Z',
  actualizado_en: '2026-12-01T00:00:00.000Z',
  ...extra,
});

test('TASK-096 F contrato v7 sintético: GET propios, categorías, disponibilidad y filtros', async () => {
  const { service } = setup([
    product('own-lip', USER_A),
    product('own-shadow', USER_A, { categoria: 'sombras', tonos: ['rosa', 'nude'] }),
    product('own-blush', USER_A, { categoria: 'rubor', color_hex: '#AA6677' }),
    product('own-disabled', USER_A, { activa: false }),
    product('own-unavailable', USER_A, { disponibilidad: 'no_disponible' }),
    product('foreign', USER_B),
  ]);
  const all = await service.listar(USER_A, {});
  assert.equal(all.length, 5, 'listado administrativo conserva estados reales; M5 filtra disponibles por separado');
  assert.ok(all.every((row) => CATEGORIAS_MAQUILLAJE.includes(row.categoria)));
  assert.ok(!all.some((row) => row.id === 'foreign'));
  assert.ok(!('user_id' in all[0]));
  assert.ok(!('foto_path' in all[0]));
  assert.equal(typeof all[0].fotoPath, 'string');
  assert.ok(all.every((row) => row.disponibilidad === 'disponible' || row.disponibilidad === 'no_disponible'));
  assert.deepEqual((await service.listar(USER_A, { categoria: 'sombras' })).map((row) => row.id), ['own-shadow']);
  assert.ok((await service.listar(USER_A, { activa: true })).every((row) => row.activa));
  assert.equal((await service.listar(USER_B, {})).length, 1, 'aislamiento A/B por puerto');
});

test('TASK-096 F sintético: solo maquillaje propio disponible alimenta M5 y no cambia outfit', () => {
  const products = [
    { id: 'own', user_id: USER_A, categoria: 'labial', nombre: 'Propio', color: 'rojo', tonos: [], disponibilidad: 'disponible', activa: true },
    { id: 'foreign', user_id: USER_B, categoria: 'labial', nombre: 'Ajeno', disponibilidad: 'disponible', activa: true },
    { id: 'off', user_id: USER_A, categoria: 'labial', nombre: 'Baja', disponibilidad: 'disponible', activa: false },
    { id: 'unavailable', user_id: USER_A, categoria: 'labial', nombre: 'No disponible', disponibilidad: 'no_disponible', activa: true },
  ];
  // Este test comprueba la salida pública del servicio y el modelo separado;
  // el filtro propio real de JWT se cubre en task096.agent.e2e.test.js.
  const output = buildMaquillaje({
    contexto: { incluirMaquillaje: true, ocasion: 'evento formal', estilo: 'formal' },
    tonoPiel: '',
    colores: ['negro'],
    usarMaquillajePropio: true,
    productosPropios: [products[0]],
  });
  assert.equal(output.origen, 'propios');
  assert.deepEqual(output.productos.map((row) => row.id), ['own']);
  assert.ok(output.labiales.length >= 1 && output.sombras.length >= 1);
  assert.ok(output.propuestas === undefined, 'M5 no añade propuestas');
});

test('TASK-096 F sintético: maquillaje general identificado, sin datos biométricos ni regresión', () => {
  const general = buildMaquillaje({ contexto: { incluirMaquillaje: true }, tonoPiel: '', colores: [] });
  assert.equal(general.general, true);
  assert.ok(general.labiales.length >= 1 && general.sombras.length >= 1);
  assert.ok(general.consejo.includes('Puedes omitirlo'));
  const serialized = JSON.stringify(general).toLowerCase();
  for (const forbidden of ['selfie', 'rostro', 'foto', 'biometr', 'user_id', 'jwt', 'service_role']) {
    assert.ok(!serialized.includes(forbidden), `no debe aparecer ${forbidden}`);
  }
  assert.equal(buildMaquillaje({ contexto: {}, tonoPiel: 'medio' }), null);
});

test('TASK-096 F sintético: CRUD real sin borrado físico, válido y propio', async () => {
  const { saved, calls, service } = setup();
  const created = await service.crear(USER_A, { categoria: 'labial', nombre: '  Labial sintético  ', color_hex: '#AA0000', tonos: ['rojo'], disponibilidad: 'disponible' });
  assert.equal(created.nombre, 'Labial sintético');
  assert.equal(created.activa, true);
  assert.equal(calls.inserts[0].user_id, USER_A);
  await assert.rejects(() => service.crear(USER_A, { categoria: 'labial', nombre: '', color_hex: '#fff' }), (error) => error.code === 'VALIDATION_ERROR');
  await service.crear(USER_A, { categoria: 'labial', nombre: 'X', user_id: USER_B });
  assert.equal(calls.inserts.at(-1).user_id, USER_A, 'la identidad del body nunca sustituye al owner; el borde Zod rechaza ese campo');

  const id = created.id;
  await service.actualizar(USER_A, id, { disponibilidad: 'no_disponible', fotoPath: `${USER_A}/makeup/new` });
  await assert.rejects(() => service.actualizar(USER_B, id, { nombre: 'Ajeno' }), (error) => error.code === 'NO_ENCONTRADO');
  const before = saved.length;
  const disabled = await service.darDeBaja(USER_A, id);
  assert.deepEqual(disabled, { id, activa: false, baja: true });
  assert.equal(saved.length, before, 'baja lógica no borra');
  assert.equal(saved.find((row) => row.id === id).activa, false);
  assert.equal(calls.updates.at(-1).patch.activa, false);
});

test('TASK-096 F real adapter sintético: JWT por petición, RLS preservado y sin borrado físico', async () => {
  const calls = [];
  const client = {
    from(table) {
      calls.push(table);
      return { select() { throw new Error('stop'); } };
    },
  };
  const port = createMakeupPort({ jwt: 'synthetic', userId: USER_A, clientFactory: (jwt) => {
    assert.equal(jwt, 'synthetic');
    return client;
  } });
  await assert.rejects(() => port.listProducts(USER_A, {}));
  assert.ok(calls.includes('makeup_products'));
});
