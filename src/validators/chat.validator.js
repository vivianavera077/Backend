'use strict';

/**
 * TASK-169: validación del cuerpo de POST /api/v1/chat (y alias /api/chat).
 * Contrato TASK-169-CHAT §2: `messages` de 1 a 6 elementos, rol `user` o
 * `assistant`, contenido no vacío de hasta 1000 caracteres (tras trim), último
 * mensaje de rol `user` y cuerpo estricto. La identidad sale solo del JWT
 * verificado: cualquier `userId`/`user_id` del cliente se rechaza.
 */

const { z } = require('zod');
const { ownerForbidden } = require('./agent.validator');

const MAX_MESSAGES = 6;
const MAX_CONTENT = 1000;

const messageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string({
    required_error: 'El contenido es obligatorio.',
    invalid_type_error: 'El contenido debe ser texto.',
  })
    .trim()
    .min(1, 'El contenido no puede estar vacío.')
    .max(MAX_CONTENT, `Máximo ${MAX_CONTENT} caracteres.`),
}).strict();

const chatSchema = ownerForbidden(z.object({
  messages: z.array(messageSchema)
    .min(1, 'Envía al menos un mensaje.')
    .max(MAX_MESSAGES, `Máximo ${MAX_MESSAGES} mensajes.`)
    .refine((messages) => messages.length === 0 || messages[messages.length - 1].role === 'user', {
      message: 'El último mensaje debe ser de rol user.',
    }),
}).strict());

const validateChatBody = (req, res, next) => {
  const result = chatSchema.safeParse(req.body === undefined ? {} : req.body);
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

module.exports = { chatSchema, validateChatBody, MAX_MESSAGES, MAX_CONTENT };
