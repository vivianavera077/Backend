/**
 * Fija un entorno determinista para las pruebas: sin credenciales de Supabase
 * y sin archivo `.env`. Debe requerirse ANTES de `src/app`, porque `config/env`
 * lee `process.env` una sola vez al importarse.
 *
 * `dotenv` no sobrescribe claves ya definidas, así que un `.env` real en la
 * máquina no podrá reactivar llamadas de red durante las pruebas.
 */
process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = '';
process.env.SUPABASE_ANON_KEY = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.CORS_ORIGIN = 'http://localhost:8080';
process.env.RATE_LIMIT_WINDOW_MINUTES = '15';
process.env.RATE_LIMIT_MAX = '10';
