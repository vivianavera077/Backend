'use strict';

/**
 * TASK-156: generación de outfits con Groq.
 *
 * Flujo: identidad del JWT → armario PROPIO vigente (`activa = true`, leído con
 * el JWT y RLS) → prompt acotado con datos mínimos → respuesta del modelo →
 * validación estricta contra IDs reales, roles y reglas de conjunto.
 *
 * Nunca se envían fotos, nombres de archivo, JWT ni datos personales al modelo,
 * y ninguna prenda de otra cuenta entra al prompt ni a la validación.
 */

const { createHash } = require('crypto');
const { createSupabaseClientForToken } = require('../config/supabase');
const { rolPrincipal, canonicalRole, validarConjuntoEstructural } = require('../agent/outfit.validator');
const model = require('../agent/preferences.model');
const { createGroqClient } = require('./groq.port');
const { createGeminiClient } = require('./gemini.port');
const { createFallbackClient } = require('./aiFallback');

const GARMENTS_TABLE = 'garments';
const EXACT_PROPUESTAS = 5;
const MIN_PIEZAS = 2;
const MAX_PIEZAS = 4;
const MAX_PROMPT_GARMENTS = 80;
const MAX_EXPLICACION = 280;

class GenerateOutfitError extends Error {
  constructor(code, message, status = 500) {
    super(message);
    this.name = 'GenerateOutfitError';
    this.code = code;
    this.status = status;
  }
}

const errorInterno = () => new GenerateOutfitError(
  'INTERNAL_ERROR', 'No se pudo completar la solicitud.', 500,
);

/**
 * Fuente real de prendas: mismo criterio del armario (`user_id` del JWT +
 * `activa = true`) y `select('*')` como `agent/tools.js`, para no depender de
 * columnas opcionales. RLS se aplica con el JWT de la usuaria.
 */
const defaultListGarments = async ({ jwt, userId }) => {
  const client = createSupabaseClientForToken(jwt);
  if (!client) throw errorInterno();
  const { data, error } = await client
    .from(GARMENTS_TABLE)
    .select('*')
    .eq('user_id', userId)
    .eq('activa', true);
  if (error) throw errorInterno();
  return Array.isArray(data) ? data : [];
};

const idDe = (fila) => {
  if (!fila || fila.id === undefined || fila.id === null) return '';
  return String(fila.id).trim();
};

const textoDe = (fila, campos, max = 40) => {
  const valores = model.valuesFor(fila, campos)
    .filter((valor) => typeof valor === 'string' && valor.trim());
  return valores.length > 0 ? valores[0].trim().slice(0, max) : '';
};

/**
 * Defensa en profundidad: además de RLS y del filtro SQL, descarta filas ajenas,
 * inactivas, no disponibles, sin ID o con rol desconocido. Un registro mal
 * formado nunca llega al prompt ni a la validación de la respuesta.
 */
const normalizarCandidatas = (filas, userId) => {
  const owner = String(userId);
  const vistos = new Set();
  const candidatas = [];
  for (const fila of Array.isArray(filas) ? filas : []) {
    if (!model.isPlainObject(fila)) continue;
    if (fila.activa !== true) continue;
    if (fila.user_id !== undefined && fila.user_id !== null && String(fila.user_id) !== owner) continue;
    if (!model.isAvailable(fila)) continue;
    const id = idDe(fila);
    if (!id || vistos.has(id)) continue;
    const rol = rolPrincipal(fila);
    if (rol === 'otro') continue;
    vistos.add(id);
    candidatas.push({
      id,
      rol,
      categoria: textoDe(fila, ['categoria', 'tipo', 'categoria_principal']) || rol,
      color: textoDe(fila, ['color', 'color_dominante']) || 'sin-color',
      disponibilidad: textoDe(fila, ['disponibilidad', 'estado']) || 'disponible',
    });
  }
  return candidatas;
};

const SYSTEM_PROMPT = [
  'Eres el motor de combinaciones de StyleMate.',
  'Respondes ÚNICAMENTE con un objeto JSON válido, sin markdown, sin comentarios y sin texto adicional.',
  'Nunca inventas prendas: solo puedes usar los IDs del catálogo recibido.',
].join(' ');

const buildUserPrompt = ({ prendas = [], clima = null, estilo = null, excluirFirmas = [] } = {}) => {
  const catalogo = prendas.map((prenda) => ({
    id: prenda.id,
    categoria: prenda.categoria,
    rol: prenda.rol,
    color: prenda.color,
    disponibilidad: prenda.disponibilidad,
  }));
  const estilos = Array.isArray(estilo) ? estilo.filter((valor) => typeof valor === 'string' && valor.trim()) : [];
  const firmas = Array.isArray(excluirFirmas)
    ? excluirFirmas.filter((valor) => typeof valor === 'string' && valor.trim()).slice(0, 20)
    : [];
  return [
    `Genera exactamente ${EXACT_PROPUESTAS} combinaciones de outfit distintas usando SOLO los IDs del catálogo.`,
    'Formato de respuesta obligatorio (JSON estricto):',
    '{"propuestas":[{"prendas":[{"garmentId":"<id del catálogo>","rol":"<rol real de la prenda>"}],"explicacion":"<frase breve>"}]}',
    `Reglas: cada propuesta tiene entre ${MIN_PIEZAS} y ${MAX_PIEZAS} prendas; sin IDs repetidos dentro de una propuesta;`,
    'roles respetados; un vestido no se mezcla con blusa ni con parte inferior; exactamente un calzado por propuesta;',
    'cada propuesta debe ser un conjunto completo y válido; no repitas la misma combinación entre propuestas.',
    typeof clima === 'string' && clima.trim() ? `Clima: ${clima.trim().slice(0, 60)}.` : 'Clima: no indicado.',
    estilos.length > 0 ? `Estilos preferidos: ${estilos.join(', ').slice(0, 120)}.` : 'Estilos: sin preferencia.',
    firmas.length > 0
      ? `Evita estas combinaciones ya vistas (firmas): ${firmas.join(', ').slice(0, 800)}.`
      : '',
    'Catálogo de prendas disponibles:',
    JSON.stringify(catalogo),
  ].filter(Boolean).join('\n');
};

/** Extrae JSON estricto; solo tolera un cercado de código completo, no texto suelto. */
const extraerJson = (content) => {
  if (typeof content !== 'string') return null;
  let texto = content.trim();
  const cercado = texto.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (cercado) texto = cercado[1].trim();
  try {
    return JSON.parse(texto);
  } catch (error) {
    return null;
  }
};

const firmaDe = (ids) => createHash('sha256')
  .update([...ids].map(String).sort().join('|'))
  .digest('hex');

const respuestaInvalida = () => new GenerateOutfitError(
  'INVALID_AI_RESPONSE', 'El motor de IA no devolvió combinaciones válidas.', 502,
);

/**
 * Valida la respuesta del modelo de forma estricta:
 * 5 propuestas exactas, IDs reales de la usuaria, sin repetidos, rol correcto,
 * conjunto estructuralmente válido y sin firmas excluidas o duplicadas.
 */
const validarPropuestas = ({ data, candidatas = [], excluirFirmas = [] } = {}) => {
  if (!model.isPlainObject(data) || !Array.isArray(data.propuestas)
      || data.propuestas.length !== EXACT_PROPUESTAS) {
    throw respuestaInvalida();
  }
  const porId = new Map(candidatas.map((prenda) => [String(prenda.id), prenda]));
  const excluidas = new Set(
    (Array.isArray(excluirFirmas) ? excluirFirmas : []).map((firma) => String(firma)),
  );
  const firmasVistas = new Set();
  const propuestas = [];

  data.propuestas.forEach((propuesta, indice) => {
    if (!model.isPlainObject(propuesta) || !Array.isArray(propuesta.prendas)) {
      throw respuestaInvalida();
    }
    if (propuesta.prendas.length < MIN_PIEZAS || propuesta.prendas.length > MAX_PIEZAS) {
      throw respuestaInvalida();
    }
    const items = [];
    const ids = new Set();
    for (const item of propuesta.prendas) {
      if (!model.isPlainObject(item)) throw respuestaInvalida();
      const garmentId = typeof item.garmentId === 'string' ? item.garmentId.trim() : '';
      if (!garmentId || !porId.has(garmentId) || ids.has(garmentId)) {
        throw respuestaInvalida();
      }
      ids.add(garmentId);
      const real = porId.get(garmentId);
      const rolModelo = canonicalRole(item.rol);
      if (rolModelo === 'otro' || rolModelo !== real.rol) throw respuestaInvalida();
      items.push({ garmentId, rol: real.rol });
    }

    const estructural = validarConjuntoEstructural(
      items,
      (item) => item.garmentId,
      (item) => porId.get(item.garmentId),
    );
    if (!estructural.valida) throw respuestaInvalida();

    const firma = firmaDe(items.map((item) => item.garmentId));
    if (excluidas.has(firma) || firmasVistas.has(firma)) throw respuestaInvalida();
    firmasVistas.add(firma);

    const explicacion = typeof propuesta.explicacion === 'string' ? propuesta.explicacion.trim() : '';
    if (!explicacion || explicacion.length > MAX_EXPLICACION) throw respuestaInvalida();

    propuestas.push({ id: `prop-${indice + 1}`, prendas: items, explicacion });
  });

  return propuestas;
};

const createGenerateOutfitService = ({
  listGarments = defaultListGarments,
  groqClient = createGroqClient(),
  geminiClient = createGeminiClient(),
} = {}) => {
  // TASK-171: Groq primero; si su petición falla, un único intento con Gemini.
  // La validación posterior del JSON es idéntica venga de quien venga.
  const motor = createFallbackClient({ primary: groqClient, secondary: geminiClient });

  const generate = async ({ jwt, userId, body = {} } = {}) => {
    if (typeof userId !== 'string' || !userId.trim()) {
      throw new GenerateOutfitError('INVALID_TOKEN', 'No se pudo identificar a la usuaria.', 401);
    }
    // Sin clave se responde antes de consultar el armario: 503 determinista y
    // sin gastar una lectura de base de datos.
    if (!motor.isConfigured()) {
      throw new GenerateOutfitError('GROQ_NOT_CONFIGURED', 'El motor de IA no está configurado.', 503);
    }
    if (typeof jwt !== 'string' || !jwt.trim()) {
      throw new GenerateOutfitError('INVALID_TOKEN', 'No se pudo identificar a la usuaria.', 401);
    }

    const filas = await listGarments({ jwt, userId });
    const candidatas = normalizarCandidatas(filas, userId);
    if (candidatas.length === 0) {
      throw new GenerateOutfitError(
        'NO_GARMENTS', 'No tienes prendas disponibles para generar outfits.', 404,
      );
    }
    const prendasPrompt = candidatas.slice(0, MAX_PROMPT_GARMENTS);
    const excluirFirmas = Array.isArray(body.excluirFirmas) ? body.excluirFirmas : [];

    let content;
    try {
      content = await motor.complete({
        system: SYSTEM_PROMPT,
        user: buildUserPrompt({
          prendas: prendasPrompt,
          clima: body.clima,
          estilo: body.estilo,
          excluirFirmas,
        }),
      });
    } catch (error) {
      if (error && error.code === 'GROQ_NOT_CONFIGURED') {
        throw new GenerateOutfitError('GROQ_NOT_CONFIGURED', 'El motor de IA no está configurado.', 503);
      }
      throw new GenerateOutfitError(
        'GROQ_ERROR', 'El motor de IA no respondió. Inténtalo de nuevo.', 502,
      );
    }

    const data = extraerJson(content);
    if (!data) throw respuestaInvalida();
    return { propuestas: validarPropuestas({ data, candidatas: prendasPrompt, excluirFirmas }) };
  };

  return { generate };
};

module.exports = {
  createGenerateOutfitService,
  defaultListGarments,
  normalizarCandidatas,
  buildUserPrompt,
  extraerJson,
  validarPropuestas,
  firmaDe,
  GenerateOutfitError,
  SYSTEM_PROMPT,
  EXACT_PROPUESTAS,
  MIN_PIEZAS,
  MAX_PIEZAS,
};
