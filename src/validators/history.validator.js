'use strict';

/**
 * TASK-056 — validadores del historial M6.
 * `strict()` impide que el cuerpo arrastre `userId`/`user_id`: el propietario
 * siempre se deriva del JWT verificado (`req.userId`).
 */

const { z } = require('zod');
const { esFechaCivil } = require('../services/historyDates');

const fechaCivil = z.string().refine(esFechaCivil, {
  message: 'Escribe una fecha válida en formato AAAA-MM-DD.',
});

const identificador = z.string().trim().min(1).max(120, {
  message: 'El identificador no puede superar 120 caracteres.',
});

/** Igual que `ownerForbidden` del agente: identidad solo del JWT verificado. */
const ownerForbidden = (schema) => schema.extend({
  userId: z.unknown().refine((value) => value === undefined, {
    message: 'El propietario se obtiene de la sesión; no se envía en el cuerpo.',
  }),
  user_id: z.unknown().refine((value) => value === undefined, {
    message: 'El propietario se obtiene de la sesión; no se envía en el cuerpo.',
  }),
});

const solicitudId = z.string().trim().min(1).max(120).optional();
const firmaPrendas = z.string().trim().max(500).optional();
const garmentIds = z.array(z.string().trim().min(1).max(64)).max(60).optional();

/** POST /api/v1/history/usage — `hoy` viaja del dispositivo y se valida aquí. */
const usageCreateSchema = ownerForbidden(z.object({
  outfitId: identificador,
  fechaUso: fechaCivil,
  hoy: fechaCivil,
  solicitudId,
  firmaPrendas,
  garmentIds,
}).strict());

/** PATCH /api/v1/history/usage/:id */
const usagePatchSchema = ownerForbidden(z.object({
  fechaUso: fechaCivil,
  hoy: fechaCivil,
}).strict());

/** POST /api/v1/history/plans — la fecha debe ser futura respecto de `hoy`. */
const planCreateSchema = ownerForbidden(z.object({
  outfitId: identificador,
  fecha: fechaCivil,
  hoy: fechaCivil,
  solicitudId,
  firmaPrendas,
  garmentIds,
}).strict());

/** PATCH /api/v1/history/plans/:id */
const planPatchSchema = ownerForbidden(z.object({
  fecha: fechaCivil,
  hoy: fechaCivil,
}).strict());

/** GET /api/v1/history/repetition?outfitId=&firma=&hoy= */
const repetitionQuerySchema = z.object({
  outfitId: identificador,
  firma: z.string().trim().max(500).optional(),
  hoy: fechaCivil.optional(),
}).strict();

/** GET /api/v1/history/plans?desde=&hasta= (filtro opcional del calendario). */
const plansQuerySchema = z.object({
  desde: fechaCivil.optional(),
  hasta: fechaCivil.optional(),
}).strict();

module.exports = {
  fechaCivil,
  usageCreateSchema,
  usagePatchSchema,
  planCreateSchema,
  planPatchSchema,
  repetitionQuerySchema,
  plansQuerySchema,
};
