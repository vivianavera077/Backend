const authService = require('../services/supabaseAuth.service');

const statusForRegisterError = (code) => {
  if (code === 'EMAIL_TAKEN') return 409;
  if (code === 'AUTH_UNAVAILABLE') return 503;
  return 500;
};

const statusForLoginError = (code) => {
  if (code === 'INVALID_CREDENTIALS') return 401;
  if (code === 'AUTH_UNAVAILABLE') return 503;
  return 500;
};

const register = async (req, res, next) => {
  try {
    const result = await authService.signUp(req.body);
    if (!result.ok) {
      return res.status(statusForRegisterError(result.error.code)).json({ error: result.error });
    }
    const user = result.data.user;
    return res.status(201).json({
      data: {
        user: {
          id: user.id,
          email: user.email,
          user_metadata: user.user_metadata,
          email_confirmed_at: user.email_confirmed_at,
        },
      },
    });
  } catch (error) {
    return next(error);
  }
};

const login = async (req, res, next) => {
  try {
    const result = await authService.signInWithPassword(req.body);
    if (!result.ok) {
      return res.status(statusForLoginError(result.error.code)).json({ error: result.error });
    }
    const session = result.session;
    const user = result.user;
    return res.status(200).json({
      data: {
        session: { access_token: session.access_token, refresh_token: session.refresh_token },
        user: { id: user.id, email: user.email },
      },
    });
  } catch (error) {
    return next(error);
  }
};

module.exports = { register, login };
