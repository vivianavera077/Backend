'use strict';

require('./support/env');

const { test } = require('node:test');
const assert = require('node:assert/strict');

const makeup = require('../src/agent/makeup.model');
const { acotar, LIMITES_TEXTO } = makeup;
const { recommendSchema } = require('../src/validators/agent.validator');

const HEX = /^#[0-9A-Fa-f]{6}$/;
/** Sin marcas, compras, consejo médico, foto, cámara ni biometría en la salida. */
const PROHIBIDO = /marca|tienda|precio|compr|producto|m[eé]dic|selfie|c[aá]mara|foto|biometr|reconocimiento facial|service_role|jwt|token/i;

const ctx = (extra = {}) => ({ incluirMaquillaje: true, ...extra });
const generar = (contexto, tonoPiel = '', colores = [], patron = '') =>
  makeup.buildMaquillaje({ contexto, tonoPiel, colores, patron });

const assertForma = (m) => {
  assert.deepEqual(Object.keys(m).sort(), [
    'consejo', 'general', 'labiales', 'look', 'reglas_version', 'sombras',
  ]);
  assert.deepEqual(Object.keys(m.look).sort(), ['explicacion', 'id', 'nombre']);
  assert.ok(['natural', 'elegante', 'noche'].includes(m.look.id));
  assert.ok(m.look.nombre.trim().length > 0);
  assert.ok(m.look.explicacion.trim().length > 0);
  assert.ok(m.labiales.length >= 1 && m.labiales.length <= 4);
  assert.ok(m.sombras.length >= 1 && m.sombras.length <= 5);
  for (const labial of m.labiales) {
    assert.deepEqual(Object.keys(labial).sort(), ['color', 'explicacion', 'nombre']);
    assert.ok(labial.nombre.trim().length > 0);
    assert.ok(HEX.test(labial.color), `color hexadecimal inválido: ${labial.color}`);
  }
  for (const sombra of m.sombras) {
    assert.deepEqual(Object.keys(sombra).sort(), ['color', 'nombre']);
    assert.ok(sombra.nombre.trim().length > 0);
    assert.ok(HEX.test(sombra.color), `color hexadecimal inválido: ${sombra.color}`);
  }
  assert.ok(m.consejo.includes('Puedes omitirlo sin afectar tu outfit.'));
  assert.equal(typeof m.general, 'boolean');
  assert.equal(m.reglas_version, 1);
  assert.equal(PROHIBIDO.test(JSON.stringify(m)), false, 'sin marcas, compras, medicina ni biometría');
};

// ---------------------------------------------------------------------------
// Bloque 1 — tres looks del catálogo 6.1
// ---------------------------------------------------------------------------

test('TASK-050 / 3 looks: natural, elegante y de noche con forma contractual', () => {
  const natural = generar(ctx({ ocasion: 'universidad', estilo: 'deportivo', color: 'blanco' }), 'claro');
  const elegante = generar(ctx({ ocasion: 'trabajo', estilo: 'formal', color: 'beige' }), 'moreno');
  const noche = generar(ctx({ ocasion: 'fiesta', estilo: 'formal', color: 'vino' }), 'oscuro');

  assert.equal(natural.look.id, 'natural');
  assert.equal(elegante.look.id, 'elegante');
  assert.equal(noche.look.id, 'noche');
  assert.deepEqual(
    [natural.look.nombre, elegante.look.nombre, noche.look.nombre],
    ['Natural', 'Elegante', 'De noche'],
  );
  [natural, elegante, noche].forEach(assertForma);
  assert.equal(new Set([natural, elegante, noche].map((m) => m.look.id)).size, 3);
});

// ---------------------------------------------------------------------------
// Bloque 2 — ocasiones del catálogo y no repetir sugerencia entre contextos
// ---------------------------------------------------------------------------

test('TASK-050 / ocasiones: las seis ocasiones oficiales deciden sin azar', () => {
  const casos = [
    ['universidad', 'deportivo', 'blanco', 'natural'],
    ['salida casual', 'casual', 'crema', 'natural'],
    ['trabajo', 'formal', 'gris', 'elegante'],
    ['evento formal', 'formal', 'negro', 'noche'],
    ['fiesta', 'casual', 'rojo', 'noche'],
    ['cita', 'formal', 'vino', 'noche'],
  ];
  for (const [ocasion, estilo, color, esperado] of casos) {
    const m = generar(ctx({ ocasion, estilo, color }), 'moreno');
    assert.equal(m.look.id, esperado, `${ocasion}/${estilo}/${color}`);
    assertForma(m);
    assert.equal(generar(ctx({ ocasion, estilo, color }), 'moreno').look.id, esperado, 'determinista');
  }
});

test('TASK-050 / contextos distintos nunca producen la misma sugerencia', () => {
  const universidad = generar(ctx({
    ocasion: 'universidad', estilo: 'deportivo', color: 'verde',
  }), 'claro');
  const salida = generar(ctx({
    ocasion: 'salida casual', estilo: 'deportivo', color: 'verde',
  }), 'claro');
  assert.equal(universidad.look.id, salida.look.id, 'mismo look, contexto distinto');
  assert.notEqual(JSON.stringify(universidad), JSON.stringify(salida));
  assert.match(universidad.look.explicacion, /universidad/);
  assert.match(salida.look.explicacion, /salida casual/);

  const trabajo = generar(ctx({ ocasion: 'trabajo', estilo: 'formal', color: 'vino' }), 'moreno');
  const fiesta = generar(ctx({ ocasion: 'fiesta', estilo: 'formal', color: 'vino' }), 'moreno');
  assert.notEqual(JSON.stringify(trabajo), JSON.stringify(fiesta));
});

// ---------------------------------------------------------------------------
// Bloque 3 — colores reales, personalizados, estampados y sin color
// ---------------------------------------------------------------------------

test('TASK-050 / colores reales y personalizados se nombran en la explicación', () => {
  const real = generar(ctx({ ocasion: 'universidad', estilo: 'deportivo' }), 'claro', ['azul']);
  assert.match(real.look.explicacion, /el color azul de la propuesta/);
  assertForma(real);

  const personalizado = generar(ctx({ ocasion: 'universidad', estilo: 'casual' }), 'claro', ['coral']);
  assert.match(personalizado.look.explicacion, /el color coral de la propuesta/);
  assert.ok(personalizado.labiales.some((labial) => /Coral/.test(labial.nombre)));

  const dosColores = generar(ctx({ ocasion: 'trabajo', estilo: 'formal' }), 'moreno', ['azul', 'gris']);
  assert.match(dosColores.look.explicacion, /los colores azul y gris de la propuesta/);
});

test('TASK-050 / estampado real se menciona; sin color ⇒ general', () => {
  const estampado = generar(
    ctx({ ocasion: 'universidad', estilo: 'deportivo', color: 'azul' }), 'claro', [], 'floral',
  );
  assert.match(estampado.look.explicacion, /estampado floral/);

  const sinColor = generar(ctx({ ocasion: 'universidad', estilo: 'deportivo' }), 'claro', []);
  assert.equal(sinColor.general, true);
  assert.match(sinColor.look.explicacion, /sin un color dominante registrado/);
  assert.match(sinColor.look.explicacion, /recomendación general/);
  assertForma(sinColor);

  const mixto = generar(
    ctx({ ocasion: 'universidad', estilo: 'deportivo' }), 'claro', ['azul', 'coral'],
  );
  assert.equal(mixto.general, true, 'multicolor sin dominante es general');
  assert.match(mixto.look.explicacion, /multicolor sin un dominante/);
});

// ---------------------------------------------------------------------------
// Bloque 4 — sin tono / prefiero-no-indicarlo
// ---------------------------------------------------------------------------

test('TASK-050 / sin tono declarado equivale a prefiero-no-indicarlo y es general', () => {
  const contexto = ctx({ ocasion: 'universidad', estilo: 'deportivo', color: 'blanco' });
  const ausente = generar(contexto, '', ['blanco']);
  const prefiero = generar(contexto, 'prefiero-no-indicarlo', ['blanco']);
  assert.deepEqual(prefiero, ausente, 'prefiero-no-indicarlo = ausencia');
  assert.equal(ausente.general, true);
  assert.match(ausente.look.explicacion, /no hay un tono de piel declarado/);
  assert.match(ausente.look.explicacion, /recomendación general/);
  assertForma(ausente);
});

// ---------------------------------------------------------------------------
// Bloque 5 — tono editado y borrado: ajusta familias del catálogo
// ---------------------------------------------------------------------------

test('TASK-050 / tono editado cambia familias dentro del catálogo; borrado vuelve a general', () => {
  const contexto = ctx({ ocasion: 'universidad', estilo: 'deportivo', color: 'blanco' });
  const claro = generar(contexto, 'claro', ['blanco']);
  const moreno = generar(contexto, 'moreno', ['blanco']);
  const oscuro = generar(contexto, 'oscuro', ['blanco']);
  const borrado = generar(contexto, '', ['blanco']);

  [claro, moreno, oscuro, borrado].forEach(assertForma);
  assert.equal(claro.look.id, 'natural');
  assert.equal(claro.general, false);
  assert.equal(moreno.general, false);
  assert.equal(oscuro.general, false);
  assert.equal(borrado.general, true);

  assert.notEqual(JSON.stringify(claro.labiales), JSON.stringify(moreno.labiales));
  assert.notEqual(JSON.stringify(claro.sombras), JSON.stringify(oscuro.sombras));
  assert.ok(claro.labiales.some((l) => /Rosa/.test(l.nombre)), 'matiz frío del catálogo');
  assert.ok(moreno.labiales.some((l) => /Coral/.test(l.nombre)), 'matiz cálido del catálogo');

  assert.notEqual(JSON.stringify(claro), JSON.stringify(borrado), 'borrar el tono cambia la salida');
  assert.match(borrado.look.explicacion, /recomendación general/);
  const desconocido = generar(contexto, 'tono-inventado', ['blanco']);
  assert.deepEqual(desconocido, borrado, 'tono desconocido degrada a general');
});

// ---------------------------------------------------------------------------
// Bloque 8 — ausencia de cámara, biometría e identidad en la salida
// ---------------------------------------------------------------------------

test('TASK-050 / sin cámara, biometría ni identidad: la salida solo tiene el contrato', () => {
  const m = generar(ctx({
    ocasion: 'cita', estilo: 'formal', color: 'vino',
    userId: 'otra-cuenta', selfie: true, foto: 'base64', camara: true,
    tonoPiel: 'moreno',
  }), 'claro', ['vino'], 'rayas');
  assertForma(m);
  for (const dato of ['otra-cuenta', 'base64', 'selfie', 'camara', 'moreno']) {
    assert.equal(JSON.stringify(m).includes(dato), false, `la salida no debe contener ${dato}`);
  }
});

// ---------------------------------------------------------------------------
// Compuerta y validación en frontera
// ---------------------------------------------------------------------------

test('TASK-050 / compuerta: ausente o false devuelve null; el validador conserva el booleano', () => {
  assert.equal(makeup.buildMaquillaje(), null);
  assert.equal(makeup.buildMaquillaje({ contexto: {} }), null);
  assert.equal(generar({ ocasion: 'universidad' }, 'claro'), null);
  assert.equal(generar(ctx({ incluirMaquillaje: false }), 'claro'), null);

  const anterior = recommendSchema.parse({ contexto: { ocasion: 'diario' } });
  assert.equal(anterior.contexto.incluirMaquillaje, false);
  const activo = recommendSchema.parse({ contexto: { incluirMaquillaje: true } });
  assert.equal(activo.contexto.incluirMaquillaje, true);
  assert.equal(recommendSchema.safeParse({ contexto: { incluirMaquillaje: 'true' } }).success, false);
});

test('TASK-050 / el cliente NUNCA puede enviar tonoPiel ni tono_piel', () => {
  for (const clave of ['tonoPiel', 'tono_piel']) {
    const resultado = recommendSchema.safeParse({
      contexto: { incluirMaquillaje: true, [clave]: 'claro' },
    });
    assert.equal(resultado.success, false, `${clave} debe rechazarse`);
    assert.ok(resultado.error.issues.some((issue) => issue.path.join('.').includes(clave)));
  }
  // ownerForbidden y las reglas v1/v2 siguen intactas.
  assert.equal(recommendSchema.safeParse({
    userId: 'otra',
    contexto: { incluirMaquillaje: true },
  }).success, false);
  assert.equal(recommendSchema.safeParse({
    contexto: { incluirMaquillaje: true, modo: 'cambiar' },
  }).success, false);
});

// ---------------------------------------------------------------------------
// TASK-052 — QA cruzado con el parser Flutter (limite 280, degrade a null)
// ---------------------------------------------------------------------------

test('TASK-052 / topes de texto con datos extremos: explicacion y consejo ≤ 280, labial ≤ 160', () => {
  const extremo = generar(ctx({
    ocasion: 'evento'.repeat(10),
    estilo: 'formal'.repeat(10),
  }), '', [
    'azul marino intenso'.repeat(3).slice(0, 40),
    'coral personalizado'.repeat(3).slice(0, 40),
    'verde menta'.repeat(4).slice(0, 40),
  ], 'rayas estampadas'.repeat(3).slice(0, 40));

  // La entrada extrema alcanza el tope exacto: el parser Flutter no la descarta.
  assert.equal(extremo.look.explicacion.length, 280);
  assert.ok(extremo.look.explicacion.length <= LIMITES_TEXTO.explicacion);
  assert.equal(extremo.consejo.length <= LIMITES_TEXTO.consejo, true);
  assert.match(extremo.look.explicacion, /^Look /);
  for (const labial of extremo.labiales) {
    assert.ok(labial.explicacion.length <= LIMITES_TEXTO.explicacionLabial);
  }
  // Sin espacios sobrantes: Flutter recorta antes de medir.
  assert.equal(extremo.look.explicacion, extremo.look.explicacion.trim());
  assert.equal(extremo.consejo, extremo.consejo.trim());
  assertForma(extremo); // el recorte no altera la forma ni las reglas
});

test('TASK-052 / casos normales conservan el contenido íntegro', () => {
  const normal = generar(ctx({
    ocasion: 'universidad', estilo: 'deportivo', color: 'blanco',
  }), 'claro', ['blanco']);

  assert.ok(normal.look.explicacion.length < LIMITES_TEXTO.explicacion);
  assert.match(normal.look.explicacion, /sin destacar\.$/, 'conserva el final completo');
  assert.equal(normal.look.explicacion.includes('recomendación general'), false);
  assert.equal(normal.consejo, makeup.CATALOGO.natural.consejo, 'consejo sin recortar');

  // El acotador no toca textos dentro del límite, incluso con espacios.
  assert.equal(acotar('  corto  ', 280), '  corto  ');
  assert.equal(acotar('x'.repeat(300), LIMITES_TEXTO.explicacionLabial).length, 160);
});
