'use strict';

/**
 * TASK-122 / RN-26 — autorización administrativa vigente.
 *
 * Se ejecuta SIEMPRE después de `requireSupabaseJwt` (JWT verificado y cuenta
 * activa). Aquí se comprueba la membresía administrativa actual en cada
 * petición, sin caché: una revocación bloquea aunque el JWT siga vigente.
 *
 * La membresía se lee con el JWT de la persona (RLS: solo su propia fila).
 * Las funciones SQL de escritura vuelven a comprobar cuenta + membresía con
 * `auth.uid()`: el navegador nunca aporta el rol.
 */

const { createSupabaseClientForToken } = require('../config/supabase');

const ADMIN_ACCESS_DENIED_ERROR = Object.freeze({
  code: 'ADMIN_ACCESS_DENIED',
  message: 'No tienes autorización administrativa vigente.',
});

const AUTH_UNAVAILABLE_ERROR = Object.freeze({
  code: 'AUTH_UNAVAILABLE',
  message: 'El servicio de cuentas no está disponible en este momento. Inténtalo más tarde.',
});

const extractJwt = (req) => {
  const cabecera = (req && req.headers && req.headers.authorization) || '';
  return cabecera.startsWith('Bearer ') ? cabecera.slice('Bearer '.length).trim() : '';
};

/** Devuelve `activo`, `revocado` o `null` si no existe membresía. */
const crearCargarMembresia = ({ clientFactory = createSupabaseClientForToken } = {}) =>
  async ({ jwt, userId }) => {
    // Defensa en profundidad: se filtra por el user_id ya verificado ADEMÁS de
    // RLS; nunca se depende de una sola capa. Sin identidad se falla cerrado.
    const identidad = typeof userId === 'string' ? userId.trim() : '';
    if (!identidad) throw new Error('Identidad no disponible para comprobar la membresía.');
    const cliente = clientFactory(jwt);
    if (!cliente) throw new Error('Supabase no configurado para comprobar la membresía.');
    const { data, error } = await cliente
      .from('admin_memberships')
      .select('estado')
      .eq('user_id', identidad)
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data ? data.estado : null;
  };

const cargarMembresia = crearCargarMembresia();

const createRequireAdmin = ({ cargarMembresiaAdmin = cargarMembresia } = {}) => async (req, res, next) => {
  try {
    const estado = await cargarMembresiaAdmin({ userId: req.userId, jwt: extractJwt(req) });
    if (estado !== 'activo') {
      return res.status(403).json({ error: { ...ADMIN_ACCESS_DENIED_ERROR } });
    }
    req.adminMembership = { estado };
    return next();
  } catch (error) {
    // Fallo cerrado: no se puede confirmar la membresía, no se autoriza.
    return res.status(503).json({ error: { ...AUTH_UNAVAILABLE_ERROR } });
  }
};

const requireAdmin = createRequireAdmin();

module.exports = {
  requireAdmin,
  createRequireAdmin,
  crearCargarMembresia,
  cargarMembresia,
  extractJwt,
  ADMIN_ACCESS_DENIED_ERROR,
};
