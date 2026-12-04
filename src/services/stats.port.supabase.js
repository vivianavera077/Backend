'use strict';

/**
 * TASK-060 — puerto Supabase de estadísticas.
 *
 * Reutiliza íntegramente `createHistoryPort`: M7 NO crea un segundo sistema de
 * eventos ni una segunda lectura de `outfit_usage_events`. El adaptador ya
 * expone `listUsageEvents`, `listSavedOutfits`, `listPlans`, `listGarments` y
 * `getProfile`, todos con `user_id = owner` derivado del JWT verificado y con
 * el cliente `Bearer <jwt>` para que RLS aplique. Nunca service_role.
 */

const { createHistoryPort } = require('./history.port.supabase');

const createStatsPort = (opciones = {}) => createHistoryPort(opciones);

module.exports = { createStatsPort };
