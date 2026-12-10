'use strict';

/**
 * TASK-169: controlador de POST /api/v1/chat (y alias /api/chat).
 *
 * La identidad la fija el middleware del JWT (`req.userId`) y el token se toma
 * solo del encabezado `Authorization` verificado. TASK-172: ambos se pasan al
 * servicio porque, si el mensaje pide un outfit, este reutiliza el motor de
 * outfits con el JWT y el usuario reales; nunca se acepta un `userId` del
 * cuerpo. Nunca se propaga el mensaje original de un error inesperado: puede
 * contener URL, JWT o detalles de conexión.
 */

const { createChatService, ChatError } = require('../services/chat.service');

const MENSAJES = Object.freeze({
  INVALID_BODY: 'Los datos enviados no son válidos.',
  GROQ_NOT_CONFIGURED: 'El motor de IA no está configurado.',
  GROQ_ERROR: 'El motor de IA no respondió. Inténtalo de nuevo.',
  INTERNAL_ERROR: 'No se pudo completar la solicitud.',
});

const ESTADOS = Object.freeze({
  INVALID_BODY: 400,
  GROQ_NOT_CONFIGURED: 503,
  GROQ_ERROR: 502,
  INTERNAL_ERROR: 500,
});

/** Solo el token del encabezado; nunca se registra ni se devuelve. */
const extractJwt = (req) => {
  const header = (req && req.headers && req.headers.authorization) || '';
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
};

const createChatController = ({ service = createChatService() } = {}) => {
  const reply = async (req, res) => {
    try {
      const resultado = await service.reply({
        messages: req.body && req.body.messages,
        jwt: extractJwt(req),
        userId: req.userId,
      });
      return res.status(200).json(resultado);
    } catch (error) {
      const conocida = error instanceof ChatError;
      const code = conocida ? error.code : 'INTERNAL_ERROR';
      const status = conocida ? (ESTADOS[code] || error.status || 500) : 500;
      const message = MENSAJES[code] || MENSAJES.INTERNAL_ERROR;
      return res.status(status).json({ error: { code, message } });
    }
  };

  return { reply };
};

const defaultController = createChatController();

module.exports = {
  createChatController,
  defaultController,
  reply: defaultController.reply,
  extractJwt,
  MENSAJES,
  ESTADOS,
};
