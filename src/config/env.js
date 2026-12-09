require('dotenv').config();

const port = Number.parseInt(process.env.PORT, 10) || 3000;
const nodeEnv = process.env.NODE_ENV || 'development';
const rateLimitWindowMinutes = Number.parseInt(process.env.RATE_LIMIT_WINDOW_MINUTES, 10);
const rateLimitMax = Number.parseInt(process.env.RATE_LIMIT_MAX, 10);

// Límites propios del agente: independientes del login (RATE_LIMIT_*).
const agentRateRecommend = Number.parseInt(process.env.AGENT_RATE_RECOMMEND, 10);
const agentRateFeedback = Number.parseInt(process.env.AGENT_RATE_FEEDBACK, 10);
const agentRateWindowMinutes = Number.parseInt(process.env.AGENT_RATE_WINDOW_MINUTES, 10);
const positiveOrDefault = (value, fallback) =>
  Number.isFinite(value) && value > 0 ? value : fallback;

// TASK-071 / skill nodejs-backend-patterns: CORS por entorno. `*` solo en
// desarrollo o pruebas. En producción, un valor ausente o `*` se resuelve a
// `false`: el middleware `cors` no emite Access-Control-Allow-Origin y el
// navegador bloquea el origen cruzado (fail-closed). Nunca se abre de más.
const resolveCorsOrigin = (value, environment) => {
  const configurado = (value || '').trim();
  if (configurado && configurado !== '*') return configurado;
  return environment === 'production' ? false : '*';
};

module.exports = {
  port,
  nodeEnv,
  supabaseUrl: process.env.SUPABASE_URL || '',
  supabaseAnonKey: process.env.SUPABASE_ANON_KEY || '',
  // TASK-075: se conserva SOLO por compatibilidad de exportación; NO es
  // requerida, ningún servicio la consulta y nunca debe cargarse ni usarse en
  // cliente, logs ni mensajes. La identidad se verifica con el JWT y RLS.
  supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  corsOrigin: resolveCorsOrigin(process.env.CORS_ORIGIN, nodeEnv),
  rateLimit: {
    windowMs:
      Number.isFinite(rateLimitWindowMinutes) && rateLimitWindowMinutes > 0
        ? rateLimitWindowMinutes * 60 * 1000
        : 15 * 60 * 1000,
    max: Number.isFinite(rateLimitMax) && rateLimitMax > 0 ? rateLimitMax : 10,
  },
  agentRate: {
    windowMs: positiveOrDefault(agentRateWindowMinutes, 1) * 60 * 1000,
    recommend: positiveOrDefault(agentRateRecommend, nodeEnv === 'production' ? 20 : 30),
    feedback: positiveOrDefault(agentRateFeedback, nodeEnv === 'production' ? 6 : 10),
  },
  // TASK-156: motor de IA externo opcional (Groq). La clave se lee solo del
  // entorno del backend, nunca se registra ni se devuelve. Sin ella el endpoint
  // responde 503 GROQ_NOT_CONFIGURED y el cliente conserva su motor local.
  groqApiKey: process.env.GROQ_API_KEY || '',
  groqModel: process.env.GROQ_MODEL || 'llama-3.1-8b-instant',
  // TASK-171: respaldo del motor de IA (Google Gemini, HTTP directo). Igual que
  // Groq, la clave se lee solo del entorno del backend y nunca se registra ni se
  // devuelve. Sin GEMINI_API_KEY el respaldo queda desactivado.
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-1.5-flash',
};
