const { Router, raw, json } = require('express');
const { requireSupabaseJwt } = require('../middlewares/authJwt');
const {
  nullColorResult,
  detectDominantColor,
} = require('../controllers/color.controller');

const router = Router();

/**
 * Parseadores propios: el límite global de express.json es 16 kb, insuficiente
 * para una foto de hasta 10 MB. Se montan antes de ese límite en app.js.
 */
const bodyParsers = [
  raw({ type: 'application/octet-stream', limit: '12mb' }),
  json({ type: 'application/json', limit: '14mb' }),
];

router.post('/dominant-color', ...bodyParsers, requireSupabaseJwt, detectDominantColor);

// Un body malformado o excesivo también degrada a null, nunca a 4xx (salvo 401 del JWT).
router.use((err, req, res, next) => {
  if (err && (err.type === 'entity.too.large' || err.type === 'entity.parse.failed')) {
    return res.status(200).json({ data: nullColorResult() });
  }
  return next(err);
});

module.exports = router;
module.exports.bodyParsers = bodyParsers;
