const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const authRoutes = require('./routes/auth.routes');
const colorRoutes = require('./routes/color.routes');
const agentRoutes = require('./routes/agent.routes');
const historyRoutes = require('./routes/history.routes');
const statsRoutes = require('./routes/stats.routes');
const makeupRoutes = require('./routes/makeup.routes');
const adminRoutes = require('./routes/admin.routes');
const generateOutfitRoutes = require('./routes/generateOutfit.routes');
const chatRoutes = require('./routes/chat.routes');
const errorHandler = require('./middlewares/errorHandler');
const env = require('./config/env');

const app = express();

app.use(helmet());
// TASK-071: en producción `env.corsOrigin === false` no emite ACAO (fail-closed).
// Avisar para que la configuración se corrija en el proveedor, sin exponer secretos.
if (env.nodeEnv === 'production' && env.corsOrigin === false) {
  console.warn('[StyleMate API] CORS_ORIGIN no definido o "*" en producción: origen cruzado bloqueado. Definir un origen HTTPS explícito.');
}
app.use(cors({ origin: env.corsOrigin }));

// La ruta de color lleva sus propios parseadores (hasta 10 MB) y debe ir
// antes del límite global de 16 kb; el resto de rutas conserva ese límite.
app.use('/api/v1/garments', colorRoutes);

// TASK-156: el router de outfits trae su propio parser acotado (400
// INVALID_BODY si el JSON es inválido o excede 16 kb), por eso también va antes
// del límite global. El alias sin /v1 se solicitó explícitamente.
app.use('/api/v1/generate-outfit', generateOutfitRoutes);
app.use('/api/generate-outfit', generateOutfitRoutes);

// TASK-169: chat del asistente de estilo. Igual que outfits, el router trae su
// propio parser acotado (400 INVALID_BODY) y se monta antes del límite global.
// El alias sin /v1 se mantiene por el contrato TASK-169-CHAT.
app.use('/api/v1/chat', chatRoutes);
app.use('/api/chat', chatRoutes);

app.use(express.json({ limit: '16kb' }));

app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/agent', agentRoutes);
app.use('/api/v1/history', historyRoutes);
app.use('/api/v1/stats', statsRoutes);
// TASK-090: inventario de maquillaje propio; JWT verificado en cada ruta.
app.use('/api/v1/makeup', makeupRoutes);

// TASK-122: API administrativa. Cada ruta exige JWT, cuenta activa y
// membresía administrativa vigente; el actor nunca se toma del navegador.
app.use('/api/v1/admin', adminRoutes);

// TASK-066 / DERCAS §10.1: diagnóstico público para probar la URL configurada
// desde Android. Sin JWT, sin datos de cuenta, secretos ni versión interna.
app.get('/api/v1/health', (req, res) => {
  return res.status(200).json({ status: 'ok', servicio: 'StyleMate' });
});

app.use('/api/v1', (req, res) => {
  return res.status(404).json({ error: { code: 'ROUTE_NOT_FOUND', message: 'No existe el endpoint solicitado.' } });
});

app.use(errorHandler);

module.exports = app;
