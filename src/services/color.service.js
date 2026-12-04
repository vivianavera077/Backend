const { Vibrant } = require('node-vibrant/node');

/**
 * TASK-009 / Fase 5 — Detección de color dominante (RF-208).
 *
 * Analiza los bytes de una foto en memoria, sin Storage, sin service_role y sin
 * persistencia. Nunca confía en un user_id del cliente: la autorización la hace
 * el middleware JWT antes de llegar aquí.
 */

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB sobre los bytes decodificados
const MAX_DIMENSION = 200; // limita el coste de decode/quantización
const DETECTION_TIMEOUT_MS = 8000; // Jimp 0.22 nunca resuelve con ciertas imágenes corruptas
const MAX_RGB_DISTANCE = Math.sqrt(3 * 255 * 255);

/** Paleta canónica de 11 colores (IDs y nombres legibles de ProfilePreferenceCatalog). */
const PALETTE = Object.freeze([
  Object.freeze({ id: 'negro', nombre: 'Negro', hex: '#212121' }),
  Object.freeze({ id: 'blanco', nombre: 'Blanco', hex: '#FFFFFF' }),
  Object.freeze({ id: 'gris', nombre: 'Gris', hex: '#9E9E9E' }),
  Object.freeze({ id: 'azul', nombre: 'Azul', hex: '#1976D2' }),
  Object.freeze({ id: 'rojo', nombre: 'Rojo', hex: '#C62828' }),
  Object.freeze({ id: 'verde', nombre: 'Verde', hex: '#2E7D32' }),
  Object.freeze({ id: 'amarillo', nombre: 'Amarillo', hex: '#F9A825' }),
  Object.freeze({ id: 'rosa', nombre: 'Rosa', hex: '#EC407A' }),
  Object.freeze({ id: 'morado', nombre: 'Morado', hex: '#8B5CF6' }),
  Object.freeze({ id: 'beige', nombre: 'Beige', hex: '#D7C4A3' }),
  Object.freeze({ id: 'cafe', nombre: 'Café', hex: '#6D4C41' }),
]);

const hexToRgb = (hex) => {
  if (typeof hex !== 'string') return null;
  const match = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) return null;
  const value = parseInt(match[1], 16);
  return { r: (value >> 16) & 255, g: (value >> 8) & 255, b: value & 255 };
};

const toRgb = (input) => {
  if (typeof input === 'string') return hexToRgb(input);
  if (input && Number.isInteger(input.r) && Number.isInteger(input.g) && Number.isInteger(input.b)) {
    return { r: input.r, g: input.g, b: input.b };
  }
  return null;
};

const distance = (a, b) => Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);

/** Magic bytes: JPG `FF D8 FF` o PNG `89 50 4E 47 0D 0A 1A 0A`. */
const isValidImageBytes = (buffer) => {
  if (!buffer || buffer.length < 8) return false;
  const jpg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const png =
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47 &&
    buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a;
  return jpg || png;
};

/**
 * Comprobación estructural mínima para no entregar a Jimp un archivo truncado:
 * @jimp/core 0.22 deja una promesa pendiente (sin llamar al callback) cuando
 * file-type falla, por lo que un PNG/JPG corrupto puede colgar el endpoint.
 */
const hasImageIntegrity = (buffer) => {
  if (!isValidImageBytes(buffer)) return false;
  const isJpg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (isJpg) {
    return buffer.length >= 4 && buffer[buffer.length - 2] === 0xff && buffer[buffer.length - 1] === 0xd9;
  }
  if (buffer.length < 24) return false;
  const ihdr = buffer.subarray(12, 16).toString('latin1');
  const iend = buffer.subarray(buffer.length - 8, buffer.length - 4).toString('latin1');
  return ihdr === 'IHDR' && iend === 'IEND';
};

const isWithinSizeLimit = (buffer) => Boolean(buffer) && buffer.length <= MAX_IMAGE_BYTES;

/** Nunca deja colgar la petición; ante timeout o rechazo devuelve null. */
const withTimeout = (promise, ms) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(null), ms);
  Promise.resolve(promise).then(
    (value) => { clearTimeout(timer); resolve(value); },
    () => { clearTimeout(timer); resolve(null); },
  );
});

/** Normaliza un RGB (o hex) al color más cercano de la paleta de 11. */
const nearestColor = (input) => {
  const rgb = toRgb(input);
  if (!rgb) return null;

  let best = null;
  let bestDistance = Infinity;
  for (const color of PALETTE) {
    const candidate = distance(rgb, hexToRgb(color.hex));
    if (candidate < bestDistance) {
      bestDistance = candidate;
      best = color;
    }
  }
  if (!best) return null;

  const confianza = Math.max(0, Math.min(1, 1 - bestDistance / MAX_RGB_DISTANCE));
  return { color: best, confianza: Math.round(confianza * 1000) / 1000 };
};

/** Helper de normalización usado por corrección manual / pruebas. */
const mapRgbToPalette = (input) => {
  const result = nearestColor(input);
  return result ? result.color : null;
};

/** Elige el swatch con mayor población entre todas las variantes de Vibrant. */
const pickSwatch = (palette) => {
  if (!palette) return null;
  const swatches = ['Vibrant', 'DarkVibrant', 'LightVibrant', 'Muted', 'DarkMuted', 'LightMuted']
    .map((key) => palette[key])
    .filter((swatch) => swatch && typeof swatch.hex === 'string' && swatch.hex);
  if (swatches.length === 0) return null;
  return swatches.reduce((best, swatch) => (swatch.population > best.population ? swatch : best));
};

/**
 * @param {Buffer|Uint8Array} bytes bytes de la imagen ya decodificados por el controlador.
 * @returns {Promise<{color_id:string,color_nombre:string,hex_origen:string,confianza:number}|null>}
 *          null ante cualquier fallo: la app debe degradar a corrección manual.
 */
const detectDominantColor = async (bytes) => {
  try {
    if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) return null;
    const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    if (!hasImageIntegrity(buffer) || !isWithinSizeLimit(buffer)) return null;

    const builder = Vibrant.from(buffer);
    if (typeof builder.maxDimension === 'function') builder.maxDimension(MAX_DIMENSION);
    const palette = await withTimeout(builder.getPalette(), DETECTION_TIMEOUT_MS);

    const swatch = pickSwatch(palette);
    if (!swatch) return null;
    const nearest = nearestColor(swatch.hex);
    if (!nearest) return null;

    return {
      color_id: nearest.color.id,
      color_nombre: nearest.color.nombre,
      hex_origen: swatch.hex.toLowerCase(),
      confianza: nearest.confianza,
    };
  } catch (error) {
    return null;
  }
};

module.exports = {
  MAX_IMAGE_BYTES,
  PALETTE,
  hexToRgb,
  isValidImageBytes,
  hasImageIntegrity,
  isWithinSizeLimit,
  nearestColor,
  mapRgbToPalette,
  pickSwatch,
  detectDominantColor,
};
