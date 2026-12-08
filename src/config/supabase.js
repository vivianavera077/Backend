const { createClient } = require('@supabase/supabase-js');
const env = require('./env');

const CLIENT_OPTIONS = {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
};

let cachedClient = null;

/**
 * Marca si existen las variables mínimas de Supabase. Se evalúa en cada llamada
 * para que las pruebas puedan arrancar sin credenciales ni red.
 */
const isSupabaseConfigured = () => Boolean(env.supabaseUrl && env.supabaseAnonKey);

/**
 * Devuelve el cliente de Supabase sólo cuando hay configuración válida.
 * Con variables ausentes devuelve `null` y el llamador responde un error
 * controlado (503), en lugar de abortar el proceso al importar el módulo.
 */
const getSupabaseClient = () => {
  if (!isSupabaseConfigured()) return null;
  if (!cachedClient) {
    cachedClient = createClient(env.supabaseUrl, env.supabaseAnonKey, CLIENT_OPTIONS);
  }
  return cachedClient;
};

/**
 * TASK-122: cliente por petición que reenvía el JWT de la persona para que
 * RLS aplique con `auth.uid()`. Se usa para leer el estado de cuenta y la
 * membresía administrativa propias; nunca con `service_role`.
 * Devuelve `null` si falta configuración o token: el llamador falla cerrado.
 */
const createSupabaseClientForToken = (accessToken) => {
  const token = typeof accessToken === 'string' ? accessToken.trim() : '';
  if (!isSupabaseConfigured() || !token) return null;
  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    ...CLIENT_OPTIONS,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
};

module.exports = { getSupabaseClient, isSupabaseConfigured, createSupabaseClientForToken };
