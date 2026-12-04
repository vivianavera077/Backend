'use strict';

/**
 * TASK-020 / Fase 3 — Modelo adaptativo ligero (v1).
 *
 * NO es un modelo generativo ni entrenado: son pesos personales acotados que
 * SOLO ordenan candidatos que ya pasaron las reglas duras (RF-322). Nunca
 * rehabilitan una prenda no disponible ni inventan datos.
 */

const MODEL_VERSION = 'v1';
const WEIGHT_MIN = -1;
const WEIGHT_MAX = 1;
const FEEDBACK_STEP = 0.25;
const MAX_WEIGHT_KEYS = 40;
const FIELD_KEYS = ['estilo', 'color', 'ocasion', 'clima'];
const MAX_RAZONES = 3;
const ROLE_FIELDS = ['rol', 'categoria', 'categoria_principal', 'tipo'];

/** Columnas reales de `garments` por campo de contexto (sin inventar valores). */
const CONTEXT_COLUMNS = {
  ocasion: ['ocasion', 'ocasiones'],
  clima: ['clima', 'climas'],
  estilo: ['estilo', 'estilos'],
  // TASK-034: el color dominante es metadato real de la prenda; no se crean
  // columnas nuevas ni se tratan las compuertas de complemento como match.
  color: ['color', 'color_id', 'colores', 'color_dominante'],
};

/**
 * TASK-042: únicos alias históricos ya documentados (contrato TASK-039-FASE1
 * §1.1 y TASK-028). No se crean valores oficiales nuevos y `universidad` NO
 * se asimila a `diario`. Se aplican al criterio Y al metadato real de la
 * prenda para que un registro histórico siga siendo comparable.
 */
const OCASION_ALIASES = Object.freeze({
  diario: 'salida-casual',
  deporte: 'salida-casual',
  lluvioso: 'lluvia',
});

/** Plural real de los campos que pueden llegar como arreglo en el contexto v2. */
const PLURAL_FIELD = Object.freeze({ ocasion: 'ocasiones', estilo: 'estilos' });

const aliasOcasion = (token) => (OCASION_ALIASES[token] || token);

/** Texto breve y natural: solo metadatos reales, sin IDs ni términos técnicos. */
const razonTexto = (field, valor, aprendida) => {
  const aprendidas = {
    color: `Te gusta el color ${valor}`,
    estilo: `Te gusta el estilo ${valor}`,
    ocasion: `Te gusta para ${valor}`,
    clima: `Te va bien el clima ${valor}`,
  };
  const delContexto = {
    color: `Del color ${valor} que pediste`,
    estilo: `Del estilo ${valor} que pediste`,
    ocasion: `Para ${valor}`,
    clima: `Para clima ${valor}`,
  };
  return (aprendida ? aprendidas : delContexto)[field] || '';
};
const BLOCKED_STATES = new Set([
  'lavanderia', 'prestado', 'prestada', 'guardado', 'guardada',
  'guardado-por-temporada', 'guardada-por-temporada', 'guardado-temporada', 'guardada-temporada',
  'dado-de-baja', 'dada-de-baja', 'danado', 'danada', 'inactivo', 'inactiva',
  'no-disponible', 'vendido', 'vendida', 'archivado', 'archivada',
]);

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const normalizeToken = (value) => {
  if (typeof value !== 'string') return '';
  return value
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[_\s]+/g, '-');
};

const clampWeight = (value) => {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.min(WEIGHT_MAX, Math.max(WEIGHT_MIN, Math.round(number * 1000) / 1000));
};

const initialWeights = () => ({});

const resetModel = () => Object.freeze({
  modelo_version: MODEL_VERSION,
  pesos: initialWeights(),
});

/** Devuelve valores normalizados de los campos indicados; admite arrays y textos separados por coma. */
const valuesFor = (prenda, fields) => {
  if (!isPlainObject(prenda)) return [];
  const values = [];
  for (const field of fields) {
    const raw = prenda[field];
    const candidates = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [raw];
    for (const candidate of candidates) {
      const token = normalizeToken(candidate);
      if (token) values.push(token);
    }
  }
  return [...new Set(values)];
};

/**
 * TASK-042: tokens del contexto para un campo. El arreglo v2, si trae datos,
 * prevalece sobre el campo singular histórico; si está vacío o ausente se usa
 * el singular, de modo que el cliente v1 no cambia de comportamiento.
 */
const criterioTokens = (criterios, field) => {
  const fuente = isPlainObject(criterios) ? criterios : {};
  const pluralKey = PLURAL_FIELD[field];
  const plural = pluralKey && Array.isArray(fuente[pluralKey]) ? fuente[pluralKey] : [];
  const delPlural = plural.map(normalizeToken).filter(Boolean);
  if (delPlural.length > 0) return [...new Set(delPlural)];
  const singular = normalizeToken(fuente[field]);
  return singular ? [singular] : [];
};

/**
 * TASK-042: como `matchesField`, pero admite varios valores esperados y una
 * función de alias acordada. La ausencia de dato en la prenda sigue siendo
 * neutra (null): nunca se inventa un valor para forzar una coincidencia.
 */
const matchesAny = (prenda, expectedTokens, fields, aliasFn = (value) => value) => {
  const esperados = (Array.isArray(expectedTokens) ? expectedTokens : [expectedTokens])
    .map((valor) => aliasFn(normalizeToken(valor)))
    .filter(Boolean);
  if (esperados.length === 0) return null;
  const valores = valuesFor(prenda, fields).map((valor) => aliasFn(valor));
  if (valores.length === 0) return null;
  // TASK-046: igualdad exacta de token normalizado, el mismo patrón que
  // `coincidePatron` en tools.js. La comparación parcial (`includes`) hacía que
  // `evento` aceptara `evento formal` y que `azul` aceptara `azul marino`.
  return valores.some((valor) => esperados.includes(valor));
};

/**
 * Compara un criterio con las columnas reales de la prenda.
 * Devuelve null cuando la prenda no tiene ese dato (neutro: no se inventa un valor).
 */
const matchesField = (prenda, expected, fields) => {
  const wanted = normalizeToken(expected);
  if (!wanted) return null;
  const values = valuesFor(prenda, fields);
  if (values.length === 0) return null;
  return values.some((value) => value === wanted || value.includes(wanted) || wanted.includes(value));
};

const isAvailable = (prenda) => {
  if (!isPlainObject(prenda)) return false;
  if (prenda.disponible === false || prenda.disponibilidad === false) return false;
  const estados = [
    ...valuesFor(prenda, ['estado', 'disponibilidad', 'estados']),
  ];
  return !estados.some((estado) =>
    BLOCKED_STATES.has(estado)
      || estado.includes('lavand') || estado.includes('prestad') || estado.includes('guardad')
      || estado.includes('archivad') || estado.includes('no-disponible') || estado.includes('no_disponible'));
};

const roleOf = (prenda) => valuesFor(prenda, ROLE_FIELDS)[0] || '';

/** Solo acepta claves `campo:valor` y pesos numéricos acotados; nada de JSON arbitrario. */
const sanitizeWeights = (pesos) => {
  const result = {};
  if (!isPlainObject(pesos)) return result;
  for (const [key, value] of Object.entries(pesos)) {
    const [field, ...rest] = key.split(':');
    if (!FIELD_KEYS.includes(field) || rest.length === 0) continue;
    const weight = clampWeight(value);
    if (weight !== 0) result[`${field}:${normalizeToken(rest.join(':'))}`] = weight;
  }
  return Object.fromEntries(
    Object.entries(result)
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
      .slice(0, MAX_WEIGHT_KEYS),
  );
};

/** Feedback explícito (±1): ajuste acotado, reversible y sin tocar reglas duras. */
const applyFeedback = (pesos, valoracion, contexto = {}) => {
  const base = sanitizeWeights(pesos);
  const delta = valoracion === 1 ? FEEDBACK_STEP : valoracion === -1 ? -FEEDBACK_STEP : 0;
  if (delta === 0) return base;
  const next = { ...base };
  for (const field of FIELD_KEYS) {
    const token = normalizeToken(contexto && contexto[field]);
    if (!token) continue;
    const key = `${field}:${token}`;
    next[key] = clampWeight((base[key] || 0) + delta);
    if (next[key] === 0) delete next[key];
  }
  return sanitizeWeights(next);
};

/**
 * RF-324: razones verificables SOLO a partir de metadatos reales de la prenda,
 * del contexto elegido y de preferencias aprendidas con peso. Sin duplicadas,
 * máximo 3, texto breve y natural. No se inventan clima ni prendas.
 */
const buildRazones = (prenda, pesos, criterios = {}) => {
  const razones = [];
  const push = (texto) => {
    if (typeof texto === 'string' && texto && !razones.includes(texto)) razones.push(texto);
  };

  // Preferencia aprendida: requiere peso real y coincidencia con la prenda.
  for (const [key, weight] of Object.entries(sanitizeWeights(pesos))) {
    if (razones.length >= MAX_RAZONES) break;
    const [field, ...rest] = key.split(':');
    if (!CONTEXT_COLUMNS[field] || weight === 0) continue;
    const valor = normalizeToken(rest.join(':'));
    if (!valor || matchesField(prenda, valor, CONTEXT_COLUMNS[field]) !== true) continue;
    push(razonTexto(field, valor, true));
  }

  // Contexto solicitado: la prenda debe coincidir con el valor real pedido.
  // TASK-042: se acepta el arreglo v2 y se aplica el único alias documentado
  // para ocasiones; el texto de la razón conserva el token pedido por la usuaria.
  for (const [field, columns] of Object.entries(CONTEXT_COLUMNS)) {
    if (razones.length >= MAX_RAZONES) break;
    const tokens = criterioTokens(criterios, field);
    if (tokens.length === 0) continue;
    const alias = field === 'ocasion' || field === 'clima' ? aliasOcasion : undefined;
    if (matchesAny(prenda, tokens, columns, alias) !== true) continue;
    const valor = tokens.find((token) => matchesAny(prenda, [token], columns, alias) === true) || tokens[0];
    push(razonTexto(field, valor, false));
  }

  return razones.slice(0, MAX_RAZONES);
};

/**
 * Ordena TODOS los recibidos; no elimina ninguno. Los pesos son un criterio de
 * orden, nunca un filtro: las reglas duras ya se aplicaron antes (RF-322).
 */
const rankingScore = (prendas, pesos, criterios = {}) => {
  const items = Array.isArray(prendas) ? prendas : [];
  const weights = sanitizeWeights(pesos);

  return items
    .map((prenda, indice) => {
      let score = 0;
      // El cálculo del score se conserva intacto; solo cambia el texto de razones.
      for (const [key, weight] of Object.entries(weights)) {
        const [field, ...rest] = key.split(':');
        const value = normalizeToken(rest.join(':'));
        if (matchesField(prenda, value, [field]) === true) score += weight;
      }
      for (const [field, columns] of Object.entries(CONTEXT_COLUMNS)) {
        const tokens = criterioTokens(criterios, field);
        const alias = field === 'ocasion' || field === 'clima' ? aliasOcasion : undefined;
        if (matchesAny(prenda, tokens, columns, alias) === true) {
          score += 0.5;
        }
      }
      return { prenda, score, razones: buildRazones(prenda, weights, criterios), indice };
    })
    .sort((a, b) => b.score - a.score || a.indice - b.indice);
};

module.exports = {
  MODEL_VERSION,
  WEIGHT_MIN,
  WEIGHT_MAX,
  MAX_RAZONES,
  buildRazones,
  initialWeights,
  resetModel,
  clampWeight,
  sanitizeWeights,
  applyFeedback,
  rankingScore,
  normalizeToken,
  valuesFor,
  matchesField,
  matchesAny,
  criterioTokens,
  OCASION_ALIASES,
  aliasOcasion,
  isAvailable,
  roleOf,
  isPlainObject,
};
