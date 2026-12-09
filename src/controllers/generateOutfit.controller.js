'use strict';

/**
 * TASK-156: controlador de POST /api/v1/generate-outfit (y alias /api).
 * La identidad siempre viene de `req.userId`, fijado por el JWT verificado.
 * Nunca se propaga el mensaje original de un error inesperado: puede contener
 * URL, JWT o detalles de conexión.
 */

const {
  createGenerateOutfitService,
  GenerateOutfitError,
} = require('../services/generateOutfit.service');

const MENSAJES = Object.freeze({
  GROQ_NOT_CONFIGURED: 'El motor de IA no está configurado.',
  GROQ_ERROR: 'El motor de IA no respondió. Inténtalo de nuevo.',
  INVALID_AI_RESPONSE: 'El motor de IA no devolvió combinaciones válidas.',
  NO_GARMENTS: 'No tienes prendas disponibles para generar outfits.',
  INVALID_TOKEN: 'No se pudo identificar a la usuaria.',
  INTERNAL_ERROR: 'No se pudo completar la solicitud.',
});

const ESTADOS = Object.freeze({
  GROQ_NOT_CONFIGURED: 503,
  GROQ_ERROR: 502,
  INVALID_AI_RESPONSE: 502,
  NO_GARMENTS: 404,
  INVALID_TOKEN: 401,
  INTERNAL_ERROR: 500,
});

const extractJwt = (req) => {
  const header = (req && req.headers && req.headers.authorization) || '';
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
};

const createGenerateOutfitController = ({ service = createGenerateOutfitService() } = {}) => {
  const generate = async (req, res) => {
    try {
      const resultado = await service.generate({
        jwt: extractJwt(req),
        userId: req.userId,
        body: req.body || {},
      });
      return res.status(200).json(resultado);
    } catch (error) {
      const conocida = error instanceof GenerateOutfitError;
      const code = conocida ? error.code : 'INTERNAL_ERROR';
      const status = conocida ? (ESTADOS[code] || error.status || 500) : 500;
      const message = MENSAJES[code] || MENSAJES.INTERNAL_ERROR;
      return res.status(status).json({ error: { code, message } });
    }
  };

  return { generate };
};

const defaultController = createGenerateOutfitController();

module.exports = {
  createGenerateOutfitController,
  defaultController,
  generate: defaultController.generate,
  extractJwt,
  MENSAJES,
  ESTADOS,
};
