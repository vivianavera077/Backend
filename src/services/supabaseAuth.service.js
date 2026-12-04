const { getSupabaseClient } = require('../config/supabase');

const DUPLICATE_USER_CODE = 'user_already_exists';

const AUTH_UNAVAILABLE_ERROR = Object.freeze({
  code: 'AUTH_UNAVAILABLE',
  message: 'El servicio de cuentas no está disponible en este momento. Inténtalo más tarde.',
});

const TOKEN_INVALID_ERROR = Object.freeze({
  code: 'TOKEN_INVALID',
  message: 'La sesión no es válida.',
});

function extractErrorCode(error) {
  const candidate = error ? (error.code || error.error_code) : undefined;
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : 'auth_error';
}

function registrationFailed() {
  return {
    ok: false,
    error: {
      code: 'REGISTRATION_FAILED',
      message: 'No se pudo crear la cuenta. Inténtalo más tarde.',
    },
  };
}

async function signUp({ email, password, nombre }) {
  const supabase = getSupabaseClient();
  if (!supabase) return { ok: false, error: { ...AUTH_UNAVAILABLE_ERROR } };

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { data: { nombre: nombre || null } },
  });

  if (error) {
    const code = extractErrorCode(error);
    if (code === DUPLICATE_USER_CODE) {
      return {
        ok: false,
        error: {
          code: 'EMAIL_TAKEN',
          message: 'No es posible crear la cuenta en este momento. Inténtalo más tarde.',
        },
      };
    }
    return registrationFailed();
  }

  const user = data ? data.user : null;
  if (!user) return registrationFailed();

  return { ok: true, data: { user } };
}

async function signInWithPassword({ email, password }) {
  const supabase = getSupabaseClient();
  if (!supabase) return { ok: false, error: { ...AUTH_UNAVAILABLE_ERROR } };

  const { data, error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    return { ok: false, error: { code: 'INVALID_CREDENTIALS', message: 'Correo o contraseña incorrectos.' } };
  }

  const session = data ? data.session : null;
  if (!session || !session.access_token) {
    return { ok: false, error: { code: 'SESSION_FAILED', message: 'No se pudo iniciar la sesión. Inténtalo más tarde.' } };
  }

  return { ok: true, session, user: data.user };
}

async function getUser(accessToken) {
  const supabase = getSupabaseClient();
  if (!supabase) return { ok: false, error: { ...AUTH_UNAVAILABLE_ERROR } };

  const { data, error } = await supabase.auth.getUser(accessToken);
  const user = !error && data ? data.user : null;
  if (!user) return { ok: false, error: { ...TOKEN_INVALID_ERROR } };
  return { ok: true, user };
}

module.exports = { signUp, signInWithPassword, getUser };
