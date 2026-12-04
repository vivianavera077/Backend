'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createTools } = require('../src/agent/tools');
const { createOrchestrator } = require('../src/agent/orchestrator');
const { validarConjuntoEstructural } = require('../src/agent/outfit.validator');
const { makeState, garment, createFakeClientFactory } = require('./support/agentFake');

const USER_A = 'task096-user-a';
const USER_B = 'task096-user-b';
const JWT_A = 'task096-synthetic-jwt-a';
const CONTEXT = Object.freeze({ ocasion: 'diario', clima: 'templado', estilo: 'casual' });

const baseGarments = () => [
  garment('top', USER_A, { categoria: 'superior', ...CONTEXT }),
  garment('bottom', USER_A, { categoria: 'inferior', ...CONTEXT }),
  garment('shoe', USER_A, { categoria: 'calzado', subcategoria: 'tenis', ...CONTEXT }),
];

function makeTools(rows, userId = USER_A, jwt = JWT_A) {
  const state = makeState();
  state.tokens[jwt] = userId;
  state.tables.garments.push(...rows);
  const factory = createFakeClientFactory(state);
  return {
    state,
    factory,
    tools: createTools({ jwt, userId, clientFactory: factory }),
  };
}

function recommend(tools, contexto = {}) {
  return createOrchestrator({ tools }).recommend({
    jwt: JWT_A,
    userId: USER_A,
    contexto: { ...CONTEXT, ...contexto },
  });
}

test('TASK-096 IA sintética: inventario propio, filtros duros, conjuntos completos y sin duplicados', async () => {
  const { state, tools } = makeTools([
    ...baseGarments(),
    garment('foreign', USER_B, { categoria: 'calzado', ...CONTEXT }),
    garment('inactive', USER_A, { categoria: 'calzado', activa: false, ...CONTEXT }),
    garment('laundry', USER_A, { categoria: 'calzado', disponibilidad: 'lavanderia', ...CONTEXT }),
    garment('borrowed', USER_A, { categoria: 'calzado', disponibilidad: 'prestada', ...CONTEXT }),
    garment('seasonal', USER_A, { categoria: 'calzado', disponibilidad: 'guardada_temporada', ...CONTEXT }),
    garment('wrong-climate', USER_A, { categoria: 'calzado', ...CONTEXT, clima: 'frio' }),
  ]);

  const result = await recommend(tools, { maxPropuestas: 5 });
  assert.equal(result.usable, true);
  assert.ok(result.propuestas.length > 0 && result.propuestas.length <= 5);
  assert.equal(result.trazabilidad.sinApiExterna, true);
  assert.match(result.trazabilidad.tipo, /no es un modelo generativo entrenado/i);
  assert.equal(result.modeloVersion, 'v1');

  const realOwnIds = new Set(state.tables.garments.filter((row) => row.user_id === USER_A).map((row) => row.id));
  for (const proposal of result.propuestas) {
    assert.equal(proposal.usable, true);
    assert.equal(new Set(proposal.propuestaIds).size, proposal.propuestaIds.length);
    assert.ok(proposal.propuestaIds.every((id) => realOwnIds.has(id)));
    assert.ok(!proposal.propuestaIds.some((id) => ['foreign', 'inactive', 'laundry', 'borrowed', 'seasonal', 'wrong-climate'].includes(id)));
    const evaluation = tools.assessProposal(proposal.propuestaIds, state.tables.garments, CONTEXT);
    assert.equal(evaluation.usable, true, JSON.stringify(evaluation));
    assert.equal(validarConjuntoEstructural(
      proposal.propuestaIds.map((id) => state.tables.garments.find((row) => row.id === id)),
      (item) => item.id,
      (item) => item,
    ).valida, true);
    assert.ok(Array.isArray(proposal.razones));
  }
});

test('TASK-096 IA sintética: incompleto no es usable y no se rellena con prendas inventadas', async () => {
  const incomplete = makeTools(baseGarments().slice(0, 2));
  const noShoe = await recommend(incomplete.tools);
  assert.equal(noShoe.usable, false);
  assert.equal(noShoe.estado, 'sin-combinacion-valida');
  assert.deepEqual(noShoe.propuestas, []);
  assert.ok(noShoe.faltantes.includes('combinacion-valida'));

  await assert.rejects(
    () => incomplete.tools.revalidateProposal({ propuestaIds: ['top', 'bottom'], contexto: CONTEXT }),
    (error) => error.code === 'AGENT_PROPOSAL_INVALID' && error.status === 409,
  );

  const unknownShoeType = await recommend(makeTools(baseGarments()).tools, { tipoCalzado: 'tacones' });
  assert.equal(unknownShoeType.usable, false);
  assert.deepEqual(unknownShoeType.propuestas, []);
});

test('TASK-096 IA sintética: ancla inmutable y swap localizado conservan IDs y contexto', async () => {
  const anchored = makeTools(baseGarments()).tools;
  const anchorResult = await recommend(anchored, { ancla: 'top', maxPropuestas: 5 });
  assert.ok(anchorResult.propuestas.length > 0);
  for (const proposal of anchorResult.propuestas) {
    assert.ok(proposal.propuestaIds.includes('top'));
    assert.equal(proposal.propuestaIds.filter((id) => id === 'top').length, 1);
  }

  const unavailableAnchor = makeTools([
    ...baseGarments(),
    garment('seasonal-anchor', USER_A, { categoria: 'superior', disponibilidad: 'guardada_temporada', ...CONTEXT }),
  ]).tools;
  const blocked = await recommend(unavailableAnchor, { ancla: 'seasonal-anchor' });
  assert.equal(blocked.usable, false);
  assert.deepEqual(blocked.propuestas, []);

  const swap = makeTools([
    ...baseGarments(),
    garment('shoe-alt', USER_A, { categoria: 'calzado', subcategoria: 'tenis', ...CONTEXT }),
    garment('watch', USER_A, { categoria: 'accesorio', subcategoria: 'reloj', ...CONTEXT }),
  ]).tools;
  const original = ['top', 'bottom', 'shoe', 'watch'];
  const contexto = {
    ...CONTEXT,
    modo: 'cambiar',
    prendaId: 'shoe',
    prendasActuales: original,
    ancla: 'top',
    incluirAccesorios: true,
    maxAccesorios: 1,
  };
  const swapped = await recommend(swap, contexto);
  assert.equal(swapped.usable, true);
  assert.ok(swapped.propuestas.length > 0);
  for (const proposal of swapped.propuestas) {
    assert.equal(proposal.propuestaIds.length, original.length);
    assert.deepEqual(proposal.propuestaIds.filter((id) => id !== 'shoe-alt').sort(), original.filter((id) => id !== 'shoe').sort());
    assert.ok(!proposal.propuestaIds.includes('shoe'));
    assert.ok(proposal.propuestaIds.includes('top'));
    assert.ok(proposal.propuestaIds.includes('watch'));
  }

  const revalidated = await swap.revalidateProposal({
    propuestaIds: ['top', 'bottom', 'shoe-alt', 'watch'],
    contexto,
  });
  assert.equal(revalidated.revalidada, true);
  assert.equal(revalidated.cambio.prendaSustituidaId, 'shoe');
  assert.equal(revalidated.cambio.prendaNuevaId, 'shoe-alt');
  assert.equal(revalidated.cambio.anclaConservada, true);
  assert.deepEqual(revalidated.efectos, { outfitGuardado: false, planCreado: false, usoRegistrado: false });
});

test('TASK-096 M4/M5 sintética: accesorios reales opcionales, maquillaje propio y sin regresión', async () => {
  const { state, tools } = makeTools([
    ...baseGarments(),
    garment('watch', USER_A, { categoria: 'accesorio', subcategoria: 'reloj', ...CONTEXT }),
    garment('chain', USER_A, { categoria: 'accesorio', subcategoria: 'cadena', ...CONTEXT }),
    garment('bag', USER_A, { categoria: 'cartera', subcategoria: 'crossbody', ...CONTEXT }),
    garment('foreign-accessory', USER_B, { categoria: 'accesorio', subcategoria: 'aretes', ...CONTEXT }),
    garment('disabled-accessory', USER_A, { categoria: 'accesorio', activa: false, ...CONTEXT }),
  ]);
  state.tables.profiles = [{ user_id: USER_A, tono_piel: 'medio' }];
  state.tables.makeup_products = [
    { id: 'own-lip', user_id: USER_A, categoria: 'labial', nombre: 'Labial sintético', color_hex: '#AA0000', tonos: [], foto_path: `${USER_A}/makeup/own-lip`, disponibilidad: 'disponible', activa: true },
    { id: 'foreign-lip', user_id: USER_B, categoria: 'labial', nombre: 'Ajeno', disponibilidad: 'disponible', activa: true },
    { id: 'disabled-lip', user_id: USER_A, categoria: 'labial', nombre: 'Baja', disponibilidad: 'disponible', activa: false },
    { id: 'unavailable-lip', user_id: USER_A, categoria: 'labial', nombre: 'No disponible', disponibilidad: 'no_disponible', activa: true },
  ];

  const baseline = await recommend(tools, { incluirAccesorios: true, incluirCartera: true, maxAccesorios: 3, ancla: 'top' });
  const withMakeup = await recommend(tools, {
    incluirAccesorios: true,
    incluirCartera: true,
    maxAccesorios: 3,
    ancla: 'top',
    incluirMaquillaje: true,
    usarMaquillajePropio: true,
  });
  assert.deepEqual(
    withMakeup.propuestas.map((proposal) => proposal.propuestaIds),
    baseline.propuestas.map((proposal) => proposal.propuestaIds),
    'M5 no reordena ni altera M4/outfit',
  );
  assert.ok(withMakeup.propuestas.every((proposal) => proposal.propuestaIds.includes('top')));
  assert.equal(new Set(withMakeup.propuestas.flatMap((proposal) => proposal.propuestaIds)).has('foreign-accessory'), false);

  const makeup = withMakeup.maquillaje;
  assert.ok(makeup);
  assert.equal(makeup.origen, 'propios');
  assert.ok(makeup.productos.some((product) => product.id === 'own-lip'));
  assert.ok(!makeup.productos.some((product) => ['foreign-lip', 'disabled-lip', 'unavailable-lip'].includes(product.id)));
  assert.ok(!JSON.stringify(makeup).includes('foto_path'));
});
