'use strict';

/**
 * TASK-020 / Fase 3 — Controladores del agente.
 * La identidad siempre viene de req.userId (claim `sub` verificado). El JWT
 * se reutiliza para consultar Supabase con RLS; nunca se registra ni se devuelve.
 */

const { isSupabaseConfigured } = require('../config/supabase');
const { createTools, AgentToolError } = require('../agent/tools');
const { createOrchestrator } = require('../agent/orchestrator');
const preferenceModel = require('../agent/preferences.model');

const SERVICE_UNAVAILABLE = 'El servicio de recomendaciones no está disponible en este momento.';

const respondError = (res, error) => {
  const code = error && error.code;
  if (code === 'AGENT_IDENTITY_INVALID') {
    return res.status(401).json({ error: { code, message: 'No se pudo identificar a la usuaria.' } });
  }
  if (code === 'SUPABASE_UNAVAILABLE') {
    return res.status(503).json({ error: { code, message: SERVICE_UNAVAILABLE } });
  }
  if (code === 'AGENT_OUTPUT_INVALID') {
    return res.status(500).json({
      error: { code, message: 'La propuesta no superó la validación de datos reales.' },
    });
  }
  if (code === 'AGENT_PROPOSAL_INVALID') {
    return res.status(409).json({
      error: {
        code,
        message: 'La propuesta ya no es completa ni compatible con tu armario actual. No se ha guardado ni registrado uso.',
      },
    });
  }
  // Nunca se propaga el mensaje original: puede contener URLs, JWT o detalles internos.
  return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'No se pudo completar la solicitud.' } });
};

const extractJwt = (req) => {
  const header = (req && req.headers && req.headers.authorization) || '';
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length).trim() : '';
};

const createAgentController = ({
  configured = isSupabaseConfigured,
  toolsForRequest = ({ jwt, userId }) => createTools({ jwt, userId }),
  orchestratorFactory = (tools) => createOrchestrator({ tools }),
  model = preferenceModel,
} = {}) => {
  const prepare = (req, res) => {
    if (!configured()) {
      respondError(res, new AgentToolError('SUPABASE_UNAVAILABLE', SERVICE_UNAVAILABLE, 503));
      return null;
    }
    return toolsForRequest({ jwt: extractJwt(req), userId: req.userId });
  };

  const recommend = async (req, res) => {
    const tools = prepare(req, res);
    if (!tools) return undefined;
    try {
      const jwt = extractJwt(req);
      const data = await orchestratorFactory(tools).recommend({
        jwt,
        userId: req.userId,
        contexto: (req.body && req.body.contexto) || {},
      });
      return res.status(200).json({ data });
    } catch (error) {
      return respondError(res, error);
    }
  };

  /** TASK-094: revalidación sin escrituras; re-fetch inventario con el mismo JWT. */
  const apply = async (req, res) => {
    const tools = prepare(req, res);
    if (!tools) return undefined;
    try {
      const data = await tools.revalidateProposal({
        propuestaIds: req.body.propuestaIds,
        contexto: req.body.contexto || {},
      });
      return res.status(200).json({ data });
    } catch (error) {
      return respondError(res, error);
    }
  };

  const feedback = async (req, res) => {
    const tools = prepare(req, res);
    if (!tools) return undefined;
    try {
      const { propuestaId, valoracion, contexto } = req.body;
      const actuales = await tools.getPreferences();
      const registro = await tools.recordFeedback({ propuestaId, valoracion, contexto });
      // Si el evento ya estaba registrado, no se aprende dos veces.
      const guardados = registro.duplicado
        ? actuales
        : await tools.setPreferences(
          model.applyFeedback(actuales.pesos, valoracion, contexto),
          actuales.modelo_version,
        );
      // RF-328: enlace best-effort. La trazabilidad es complementaria: si RLS no
      // permite UPDATE en la bitácora, el aprendizaje ya quedó persistido y el
      // error (que puede contener detalles de conexión) nunca se propaga.
      if (registro.guardado && registro.feedbackId && typeof tools.getLatestDecision === 'function') {
        try {
          const decision = await tools.getLatestDecision();
          if (decision && typeof tools.setDecisionFeedback === 'function') {
            await tools.setDecisionFeedback({
              decisionId: decision.decision_id,
              feedbackId: registro.feedbackId,
            });
          }
        } catch (error) {
          void error;
        }
      }
      return res.status(200).json({
        data: {
          registrado: registro.guardado,
          duplicado: registro.duplicado,
          modelo_version: guardados.modelo_version,
          pesos: guardados.pesos,
        },
      });
    } catch (error) {
      return respondError(res, error);
    }
  };

  const reset = async (req, res) => {
    const tools = prepare(req, res);
    if (!tools) return undefined;
    try {
      const resultado = await tools.resetPreferences();
      return res.status(200).json({ data: resultado });
    } catch (error) {
      return respondError(res, error);
    }
  };

  /**
   * RF-326: deshacer la ÚLTIMA valoración de la usuaria. Recalcula desde cero
   * aplicando applyFeedback a todo el historial excepto ese evento; el registro
   * de feedback NO se borra. Nunca se resta un peso "a ciegas".
   */
  const undo = async (req, res) => {
    const tools = prepare(req, res);
    if (!tools) return undefined;
    try {
      const actuales = await tools.getPreferences();
      const historial = await tools.getFeedback(req.userId);
      if (historial.length === 0) {
        return res.status(200).json({
          data: {
            deshecho: false,
            modelo_version: actuales.modelo_version,
            pesos: actuales.pesos,
          },
        });
      }
      const ultimo = historial[0]; // getFeedback ya ordena created_at desc
      let pesos = model.initialWeights();
      for (const evento of historial) {
        if (evento.id === ultimo.id || evento.contexto.deshecho === true) continue;
        pesos = model.applyFeedback(pesos, evento.valoracion, evento.contexto);
      }
      const guardados = await tools.setPreferences(pesos, actuales.modelo_version);
      return res.status(200).json({
        data: {
          deshecho: true,
          feedback_id: ultimo.id,
          modelo_version: guardados.modelo_version,
          pesos: guardados.pesos,
        },
      });
    } catch (error) {
      return respondError(res, error);
    }
  };

  /** RF-328 retención: borrado explícito de las decisiones propias, sin otras tablas. */
  const clearDecisions = async (req, res) => {
    const tools = prepare(req, res);
    if (!tools) return undefined;
    try {
      const resultado = await tools.deleteDecisions(req.userId);
      return res.status(200).json({ data: resultado });
    } catch (error) {
      return respondError(res, error);
    }
  };

  return { recommend, apply, feedback, reset, undo, clearDecisions };
};

const defaultController = createAgentController();

module.exports = {
  createAgentController,
  defaultController,
  recommend: defaultController.recommend,
  apply: defaultController.apply,
  feedback: defaultController.feedback,
  reset: defaultController.reset,
  undo: defaultController.undo,
  clearDecisions: defaultController.clearDecisions,
  extractJwt,
  respondError,
};
