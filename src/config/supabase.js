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

module.exports = { getSupabaseClient, isSupabaseConfigured };
