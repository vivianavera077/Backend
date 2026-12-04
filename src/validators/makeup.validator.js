'use strict';

/**
 * TASK-090 — validación de frontera de `/api/v1/makeup/products`.
 *
 * Vocabulario cerrado y topes espejo de los CHECK de la migración TASK-086.
 * `ownerForbidden` impide que el cuerpo arrastre `userId`/`user_id`: la
 * propietaria siempre se deriva del JWT verificado (`req.userId`). Los
 * mensajes son comprensibles y no exponen SQL, columnas internas ni URLs.
 */

const { z } = require('zod');
const {
  CATEGORIAS_MAQUILLAJE,
  DISPONIBILIDADES,
  HEX_COLOR,
  LIMITES,
} = require('../services/makeup.constants');

const ownerForbidden = (schema) => schema.extend({
  userId: z.unknown().refine((value) => value === undefined, {
    message: 'La propietaria se obtiene de la sesión; no se envía en el cuerpo.',
  }),
  user_id: z.unknown().refine((value) => value === undefined, {
    message: 'La propietaria se obtiene de la sesión; no se envía en el cuerpo.',
  }),
});

const categoria = z.enum(CATEGORIAS_MAQUILLAJE, {
  errorMap: () => ({ message: 'Elige una categoría válida para el producto.' }),
});
const disponibilidad = z.enum(DISPONIBILIDADES, {
  errorMap: () => ({ message: 'Indica si el producto está disponible o no disponible.' }),
});
const nombre = z.string().trim()
  .min(1, 'Escribe el nombre del producto.')
  .max(LIMITES.nombre, `Máximo ${LIMITES.nombre} caracteres.`);
const color = z.string().trim().max(LIMITES.color, `Máximo ${LIMITES.color} caracteres.`)
  .nullable().optional();
const colorHex = z.string().trim().regex(HEX_COLOR, 'Escribe el color como #RRGGBB.')
  .nullable().optional();
const acabado = z.string().trim().max(LIMITES.acabado, `Máximo ${LIMITES.acabado} caracteres.`)
  .nullable().optional();
const foto = z.string().trim().max(LIMITES.fotoPath, 'La referencia de la foto es demasiado larga.')
  .nullable().optional();
const tonos = z.array(
  z.string().trim().min(1, 'Los tonos no pueden estar vacíos.')
    .max(LIMITES.tono, `Máximo ${LIMITES.tono} caracteres por tono.`),
).max(LIMITES.tonos, `Máximo ${LIMITES.tonos} tonos.`);

/** POST: la disponibilidad y `activa` tienen defaults conservadores del contrato. */
const makeupCreateSchema = ownerForbidden(z.object({
  categoria,
  nombre,
  color,
  color_hex: colorHex,
  acabado,
  disponibilidad: disponibilidad.optional().default('disponible'),
  // `fotoPath` es el campo de API; `foto_path` se acepta como alias histórico.
  fotoPath: foto,
  foto_path: foto,
  tonos: tonos.optional().default([]),
  activa: z.boolean().optional().default(true),
}).strict());

/** PATCH: cualquier subconjunto de campos, pero al menos uno. */
const makeupPatchSchema = ownerForbidden(z.object({
  categoria: categoria.optional(),
  nombre: nombre.optional(),
  color,
  color_hex: colorHex,
  acabado,
  disponibilidad: disponibilidad.optional(),
  fotoPath: foto,
  foto_path: foto,
  tonos: tonos.optional(),
  activa: z.boolean().optional(),
}).strict()).refine(
  (datos) => Object.values(datos).some((valor) => valor !== undefined),
  { message: 'Indica al menos un cambio del producto.' },
);

/** GET: filtros opcionales; `activa` llega como texto en la cadena de consulta. */
const booleanoConsulta = z.union([
  z.boolean(),
  z.enum(['true', 'false']).transform((valor) => valor === 'true'),
]);
const makeupListQuerySchema = z.object({
  categoria: categoria.optional(),
  activa: booleanoConsulta.optional(),
}).strict();

module.exports = {
  makeupCreateSchema,
  makeupPatchSchema,
  makeupListQuerySchema,
  ownerForbidden,
  CATEGORIAS_MAQUILLAJE,
  DISPONIBILIDADES,
};
