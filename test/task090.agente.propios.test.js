'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createTools } = require('../src/agent/tools');
const { createOrchestrator } = require('../src/agent/orchestrator');
const makeup = require('../src/agent/makeup.model');
const { recommendSchema } = require('../src/validators/agent.validator');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');

const USER_A = 'user-a';
const USER_B = 'user-b';
const JWT_A = 'jwt-A';
const JWT_B = 'jwt-B';
const CLAVES_M5 = ['consejo', 'general', 'labiales', 'look', 'reglas_version', 'sombras'];
const CLAVES_PRODUCTO = ['id', 'nombre', 'categoria', 'color', 'color_hex', 'tonos', 'fotoPath'];

const producto = (id, user, extra = {}) => ({
  id,
  user_id: user,
  categoria: 'labial',
  nombre: `Producto ${id}`,
  color: 'nude',
  color_hex: '#D9A38B',
  tonos: ['nude'],
  disponibilidad: 'disponible',
  activa: true,
  foto_path: `${user}/${id}.jpg`,
  ...extra,
});

const estado = () => {
  const state = makeState();
  state.tokens[JWT_A] = USER_A;
  state.tokens[JWT_B] = USER_B;
  state.tables.profiles = [{ user_id: USER_A, tono_piel: 'claro' }];
  state.tables.garments = [
    garment('u1', USER_A, {
      nombre_etiqueta: 'Camisa', categoria: 'superior', ocasion: 'universidad',
      clima: 'templado', estilo: 'deportivo', color: 'blanco', activa: true, disponible: true,
    }),
    garment('u2', USER_A, {
      nombre_etiqueta: 'Pantalón', categoria: 'inferior', ocasion: 'universidad',
      clima: 'templado', estilo: 'deportivo', color: 'blanco', activa: true, disponible: true,
    }),
    garment('u3', USER_A, {
      nombre_etiqueta: 'Calzado', categoria: 'calzado', ocasion: 'universidad',
      clima: 'templado', estilo: 'deportivo', color: 'blanco', activa: true, disponible: true,
    }),
  ];
  state.tables.makeup_products = [
    producto('m-a1', USER_A),                                             // compatible (neutro)
    producto('m-a2', USER_A, { color: 'vino', nombre: 'Labial vino' }),   // intenso, incompatible
    producto('m-a3', USER_A, { activa: false }),                          // baja lógica
    producto('m-a4', USER_A, { disponibilidad: 'no_disponible' }),
    producto('m-b1', USER_B),                                             // otra cuenta
  ];
  const factory = createFakeClientFactory(state);
  return { state, factory };
};

const recomendar = (factory, contexto, { userId = USER_A, jwt = JWT_A } = {}) =>
  createOrchestrator({ tools: createTools({ jwt, userId, clientFactory: factory }) })
    .recommend({ jwt, userId, contexto });

/** Envuelve el factory para saber qué tablas consulta el agente. */
const conRegistroTablas = (factory) => {
  const tablas = [];
  const envuelto = (jwt) => {
    const cliente = factory(jwt);
    return { from(tabla) { tablas.push(tabla); return cliente.from(tabla); } };
  };
  return { factory: envuelto, tablas };
};

// ---------------------------------------------------------------------------
// Bloque 1 — compuerta apagada: RF-501…507 intactos y sin consultar la tabla
// ---------------------------------------------------------------------------

test('TASK-090 / compuerta apagada: salida M5 intacta y sin leer makeup_products', async () => {
  const { factory } = estado();
  const { factory: registrado, tablas } = conRegistroTablas(factory);
  const base = { incluirMaquillaje: true, ocasion: 'universidad', estilo: 'deportivo', color: 'blanco' };

  const sinCompuerta = await recomendar(registrado, base);
  assert.deepEqual(Object.keys(sinCompuerta.maquillaje).sort(), CLAVES_M5);
  assert.equal(sinCompuerta.maquillaje.origen, undefined);
  assert.equal(sinCompuerta.maquillaje.productos, undefined);
  assert.equal(tablas.includes('makeup_products'), false);

  const explicitoFalse = await recomendar(registrado, { ...base, usarMaquillajePropio: false });
  assert.deepEqual(explicitoFalse.maquillaje, sinCompuerta.maquillaje);
  assert.equal(tablas.includes('makeup_products'), false);

  const sinMaquillaje = await recomendar(registrado, { ...base, incluirMaquillaje: false, usarMaquillajePropio: true });
  assert.equal(Object.prototype.hasOwnProperty.call(sinMaquillaje, 'maquillaje'), false);
  assert.equal(tablas.includes('makeup_products'), false, 'la compuerta nueva no actúa sola');
});

test('TASK-090 / validador: usarMaquillajePropio es booleano opcional con default false', () => {
  assert.equal(recommendSchema.parse({ contexto: { ocasion: 'universidad' } }).contexto.usarMaquillajePropio, false);
  assert.equal(recommendSchema.parse({
    contexto: { incluirMaquillaje: true, usarMaquillajePropio: true },
  }).contexto.usarMaquillajePropio, true);
  assert.equal(recommendSchema.safeParse({ contexto: { usarMaquillajePropio: 'true' } }).success, false);
});

// ---------------------------------------------------------------------------
// Bloque 2 — con compuerta: productos propios compatibles, aditivos y reales
// ---------------------------------------------------------------------------

test('TASK-090 / con compuerta: origen propios, solo IDs reales y sin ruta cruda', async () => {
  const { factory, state } = estado();
  const { factory: registrado, tablas } = conRegistroTablas(factory);
  const resultado = await recomendar(registrado, {
    incluirMaquillaje: true,
    usarMaquillajePropio: true,
    ocasion: 'universidad',
    estilo: 'deportivo',
    color: 'blanco',
  });

  assert.equal(tablas.includes('makeup_products'), true, 'solo con ambas compuertas se consulta');
  assert.equal(resultado.maquillaje.origen, 'propios');
  assert.deepEqual(Object.keys(resultado.maquillaje).sort(), [...CLAVES_M5, 'origen', 'productos'].sort());
  assert.equal(resultado.maquillaje.productos.length, 1);
  const propio = resultado.maquillaje.productos[0];
  assert.deepEqual(Object.keys(propio).sort(), CLAVES_PRODUCTO.slice().sort());
  assert.equal(propio.id, 'm-a1');
  assert.equal(propio.nombre, 'Producto m-a1');
  assert.equal(propio.categoria, 'labial');
  assert.equal(propio.color_hex, '#D9A38B');
  assert.equal(propio.fotoPath, 'user-a/m-a1.jpg');
  assert.equal(Object.prototype.hasOwnProperty.call(propio, 'foto_path'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(propio, 'user_id'), false);
  assert.equal(/https?:\/\/|makeup-photos/.test(JSON.stringify(resultado.maquillaje)), false);
  // Aditivo: la guía cromática RF-501…507 sigue presente.
  assert.ok(resultado.maquillaje.labiales.length >= 1);
  assert.ok(resultado.maquillaje.sombras.length >= 1);
  assert.ok(resultado.maquillaje.consejo.includes('Puedes omitirlo'));
  assert.equal(state.tables.makeup_products.length, 5, 'el agente solo lee, nunca escribe');
});

test('TASK-090 / sin compatibles o sin productos: origen general, guía cromática y cero invención', async () => {
  const incompatible = estado();
  incompatible.state.tables.makeup_products = [
    incompatible.state.tables.makeup_products.find((fila) => fila.id === 'm-a2'), // vino vs look natural
  ];
  const respuesta = await recomendar(incompatible.factory, {
    incluirMaquillaje: true, usarMaquillajePropio: true,
    ocasion: 'universidad', estilo: 'deportivo', color: 'blanco',
  });
  assert.equal(respuesta.maquillaje.origen, 'general');
  assert.deepEqual(respuesta.maquillaje.productos, []);
  assert.ok(respuesta.maquillaje.labiales.length >= 1);
  assert.ok(respuesta.maquillaje.sombras.length >= 1);
  assert.equal(JSON.stringify(respuesta.maquillaje).includes('Labial vino'), false, 'no inventa ni cuela incompatible');

  const vacio = estado();
  vacio.state.tables.makeup_products = [];
  const sinProductos = await recomendar(vacio.factory, {
    incluirMaquillaje: true, usarMaquillajePropio: true,
    ocasion: 'universidad', estilo: 'deportivo', color: 'blanco',
  });
  assert.equal(sinProductos.maquillaje.origen, 'general');
  assert.deepEqual(sinProductos.maquillaje.productos, []);
  assert.equal(sinProductos.maquillaje.general, false, 'la guía cromática sigue siendo la de siempre');
});

// ---------------------------------------------------------------------------
// Bloque 3 — A/B, JWT ajeno y lectura estricta de la herramienta
// ---------------------------------------------------------------------------

test('TASK-090 / A/B: la herramienta lee solo productos propios, activos y disponibles', async () => {
  const { factory } = estado();
  const toolsA = createTools({ jwt: JWT_A, userId: USER_A, clientFactory: factory });
  const toolsB = createTools({ jwt: JWT_B, userId: USER_B, clientFactory: factory });
  const propiosA = await toolsA.listMakeupProducts();
  const propiosB = await toolsB.listMakeupProducts();

  // La herramienta solo filtra propiedad/activa/disponibilidad; la
  // compatibilidad cromática se aplica después, en el modelo de maquillaje.
  assert.deepEqual(propiosA.map((p) => p.id), ['m-a1', 'm-a2'], 'activos y disponibles de A');
  assert.deepEqual(propiosB.map((p) => p.id), ['m-b1'], 'B nunca ve los de A');

  // Misma identidad declarada, JWT de la otra cuenta: RLS oculta la fila.
  const conJwtAjeno = createTools({ jwt: JWT_B, userId: USER_A, clientFactory: factory });
  assert.deepEqual(await conJwtAjeno.listMakeupProducts(), []);

  const resultadoB = await recomendar(factory, {
    incluirMaquillaje: true, usarMaquillajePropio: true,
    ocasion: 'universidad', estilo: 'deportivo', color: 'blanco',
  }, { userId: USER_B, jwt: JWT_B });
  assert.equal(resultadoB.maquillaje.origen, 'propios');
  assert.deepEqual(resultadoB.maquillaje.productos.map((p) => p.id), ['m-b1']);
});

test('TASK-090 / listMakeupProducts sanea categoría, hexadecimal y tonos', async () => {
  const estadoRaro = estado();
  estadoRaro.state.tables.makeup_products = [producto('m-raro', USER_A, {
    categoria: 'inventada', color_hex: 'rojo', tonos: Array.from({ length: 30 }, (_, i) => `tono-${i}`),
  })];
  const factory = createFakeClientFactory(estadoRaro.state);
  const tools = createTools({ jwt: JWT_A, userId: USER_A, clientFactory: factory });
  assert.deepEqual(await tools.listMakeupProducts(), [], 'categoría cerrada: descartada');

  estadoRaro.state.tables.makeup_products[0].categoria = 'otro';
  const saneados = await tools.listMakeupProducts();
  assert.equal(saneados.length, 1);
  assert.equal(saneados[0].color_hex, null);
  assert.equal(saneados[0].tonos.length, 24);
});

test('TASK-090 / fallo de lectura degrada a general sin bloquear el outfit', async () => {
  const { factory } = estado();
  const queFalla = (jwt) => ({
    from(tabla) {
      if (tabla === 'makeup_products') throw new Error('consulta rechazada');
      return factory(jwt).from(tabla);
    },
  });
  const resultado = await recomendar(queFalla, {
    incluirMaquillaje: true, usarMaquillajePropio: true,
    ocasion: 'universidad', estilo: 'deportivo', color: 'blanco',
  });
  assert.equal(resultado.maquillaje.origen, 'general');
  assert.deepEqual(resultado.maquillaje.productos, []);
  assert.ok(resultado.propuestas.length > 0, 'RF-507: el maquillaje nunca bloquea el outfit');
});

// ---------------------------------------------------------------------------
// Bloque 4 — regresión de reglas duras, ancla, swap, ranking y feedback
// ---------------------------------------------------------------------------

test('TASK-090 / regresión: propuestas, trazabilidad y decisionId idénticos con la compuerta', async () => {
  const contexto = {
    ocasion: 'universidad', clima: 'templado', color: 'blanco',
    ancla: 'u1', modo: 'cambiar', prendaId: 'u2', prendasActuales: ['u1', 'u2'],
  };
  const { factory } = estado();
  const sin = await recomendar(factory, { ...contexto, incluirMaquillaje: true });
  const con = await recomendar(factory, {
    ...contexto, incluirMaquillaje: true, usarMaquillajePropio: true,
  });

  assert.deepEqual(con.propuestas, sin.propuestas);
  assert.equal(con.explicacion, sin.explicacion);
  assert.deepEqual(con.trazabilidad, sin.trazabilidad);
  assert.equal(con.trazabilidad.decisionId, sin.trazabilidad.decisionId);
  for (const propuesta of con.propuestas) {
    assert.ok(propuesta.propuestaIds.includes('u1'), 'ancla inmutable');
    assert.equal(propuesta.propuestaIds.includes('u2'), false, 'solo se sustituye el ID elegido');
  }
  const idsReales = new Set(estado().state.tables.garments.map((g) => String(g.id)));
  for (const id of [...new Set(con.propuestas.flatMap((p) => p.propuestaIds))]) {
    assert.ok(idsReales.has(id), 'inventario real');
  }
});

test('TASK-090 / regresión M5: el modelo sin compuerta conserva su forma exacta', () => {
  const salida = makeup.buildMaquillaje({
    contexto: { incluirMaquillaje: true, ocasion: 'universidad', estilo: 'deportivo', color: 'blanco' },
    tonoPiel: 'claro',
    colores: ['blanco'],
    productosPropios: [producto('m-a1', USER_A)], // se ignora sin la compuerta
  });
  assert.deepEqual(Object.keys(salida).sort(), CLAVES_M5);
  assert.equal(salida.origen, undefined);
  assert.equal(salida.productos, undefined);
});
