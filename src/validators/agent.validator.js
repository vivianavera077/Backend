'use strict';

const { z } = require('zod');

/** El propietario se deriva del JWT verificado: se rechaza cualquier user_id del cuerpo. */
const ownerForbidden = (schema) => schema.extend({
  userId: z.unknown().refine((value) => value === undefined, {
    message: 'El propietario se obtiene de la sesión; no se envía en el cuerpo.',
  }),
  user_id: z.unknown().refine((value) => value === undefined, {
    message: 'El propietario se obtiene de la sesión; no se envía en el cuerpo.',
  }),
});

// TASK-046: se reutiliza el normalizador del motor para que la validación de
// frontera y el filtro de reglas duras hablen el mismo lenguaje (sin tablas
// nuevas ni sinónimos inventados).
const { normalizeToken } = require('../agent/preferences.model');

const shortText = (max = 60) => z.string().trim().min(1, 'El texto no puede estar vacío.').max(max, `Máximo ${max} caracteres.`);
const idText = z.string().trim().min(1, 'El identificador es obligatorio.').max(64, 'Identificador demasiado largo.');

/**
 * TASK-046: catálogo oficial del DERCAS §6.1 (seis ocasiones) y los tres
 * estilos acordados con la propietaria (RF-207 singular; ampliación con
 * aprobación académica pendiente documentada en el anexo). Son señales de
 * compatibilidad validadas en la API: no se crea ninguna tabla ni valor nuevo.
 */
const CATALOGO_OCASIONES = Object.freeze([
  'universidad', 'trabajo', 'cita', 'fiesta', 'evento formal', 'salida casual',
]);
const CATALOGO_ESTILOS = Object.freeze(['casual', 'formal', 'deportivo']);
const CATALOGO_TIPOS_CALZADO = Object.freeze([
  'cualquiera', 'tenis', 'tacones', 'sandalias', 'botas', 'mocasines', 'otros', 'otro',
]);

/**
 * TASK-042 / contrato TASK-039-FASE1 §1: arreglos acotados, sin duplicados y
 * con default vacío. El default vacío es lo que mantiene al cliente v1 intacto:
 * el agente cae entonces al campo singular histórico.
 */
const listaUnica = (max, etiqueta) => z.array(shortText())
  .max(max, `Máximo ${max} ${etiqueta}.`)
  .refine((items) => new Set(items.map((valor) => valor.toLocaleLowerCase())).size === items.length, {
    message: `No se repiten ${etiqueta}.`,
  })
  .default([]);

/**
 * TASK-046: además del tope y la unicidad, cada valor debe pertenecer al
 * catálogo acordado. Se compara por token normalizado (mismo normalizador del
 * motor), por lo que mayúsculas, acentos y guiones no crean valores nuevos.
 * La ausencia sigue siendo neutra: `[]` pasa la validación.
 */
const listaDelCatalogo = (max, etiqueta, catalogo, mensaje) => listaUnica(max, etiqueta)
  .superRefine((items, ctx) => {
    const permitidos = new Set(catalogo.map(normalizeToken));
    if (!items.every((valor) => permitidos.has(normalizeToken(valor)))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: mensaje });
    }
  });

const contextoSchema = z.object({
  ocasion: shortText().optional(),
  clima: shortText().optional(),
  estilo: shortText().optional(),
  color: shortText().optional(),
  ancla: idText.optional().nullable(),
  modo: z.enum(['completo', 'cambiar']).default('completo'),
  prendaId: idText.optional().nullable(),
  prendasActuales: z.array(idText).max(12, 'Máximo 12 prendas en el conjunto original.').optional(),
  maxPropuestas: z.number().int().min(1).max(5).optional(),
  // TASK-034 / contrato v1: compuertas de selección de complementos, NO columnas
  // de prenda. Se declaran explícitamente para que Zod las conserve (el objeto
  // no es estricto y descarta claves desconocidas). Cliente anterior sin estos
  // campos obtiene el valor conservador: sin complementos automáticos.
  incluirAccesorios: z.boolean().default(false),
  incluirCartera: z.boolean().default(false),
  // Solo se aplica cuando incluirCartera = true; ausencia o null = sin preferencia.
  tipoCartera: z.string().trim().min(1, 'El texto no puede estar vacío.').max(60, 'Máximo 60 caracteres.')
    .nullable().default(null),

  // TASK-042 / contrato v2 (aditivo). `estilos`/`ocasiones` son señales de
  // compatibilidad, nunca identidad; se normalizan en el motor. No se crean
  // valores oficiales nuevos: solo se mapean los alias ya documentados.
  estilos: listaDelCatalogo(4, 'estilos', CATALOGO_ESTILOS,
    'Estilo no reconocido. Usa uno de: casual, formal, deportivo.'),
  ocasiones: listaDelCatalogo(6, 'ocasiones', CATALOGO_OCASIONES,
    'Ocasión no reconocida. Usa una de: universidad, trabajo, cita, fiesta, evento formal, salida casual.'),
  // Tri-state: null/ausente conserva el comportamiento RF-308 previo.
  incluirChaqueta: z.boolean().nullable().optional().default(null),
  // Tope de accesorios (cartera aparte, máx. 1 independiente).
  maxAccesorios: z.number().int().min(0, 'Mínimo 0 accesorios.').max(3, 'Máximo 3 accesorios.').default(1),
  // Estampado manual: null/ausente = neutro, sin CHECK ni sinónimos inventados.
  patron: shortText().nullable().optional().default(null),
  // TASK-094 / RF-307: subtipo real de calzado; `cualquiera`/ausencia es neutro.
  // No se sustituye silenciosamente un tipo pedido por otro.
  tipoCalzado: z.enum(CATALOGO_TIPOS_CALZADO, {
    message: 'Tipo de calzado no reconocido. Usa tenis, tacones, sandalias, botas, mocasines, otros o cualquiera.',
  }).nullable().optional().default(null),

  // TASK-050 / contrato v3: compuerta de maquillaje. Ausente o false ⇒ sin
  // maquillaje; el cliente v1/v2 conserva la respuesta exactamente igual.
  incluirMaquillaje: z.boolean().default(false),
  // TASK-090 / contrato v7: compuerta ADITIVA para consultar el inventario de
  // maquillaje propio. Default false y solo actúa si `incluirMaquillaje` es
  // true. No es criterio de match: NO entra en `buildCriterios` ni en el ID de
  // decisión, para no alterar reglas duras, ancla, swap, ranking ni feedback.
  usarMaquillajePropio: z.boolean().default(false),
  // RF-110 / RF-504 / RF-506: el tono de piel se lee de profiles.tono_piel con
  // el JWT verificado. Se rechaza explícitamente cualquier intento de enviarlo
  // en el cuerpo (aunque Zod descartaría la clave desconocida).
  tonoPiel: z.unknown().refine((value) => value === undefined, {
    message: 'El tono de piel se obtiene de tu perfil con la sesión; no se envía en el cuerpo.',
  }),
  tono_piel: z.unknown().refine((value) => value === undefined, {
    message: 'El tono de piel se obtiene de tu perfil con la sesión; no se envía en el cuerpo.',
  }),
});

const recommendSchema = ownerForbidden(z.object({
  contexto: contextoSchema,
})).refine(
  (body) => body.contexto.modo !== 'cambiar' || Boolean(body.contexto.prendaId),
  { message: 'Para cambiar una pieza se requiere prendaId.', path: ['contexto', 'prendaId'] },
).superRefine((body, ctx) => {
  if (body.contexto.modo !== 'cambiar' || !body.contexto.prendaId) return;
  const { prendaId, prendasActuales, ancla } = body.contexto;
  // TASK-046-3: con conjunto original declarado, la pieza a cambiar debe estar
  // dentro de él; si no, el motor añadiría una prenda en lugar de sustituir.
  // Sin lista (o con lista vacía) se conserva el comportamiento v1 intacto.
  if (Array.isArray(prendasActuales) && prendasActuales.length > 0
      && !prendasActuales.includes(prendaId)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'La prenda que quieres cambiar debe estar en el conjunto original (prendasActuales).',
      path: ['contexto', 'prendaId'],
    });
  }
  // TASK-046-4: 400 comprensible antes del motor. Es la misma regla v1 del
  // ancla inmutable: no se puede sustituir la prenda que se quiere conservar.
  if (ancla && String(ancla) === String(prendaId)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'La prenda anclada no se puede sustituir. Quita el ancla o elige otra prenda.',
      path: ['contexto', 'ancla'],
    });
  }
});

/**
 * TASK-094 / RF-319 / RF-320: revalidar una propuesta contra inventario actual.
 * No es una escritura: no guarda outfit, no crea plan y no registra uso.
 */
const applySchema = ownerForbidden(z.object({
  propuestaIds: z.array(idText).min(1, 'Se requiere al menos una prenda real.').max(60)
    .refine((ids) => new Set(ids).size === ids.length, { message: 'No se repiten prendas en una propuesta.' }),
  // TASK-097 / RF-319 / RF-320: `POST /api/v1/agent/apply` es una revalidación
  // sin escritura. Flutter (`_contextoParaAplicar`) envía `color: null` cuando
  // no hay restricción de color; un null explícito es neutral, igual que la
  // ausencia, y no invalida la propuesta. No se añade ningún campo ni valor:
  // `contexto.color` sigue siendo texto no vacío cuando viene informado.
  // El cambio es local a esta ruta; `/recommend` mantiene su esquema intacto.
  contexto: contextoSchema.extend({ color: shortText().nullable().optional() }),
}).strict()).superRefine((body, ctx) => {
  const { propuestaIds, contexto } = body;
  if (contexto.modo !== 'cambiar') return;
  if (!contexto.prendaId) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Para cambiar una pieza se requiere prendaId.', path: ['contexto', 'prendaId'] });
  }
  if (contexto.ancla && contexto.prendaId && String(contexto.ancla) === String(contexto.prendaId)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'La prenda anclada no se puede sustituir. Quita el ancla o elige otra prenda.', path: ['contexto', 'ancla'] });
  }
  if (contexto.prendaId && propuestaIds.includes(contexto.prendaId)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'La propuesta revalidada no puede conservar la pieza que se sustituyó.', path: ['propuestaIds'] });
  }
  const original = Array.isArray(contexto.prendasActuales) ? contexto.prendasActuales : [];
  if (original.length > 0 && contexto.prendaId && !original.includes(contexto.prendaId)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'La prenda a cambiar debe estar en el conjunto original.', path: ['contexto', 'prendaId'] });
  }
});

const feedbackSchema = ownerForbidden(z.object({
  propuestaId: z.string().trim().min(1, 'La propuesta es obligatoria.').max(200, 'Identificador de propuesta demasiado largo.'),
  valoracion: z.union([z.literal(-1), z.literal(1)], {
    errorMap: () => ({ message: 'La valoración debe ser -1 o 1.' }),
  }),
  contexto: z.object({
    estilo: shortText().optional(),
    color: shortText().optional(),
    ocasion: shortText().optional(),
    clima: shortText().optional(),
    // RF-323: motivo opcional y cerrado. Viaja dentro de `contexto jsonb` como
    // auditoría; no crea campos de peso nuevos (ver preferences.model FIELD_KEYS).
    motivo: z.enum(['color', 'estilo', 'prenda', 'repeticion']).optional(),
    // TASK-022: comentario opcional de texto libre (máx. 280). Solo se persiste
    // como auditoría: no es un motivo cerrado, no crea pesos y nunca se interpreta.
    // Cadena vacía o solo espacios se normaliza a "no enviado".
    comentario: z.string().trim().max(280, 'Máximo 280 caracteres.')
      .optional()
      .transform((valor) => (valor ? valor : undefined)),
  }).default({}),
}));

const resetSchema = ownerForbidden(z.object({}));

/** RF-326: el deshacer no acepta argumentos; el dueño viene del JWT. */
const undoSchema = ownerForbidden(z.object({}));

/** RF-328: el borrado exige confirmación explícita del cliente. */
const clearSchema = ownerForbidden(z.object({
  confirmacion: z.literal(true, {
    errorMap: () => ({ message: 'Confirma explícitamente el borrado de tus decisiones.' }),
  }),
}));

module.exports = {
  recommendSchema,
  applySchema,
  feedbackSchema,
  resetSchema,
  undoSchema,
  clearSchema,
  ownerForbidden,
  CATALOGO_OCASIONES,
  CATALOGO_ESTILOS,
  CATALOGO_TIPOS_CALZADO,
};
