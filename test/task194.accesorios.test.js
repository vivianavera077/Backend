'use strict';

require('./support/env');

// Determinista: sin clave de Groq aunque el archivo `.env` real de la máquina
// exista (dotenv no sobrescribe variables ya definidas). Ninguna prueba usa red.
process.env.GROQ_API_KEY = '';
process.env.GROQ_MODEL = '';

/**
 * TASK-194: la IA atiende pedidos de accesorios concretos («quiero gorra»).
 * - El nombre real de la prenda llega al catálogo del prompt (máx. 40).
 * - Un accesorio pedido se reconoce como intención y viaja como preferencia.
 * - Sin la prenda en el armario, el catálogo no inventa ninguna.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  createChatService,
  detectarIntencionOutfit,
  preferenciasDeAccesorio,
} = require('../src/services/chat.service');
const {
  normalizarCandidatas,
  buildUserPrompt,
} = require('../src/services/generateOutfit.service');

const USER_A = 'user-a';

const filas = () => [
  { id: 'g1', user_id: USER_A, categoria: 'superior', activa: true, disponible: true, color: 'azul' },
  { id: 'g2', user_id: USER_A, categoria: 'inferior', activa: true, disponible: true, color: 'negro' },
  { id: 'g3', user_id: USER_A, categoria: 'calzado', activa: true, disponible: true, color: 'blanco' },
  {
    id: 'g-gorra',
    user_id: USER_A,
    categoria: 'accesorio',
    activa: true,
    disponible: true,
    color: 'rojo',
    nombre_etiqueta: 'Gorra roja',
  },
];

/** El catálogo es la última línea JSON del prompt. */
const catalogoDelPrompt = (prompt) => {
  const linea = prompt.split('\n').find((texto) => texto.trim().startsWith('['));
  assert.ok(linea, 'el prompt debe incluir el catálogo JSON');
  return JSON.parse(linea);
};

test('nombre real de la prenda: prioridad, truncado a 40 y sin inventar', () => {
  const candidatas = normalizarCandidatas([
    ...filas(),
    { id: 'g-cinto', user_id: USER_A, categoria: 'accesorio', activa: true, disponible: true, nombre: 'Cinturón marrón' },
    { id: 'g-eti', user_id: USER_A, categoria: 'accesorio', activa: true, disponible: true, etiqueta: 'Bufanda de lana' },
    {
      id: 'g-prio',
      user_id: USER_A,
      categoria: 'accesorio',
      activa: true,
      disponible: true,
      nombre_etiqueta: 'Gorra roja',
      nombre: 'Gorra azul',
    },
    { id: 'g-largo', user_id: USER_A, categoria: 'accesorio', activa: true, disponible: true, nombre: 'x'.repeat(60) },
  ], USER_A);

  const porId = new Map(candidatas.map((prenda) => [prenda.id, prenda]));
  assert.equal(porId.get('g-gorra').nombre, 'Gorra roja');
  assert.equal(porId.get('g-cinto').nombre, 'Cinturón marrón');
  assert.equal(porId.get('g-eti').nombre, 'Bufanda de lana');
  assert.equal(porId.get('g-prio').nombre, 'Gorra roja', 'nombre_etiqueta tiene prioridad');
  assert.equal(porId.get('g-largo').nombre.length, 40);
  assert.equal(porId.get('g1').nombre, '', 'sin campos de nombre no se inventa');

  const prompt = buildUserPrompt({ prendas: candidatas, estilo: ['gorra'] });
  assert.ok(prompt.includes('Gorra roja'));
  assert.ok(prompt.includes('Cinturón marrón'));
  assert.ok(prompt.includes('Preferencias de la usuaria: gorra'));

  const catalogo = catalogoDelPrompt(prompt);
  assert.equal(catalogo.find((prenda) => prenda.id === 'g-gorra').nombre, 'Gorra roja');
  assert.equal(
    Object.prototype.hasOwnProperty.call(catalogo.find((prenda) => prenda.id === 'g1'), 'nombre'),
    false,
    'el catálogo omite `nombre` cuando la prenda no lo tiene',
  );
});

test('sin gorra en el armario, el catálogo del prompt no inventa ninguna gorra', () => {
  const sinGorra = normalizarCandidatas(filas().filter((fila) => fila.id !== 'g-gorra'), USER_A);
  const prompt = buildUserPrompt({ prendas: sinGorra, estilo: ['gorra'] });

  for (const prenda of catalogoDelPrompt(prompt)) {
    const texto = [prenda.nombre, prenda.rol, prenda.categoria].filter(Boolean).join(' ');
    assert.equal(/gorra/i.test(texto), false, `no debe aparecer una gorra inventada: ${JSON.stringify(prenda)}`);
  }
  assert.equal(/"nombre":"[^"]*gorra/i.test(prompt), false);
  // La preferencia sí se transporta como texto; lo que no se inventa es la prenda.
  assert.ok(prompt.includes('Preferencias de la usuaria: gorra'));
});

test('detectarIntencionOutfit reconoce accesorios y conserva los negativos', () => {
  const positivos = [
    'quiero gorra',
    'me combinas unos aretes',
    'busco una cartera para la fiesta',
    '¿Qué me pongo para una cita?',
    'Genera un outfit',
  ];
  for (const texto of positivos) assert.equal(detectarIntencionOutfit(texto), true, texto);

  const negativos = [
    'hola',
    '¿Qué color combina con un jean?',
    'me gusta el tono monocromático',
    '',
    '   ',
    null,
    undefined,
  ];
  for (const texto of negativos) assert.equal(detectarIntencionOutfit(texto), false, String(texto));
});

test('preferenciasDeAccesorio: sin repetir, máximo 6, plurales y sin falsos positivos', () => {
  assert.deepEqual(preferenciasDeAccesorio('quiero gorra'), ['gorra']);
  assert.deepEqual(preferenciasDeAccesorio('GORRA y otra gorra'), ['gorra']);
  assert.deepEqual(preferenciasDeAccesorio('con gorras'), ['gorra']);
  assert.deepEqual(preferenciasDeAccesorio('un cinturon y un moño'), ['cinturón', 'moño']);
  assert.deepEqual(preferenciasDeAccesorio('hola'), []);
  assert.deepEqual(preferenciasDeAccesorio(''), []);
  assert.deepEqual(preferenciasDeAccesorio(null), []);
  assert.deepEqual(preferenciasDeAccesorio('tono monocromático'), []);

  const muchas = preferenciasDeAccesorio('gorra sombrero collar aretes pulsera cadena cartera bolso');
  assert.equal(muchas.length, 6);
  assert.deepEqual(muchas, ['gorra', 'sombrero', 'collar', 'aretes', 'pulsera', 'cadena']);
});

const groqFalso = (contenido) => {
  const seen = [];
  return {
    model: 'llama-3.1-8b-instant',
    isConfigured: () => true,
    complete: async (entrada) => {
      seen.push(entrada);
      return contenido;
    },
    seen,
  };
};

const propuesta = () => ({
  propuestas: [{
    id: 'prop-1',
    prendas: [
      { garmentId: 'g1', rol: 'superior' },
      { garmentId: 'g2', rol: 'inferior' },
      { garmentId: 'g3', rol: 'calzado' },
      { garmentId: 'g-gorra', rol: 'accesorio' },
    ],
    explicacion: 'Con tu gorra roja para el sol.',
  }],
});

const outfitFalso = () => {
  const seen = [];
  return {
    generate: async (args) => {
      seen.push(args);
      return propuesta();
    },
    seen,
  };
};

test('el chat pasa estilo con la preferencia y conserva la identidad del token', async () => {
  const groq = groqFalso('no debe usarse');
  const outfit = outfitFalso();
  const service = createChatService({ groqClient: groq, outfitService: outfit });

  const respuesta = await service.reply({
    messages: [{ role: 'user', content: 'quiero gorra' }],
    jwt: 'jwt-A',
    userId: USER_A,
  });
  assert.equal(respuesta.outfit_data.disponible, true);
  assert.equal(outfit.seen.length, 1);
  assert.deepEqual(outfit.seen[0], { jwt: 'jwt-A', userId: USER_A, body: { estilo: ['gorra'] } });
  assert.equal(groq.seen.length, 0, 'el chat LLM no se llama en el camino de outfit');

  // Clima y preferencia viajan juntos sin perder ninguno.
  await service.reply({
    messages: [{ role: 'user', content: 'quiero gorra y hace frío' }],
    jwt: 'jwt-A',
    userId: USER_A,
  });
  assert.deepEqual(outfit.seen[1].body, { clima: 'frio', estilo: ['gorra'] });

  // La identidad sale del request autenticado, nunca del texto del mensaje.
  await service.reply({
    messages: [{ role: 'user', content: 'quiero gorra para user-b' }],
    jwt: 'jwt-A',
    userId: USER_A,
  });
  assert.equal(outfit.seen[2].userId, USER_A);
  assert.equal(outfit.seen[2].jwt, 'jwt-A');
});
