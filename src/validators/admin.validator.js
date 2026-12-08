'use strict';

/**
 * TASK-122 — validación estricta del API administrativo (CT-ADM-01 §4–5).
 *
 * - `strict()` impide arrastrar identidad o rol desde el cuerpo/consulta: el
 *   actor SIEMPRE se deriva del JWT verificado y de la membresía consultada en
 *   servidor (RN-26).
 * - Los parámetros de ruta se validan con `validateParams`, que conserva el
 *   formato de error `{ error: { code, message, details } }` del backend.
 * - `versionEsperada` y `accionId` son obligatorios en las escrituras para el
 *   control de concurrencia e idempotencia (RN-31).
 */

const { z } = require('zod');
const { esFechaCivil, diasEntre } = require('../services/historyDates');

const TIPOS_CATALOGO = Object.freeze(['categoria', 'estilo', 'ocasion']);
const ESTADOS_CATALOGO = Object.freeze(['borrador', 'activo', 'inactivo']);
const ESTADOS_CUENTA = Object.freeze(['active', 'suspended']);
const ORDENES_CUENTA = Object.freeze(['fechaAlta_desc', 'fechaAlta_asc', 'nombre_asc', 'nombre_desc']);
const PERIODOS_METRICAS = Object.freeze(['7', '30', '90']);
const PAGE_SIZE_MAX = 20;
const RANGO_MAX_DIAS = 366;

const uuid = z.string().uuid('Escribe un identificador válido.');

const fechaCivil = z.string().refine(esFechaCivil, {
  message: 'Escribe una fecha válida en formato AAAA-MM-DD.',
});

const pagina = z.coerce.number().int('La página debe ser un entero.').min(1, 'La página empieza en 1.').default(1);
const tamanoPagina = z.coerce.number().int('El tamaño de página debe ser un entero.')
  .min(1, 'El tamaño de página mínimo es 1.').max(PAGE_SIZE_MAX, `El tamaño de página máximo es ${PAGE_SIZE_MAX}.`)
  .default(PAGE_SIZE_MAX);

/**
 * Rechaza explícitamente identidad/rol enviados por el cliente con un mensaje
 * en español. `strict()` ya rechaza claves desconocidas; esto solo mejora el
 * mensaje de los campos más sensibles (CP-76).
 */
const noEnviado = (mensaje) => z.unknown().refine((valor) => valor === undefined, { message: mensaje });

const sinIdentidadNiRol = (schema) => schema.extend({
  userId: noEnviado('La identidad se obtiene de la sesión; no se envía.'),
  user_id: noEnviado('La identidad se obtiene de la sesión; no se envía.'),
  rol: noEnviado('El rol se obtiene de la sesión; no se envía.'),
  role: noEnviado('El rol se obtiene de la sesión; no se envía.'),
});

const adminUsersQuerySchema = sinIdentidadNiRol(z.object({
  search: z.string().trim().max(80, 'La búsqueda admite como máximo 80 caracteres.').optional(),
  page: pagina,
  pageSize: tamanoPagina,
  sort: z.enum(ORDENES_CUENTA, { message: 'El orden solicitado no está permitido.' }).default('fechaAlta_desc'),
}).strict());

const adminUserParamsSchema = z.object({ id: uuid });

const adminUserStatusSchema = sinIdentidadNiRol(z.object({
  estado: z.enum(ESTADOS_CUENTA, { message: 'El estado debe ser active o suspended.' }),
  motivo: z.string().trim()
    .min(5, 'El motivo debe tener al menos 5 caracteres.')
    .max(500, 'El motivo admite como máximo 500 caracteres.'),
  versionEsperada: z.coerce.number().int('La versión esperada debe ser un entero.')
    .min(1, 'La versión esperada debe ser positiva.'),
  accionId: uuid,
}).strict());

const adminCatalogTypeParamsSchema = z.object({
  type: z.enum(TIPOS_CATALOGO, { message: 'El tipo debe ser categoria, estilo u ocasion.' }),
});

const adminCatalogQuerySchema = z.object({
  search: z.string().trim().max(80, 'La búsqueda admite como máximo 80 caracteres.').optional(),
  estado: z.enum(ESTADOS_CATALOGO, { message: 'El estado del catálogo no está permitido.' }).optional(),
  page: pagina,
  pageSize: tamanoPagina,
}).strict();

const adminCatalogCreateSchema = sinIdentidadNiRol(z.object({
  clave: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,39}$/,
    'La clave debe tener entre 2 y 40 caracteres: minúsculas, dígitos, guion o guion bajo, y empezar por letra o dígito.'),
  etiqueta: z.string().trim()
    .min(1, 'La etiqueta no puede estar vacía.')
    .max(80, 'La etiqueta admite como máximo 80 caracteres.'),
  mapeoSemantico: z.string().trim().max(60, 'El mapeo semántico admite como máximo 60 caracteres.').optional(),
  accionId: uuid,
}).strict());

const adminCatalogUpdateSchema = sinIdentidadNiRol(z.object({
  etiqueta: z.string().trim().min(1, 'La etiqueta no puede estar vacía.').max(80).optional(),
  mapeoSemantico: z.string().trim().max(60, 'El mapeo semántico admite como máximo 60 caracteres.').optional(),
  estado: z.enum(ESTADOS_CATALOGO, { message: 'El estado del catálogo no está permitido.' }).optional(),
  motivo: z.string().trim()
    .min(5, 'El motivo debe tener al menos 5 caracteres.')
    .max(500, 'El motivo admite como máximo 500 caracteres.')
    .optional(),
  versionEsperada: z.coerce.number().int('La versión esperada debe ser un entero.')
    .min(1, 'La versión esperada debe ser positiva.'),
  accionId: uuid,
}).strict()).superRefine((valores, ctx) => {
  const editable = valores.etiqueta !== undefined
    || valores.mapeoSemantico !== undefined
    || valores.estado !== undefined;
  if (!editable) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['etiqueta'], message: 'Indica al menos un campo editable.' });
  }
  if (valores.estado !== undefined && valores.motivo === undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['motivo'], message: 'Indica el motivo del cambio de estado.' });
  }
});

const adminStatsQuerySchema = z.object({
  periodo: z.enum(PERIODOS_METRICAS, { message: 'El periodo debe ser 7, 30 o 90 días.' }).optional(),
  desde: fechaCivil.optional(),
  hasta: fechaCivil.optional(),
}).strict().superRefine((valores, ctx) => {
  const { periodo, desde, hasta } = valores;
  const tieneRango = Boolean(desde || hasta);
  if (periodo !== undefined && tieneRango) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['periodo'], message: 'Usa un periodo o un rango de fechas, pero no ambos.' });
    return;
  }
  if (tieneRango && !(desde && hasta)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: [desde ? 'hasta' : 'desde'], message: 'Escribe las dos fechas del rango.' });
    return;
  }
  if (desde && hasta) {
    if (desde > hasta) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['desde'], message: 'La fecha de inicio no puede ser posterior a la fecha de fin.' });
      return;
    }
    if (diasEntre(desde, hasta) + 1 > RANGO_MAX_DIAS) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['hasta'], message: `El rango admite como máximo ${RANGO_MAX_DIAS} días.` });
    }
  }
});

/** Valida `req.params` y deja el resultado en `req.parsedParams` (sin mutarlo). */
const validateParams = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.params || {});
  if (!result.success) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Los datos enviados no son válidos.',
        details: result.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    });
  }
  req.parsedParams = result.data;
  return next();
};

module.exports = {
  TIPOS_CATALOGO,
  ESTADOS_CATALOGO,
  ESTADOS_CUENTA,
  ORDENES_CUENTA,
  PERIODOS_METRICAS,
  PAGE_SIZE_MAX,
  RANGO_MAX_DIAS,
  adminUsersQuerySchema,
  adminUserParamsSchema,
  adminUserStatusSchema,
  adminCatalogTypeParamsSchema,
  adminCatalogQuerySchema,
  adminCatalogCreateSchema,
  adminCatalogUpdateSchema,
  adminStatsQuerySchema,
  validateParams,
};
