'use strict';

require('./support/env');

/**
 * TASK-172 contrato §5: el prompt del motor de outfits pide un conjunto
 * completo por roles (top, bottom, shoes y, cuando proceda, bag y accessory) y
 * el máximo de piezas sube a 5 sin relajar las validaciones existentes.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  buildUserPrompt,
  validarPropuestas,
  MIN_PIEZAS,
  MAX_PIEZAS,
} = require('../src/services/generateOutfit.service');

const FORMATO_JSON = '{"propuestas":[{"prendas":[{"garmentId":"<id del catálogo>","rol":"<rol real de la prenda>"}],"explicacion":"<frase breve>"}]}';

test('el prompt pide top, bottom, shoes, bag y accessory por roles reales, con máximo de 5 piezas', () => {
  assert.equal(MAX_PIEZAS, 5);
  assert.equal(MIN_PIEZAS, 2);

  const prompt = buildUserPrompt({
    prendas: [{ id: 'g1', categoria: 'superior', rol: 'superior', color: 'azul', disponibilidad: 'disponible' }],
    clima: 'lluvioso',
  });

  assert.ok(prompt.includes(`entre ${MIN_PIEZAS} y ${MAX_PIEZAS} prendas`));
  for (const termino of [
    'parte superior (top)',
    'parte inferior (bottom)',
    'zapatos (shoes)',
    'cartera (bag)',
    'accesorio (accessory',
    'roles reales del catálogo',
    'devuelve los IDs correspondientes en el JSON',
  ]) {
    assert.ok(prompt.includes(termino), `falta en el prompt: ${termino}`);
  }
  // El formato JSON y el catálogo real siguen presentes sin cambios.
  assert.ok(prompt.includes(FORMATO_JSON));
  assert.ok(prompt.includes('"g1"'));
  // El prompt no incorpora identidad ni fotos.
  assert.equal(prompt.includes('foto'), false);
});

const CANDIDATAS = Object.freeze([
  { id: 's1', rol: 'superior' },
  { id: 's2', rol: 'superior' },
  { id: 'b1', rol: 'inferior' },
  { id: 'b2', rol: 'inferior' },
  { id: 'z1', rol: 'calzado' },
  { id: 'z2', rol: 'calzado' },
  { id: 'c1', rol: 'cartera' },
  { id: 'a1', rol: 'accesorio' },
]);

const rolDe = new Map(CANDIDATAS.map((prenda) => [prenda.id, prenda.rol]));
const item = (id) => ({ garmentId: id, rol: rolDe.get(id) });

const COMBOS = Object.freeze([
  ['s1', 'b1', 'z1', 'c1', 'a1'],
  ['s2', 'b1', 'z1', 'c1', 'a1'],
  ['s1', 'b2', 'z2', 'c1', 'a1'],
  ['s2', 'b2', 'z2', 'c1', 'a1'],
  ['s1', 'b1', 'z2', 'c1'],
]);

const respuesta = () => ({
  propuestas: COMBOS.map((ids, indice) => ({
    prendas: ids.map(item),
    explicacion: `Propuesta ${indice + 1}.`,
  })),
});

test('la validación estricta acepta una propuesta de 5 piezas y sigue rechazando 6', () => {
  const propuestas = validarPropuestas({ data: respuesta(), candidatas: CANDIDATAS });
  assert.equal(propuestas.length, 5);
  assert.equal(propuestas[0].prendas.length, 5);
  assert.deepEqual(propuestas[0].prendas.map((prenda) => prenda.rol), [
    'superior', 'inferior', 'calzado', 'cartera', 'accesorio',
  ]);

  const seis = respuesta();
  seis.propuestas[0].prendas = ['s1', 'b1', 'z1', 'c1', 'a1', 's2'].map(item);
  assert.throws(
    () => validarPropuestas({ data: seis, candidatas: CANDIDATAS }),
    (error) => error && error.code === 'INVALID_AI_RESPONSE',
  );
});
