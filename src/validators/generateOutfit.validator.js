'use strict';

/**
 * TASK-156: validación del cuerpo de POST /api/v1/generate-outfit.
 * Todos los campos son opcionales; el dueño se deriva del JWT verificado y se
 * rechaza cualquier `userId`/`user_id` enviado por el cliente. El código de
 * error 400 es `INVALID_BODY`, conforme al contrato TASK-156.
 */

const { z } = require('zod');
const { ownerForbidden } = require('./agent.validator');

const shortText = (max) => z.string().trim().min(1, 'El texto no puede estar vacío.')
  .max(max, `Máximo ${max} caracteres.`);
const firmaText = z.string().trim().min(1, 'La firma no puede estar vacía.')
  .max(128, 'Máximo 128 caracteres.');

const listaUnica = (max, etiqueta) => z.array(shortText(60))
  .max(max, `Máximo ${max} ${etiqueta}.`)
  .refine((items) => new Set(items.map((valor) => valor.toLocaleLowerCase())).size === items.length, {
    message: `No se repiten ${etiqueta}.`,
  });

const generateOutfitSchema = ownerForbidden(z.object({
  clima: shortText(60).nullable().optional().default(null),
  estilo: listaUnica(6, 'estilos').nullable().optional().default(null),
  excluirFirmas: z.array(firmaText).max(20, 'Máximo 20 firmas.').optional().default([]),
}).strict());

const validateGenerateOutfitBody = (req, res, next) => {
  const result = generateOutfitSchema.safeParse(req.body === undefined ? {} : req.body);
  if (!result.success) {
    return res.status(400).json({
      error: {
        code: 'INVALID_BODY',
        message: 'Los datos enviados no son válidos.',
        details: result.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
        })),
      },
    });
  }
  req.body = result.data;
  return next();
};

module.exports = { generateOutfitSchema, validateGenerateOutfitBody };
