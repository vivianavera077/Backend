/**
 * TASK-020 — Verificación de los tres endpoints del agente con un JWT real.
 *
 * Uso (CMD de Windows):
 *   set STYLEMATE_JWT=<token> && node scripts\verify-agent.mjs
 *
 * Pega el token en la variable de entorno STYLEMATE_JWT, NO en este archivo
 * ni en un commit. El token nunca se imprime, se guarda en disco ni se envía
 * a otro destino que no sea la API configurada; tampoco se registran headers.
 *
 * Opcional: SM_API_BASE (por defecto http://127.0.0.1:3000).
 * Salida: 0 = los tres endpoints respondieron 2xx; 1 = falta JWT;
 *         2 = al menos un endpoint falló.
 */

'use strict';

const BASE = (process.env.SM_API_BASE || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const jwt = process.env.STYLEMATE_JWT;

if (!jwt || !jwt.trim()) {
  console.log('Falta STYLEMATE_JWT: define un JWT válido de Supabase Auth antes de ejecutar.');
  console.log('  set STYLEMATE_JWT=<token> && node scripts\\verify-agent.mjs');
  console.log('El token se pega en la variable de entorno; nunca se escribe en este archivo.');
  process.exit(1);
}

// Cuerpos validados contra src/validators/agent.validator.js y agent.controller.js.
const requests = [
  {
    name: 'recommend',
    path: '/api/v1/agent/recommend',
    body: { contexto: { ocasion: 'cita', clima: 'templado' } },
  },
  {
    name: 'feedback',
    path: '/api/v1/agent/feedback',
    body: {
      propuestaId: 'qa-propuesta',
      valoracion: 1,
      contexto: { ocasion: 'cita', clima: 'templado' },
    },
  },
  {
    name: 'reset',
    path: '/api/v1/agent/preferences/reset',
    body: {},
  },
];

/** Representa únicamente la estructura de claves del JSON; nunca sus valores. */
const keysOnly = (value) => {
  if (Array.isArray(value)) {
    return value.length ? `[${value.length}x] ${keysOnly(value[0])}` : '[]';
  }
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).map((key) => {
      const child = keysOnly(value[key]);
      return child ? `${key}(${child})` : key;
    });
    return keys.length ? `{${keys.join(', ')}}` : '{}';
  }
  return '';
};

const verify = async ({ name, path, body }) => {
  try {
    const response = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${jwt}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      console.log(`${name}: HTTP ${response.status} FALLÓ (respuesta no exitosa; cuerpo omitido).`);
      return { name, ok: false };
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      console.log(`${name}: HTTP ${response.status} FALLÓ (cuerpo no es JSON válido).`);
      return { name, ok: false };
    }

    console.log(`${name}: HTTP ${response.status} OK — claves: ${keysOnly(payload)}`);
    return { name, ok: true };
  } catch (error) {
    // No se imprime el objeto de error: podría contener la solicitud completa.
    const code = error && error.cause && error.cause.code;
    console.log(`${name}: HTTP -- FALLÓ — error de conexión con ${path}${code ? ` (${code})` : ''}.`);
    console.log('  Comprueba que la API esté activa y que SM_API_BASE apunte a ella.');
    return { name, ok: false };
  }
};

const results = [];
for (const request of requests) {
  results.push(await verify(request));
}

const summary = Object.fromEntries(results.map(({ name, ok }) => [name, ok ? 'OK' : 'FALLÓ']));
console.log(
  `Resumen: recommend=${summary.recommend} feedback=${summary.feedback} reset=${summary.reset}`,
);

process.exitCode = results.some(({ ok }) => !ok) ? 2 : 0;
