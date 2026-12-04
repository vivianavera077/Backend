'use strict';

/**
 * TASK-060 — validación estricta de `GET /api/v1/stats?desde=&hasta=`.
 *
 * Igual que M6: `strict()` impide arrastrar `userId`/`user_id`. El dueño solo
 * puede venir del JWT verificado (`req.userId`). Las fechas son civiles
 * `YYYY-MM-DD`; se validan como texto, sin `Date` ni conversión a UTC.
 */

const { z } = require('zod');
const { esFechaCivil } = require('../services/historyDates');

const fechaCivil = z.string().refine(esFechaCivil, {
  message: 'Escribe una fecha válida en formato AAAA-MM-DD.',
});

const ownerForbidden = (schema) => schema.extend({
  userId: z.unknown().refine((valor) => valor === undefined, {
    message: 'El propietario se obtiene de la sesión; no se envía en la consulta.',
  }),
  user_id: z.unknown().refine((valor) => valor === undefined, {
    message: 'El propietario se obtiene de la sesión; no se envía en la consulta.',
  }),
});

/** Presets 7/30/90 del contrato v4 §3; el rango explícito usa desde/hasta. */
const statsQuerySchema = ownerForbidden(z.object({
  desde: fechaCivil.optional(),
  hasta: fechaCivil.optional(),
  hoy: fechaCivil.optional(),
  dias: z.enum(['7', '30', '90'], {
    message: 'El periodo debe ser 7, 30 o 90 días.',
  }).optional(),
}).strict()).superRefine((valores, ctx) => {
  const { desde, hasta, hoy, dias } = valores;
  const tieneRango = Boolean(desde || hasta);
  const tienePreset = dias !== undefined;

  if (tieneRango && tienePreset) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['dias'], message: 'Usa un periodo predefinido o un rango, pero no ambos.' });
    return;
  }
  if (tieneRango && !(desde && hasta)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [desde ? 'hasta' : 'desde'],
      message: 'Escribe las dos fechas para aplicar el rango.',
    });
    return;
  }
  if (desde && hasta && desde > hasta) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['desde'],
      message: 'La fecha de inicio no puede ser posterior a la fecha de fin.',
    });
  }
  if (hasta && hoy && hasta > hoy) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['hasta'],
      message: 'La fecha de fin no puede ser futura.',
    });
  }
});

module.exports = { statsQuerySchema };
