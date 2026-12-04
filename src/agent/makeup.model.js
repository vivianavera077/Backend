'use strict';

/**
 * TASK-050 / Módulo 5 — motor DETERMINISTA de recomendación de maquillaje
 * (RF-501…RF-507, contrato v3 `docs/contratos/TASK-048-M5-MAQUILLAJE.md`).
 *
 * Reglas de oro:
 *  - Solo se activa si `contexto.incluirMaquillaje === true`. Ausente o false
 *    devuelve `null` y el llamador no añade ninguna clave a la respuesta.
 *  - Nunca recibe identidad, foto, cámara ni dato biométrico. El tono de piel
 *    llega como texto opcional leído del perfil con el JWT (nunca del cliente).
 *  - Catálogo cerrado de familias cromáticas; sin marcas, compras ni consejo
 *    médico. Los colores son muestras representativas en hexadecimal #RRGGBB.
 *  - Sin azar: la misma entrada produce exactamente el mismo objeto. Las
 *    decisiones se documentan en las tablas y funciones de abajo.
 *
 * Este módulo NO toca inventario, reglas duras, disponibilidad, propiedad,
 * ancla, ranking ni puntuaciones del agente de outfits.
 */

const { normalizeToken } = require('./preferences.model');
const {
  CATEGORIAS_SET,
  HEX_COLOR: HEX_COLOR_PRODUCTO,
  LIMITES,
} = require('../services/makeup.constants');

/** TASK-090: tope de productos propios devueltos; sin impacto en el catálogo M5. */
const MAX_PRODUCTOS_PROPIOS = 12;

/** Versión de las reglas de maquillaje, independiente de REGLA_VERSION del outfit. */
const REGLAS_VERSION = 1;

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

/** Familias cromáticas permitidas. `mixta` no es una familia de salida. */
const FAMILIAS = Object.freeze(['neutra', 'cálida', 'fría', 'intensa']);

/**
 * Colores profundos/vivos citados en el contrato §3 (rojo, vino, ciruela,
 * morado, azul marino, negro) más sinónimos normalizados ya usados en el
 * catálogo de prendas. El negro manda aquí porque el contrato lo incluye.
 */
const COLORES_INTENSOS = new Set([
  'rojo', 'rojo-intenso', 'vino', 'vino-tinto', 'burdeos', 'ciruela', 'morado',
  'violeta', 'fucsia', 'magenta', 'berenjena', 'azul-marino', 'marino', 'negro',
]);
/** Cálidos no neutros: desplazan la familia hacia tonos cálidos del catálogo. */
const COLORES_CALIDOS = new Set([
  'camel', 'mostaza', 'coral', 'terracota', 'marron', 'cafe', 'dorado', 'oro',
  'naranja', 'salmon', 'canela', 'tostado', 'olivo', 'verde-oliva',
]);
/** Fríos no intensos: desplazan la familia hacia tonos fríos del catálogo. */
const COLORES_FRIOS = new Set([
  'azul', 'celeste', 'gris-azulado', 'plateado', 'lila', 'rosa', 'rosado',
  'verde', 'verde-menta', 'menta', 'turquesa', 'cyan', 'frio',
]);
/** Neutros: conservan la familia neutra del catálogo. */
const COLORES_NEUTROS = new Set([
  'blanco', 'gris', 'gris-claro', 'gris-oscuro', 'beige', 'nude', 'crema',
  'crudo', 'marfil',
]);

/**
 * Tono declarado → ÚNICA familia que puede matizar el catálogo. No clasifica
 * belleza: solo elige entre las muestras ya aprobadas. Cualquier otro valor
 * (incluido `prefiero-no-indicarlo`) equivale a ausencia → recomendación general.
 */
const TONO_A_FAMILIA = Object.freeze({
  claro: 'fría', clara: 'fría',
  medio: 'cálida', media: 'cálida',
  moreno: 'cálida', morena: 'cálida', trigueno: 'cálida', trigueña: 'cálida',
  oscuro: 'intensa', oscura: 'intensa',
});
const SIN_TONO = new Set(['', 'prefiero-no-indicarlo', 'prefiero-no-decirlo', 'no-indicarlo']);

/** Etiquetas legibles SOLO para valores del catálogo 6.1 / RF-207 y alias documentados. */
const OCASION_LABELS = Object.freeze({
  universidad: 'la universidad',
  trabajo: 'el trabajo',
  cita: 'una cita',
  fiesta: 'una fiesta',
  'evento-formal': 'un evento formal',
  'salida-casual': 'una salida casual',
  diario: 'el día a día',
  deporte: 'hacer deporte',
  lluvia: 'un día de lluvia',
});
const ESTILO_LABELS = Object.freeze({
  casual: 'casual', formal: 'formal', deportivo: 'deportivo',
});

/**
 * Tablas de decisión (enteros y medios puntos, sin azar).
 * Look natural: universidad / salida casual / estilo deportivo / claros y neutros.
 * Look elegante: trabajo / evento formal / cita / estilo formal / neutros cálidos sobrios.
 * Look de noche: fiesta, o evento formal/cita con estilo formal, y colores profundos/vivos.
 * El desempate fijo favorece `natural`, después `elegante`, después `noche`.
 */
const ORDEN_DESEMPATE = Object.freeze(['natural', 'elegante', 'noche']);
const PUNTAJE_OCASION = Object.freeze({
  natural: { universidad: 3, 'salida-casual': 3, diario: 3, deporte: 3, lluvia: 2 },
  elegante: { trabajo: 3, 'evento-formal': 2, cita: 2 },
  noche: { fiesta: 3, 'evento-formal': 2, cita: 2 },
});
const PUNTAJE_ESTILO = Object.freeze({
  natural: { deportivo: 3, casual: 1 },
  elegante: { formal: 3, casual: 1 },
  noche: { formal: 2 },
});
const PUNTAJE_COLOR = Object.freeze({
  intensa: { natural: 0, elegante: 0.5, noche: 2.5 },
  cálida: { natural: 1, elegante: 1.5, noche: 0 },
  fría: { natural: 1, elegante: 1, noche: 1 },
  neutra: { natural: 2, elegante: 1, noche: 0 },
});
const MOTIVO_LOOK = Object.freeze({
  natural: 'por eso elegimos muestras suaves y neutras que acompañan sin destacar.',
  elegante: 'por eso elegimos muestras sobrias y equilibradas.',
  noche: 'por eso elegimos muestras profundas e intensas.',
});

/**
 * Catálogo cerrado. `familias` indica en qué contextos cromáticos puede usarse
 * cada muestra; todas las listas tienen al menos una muestra `neutra` como
 * respaldo, así que siempre hay ≥1 labial y ≥1 sombra por look.
 * Nombres = familias de color, NO marcas ni productos.
 */
const CATALOGO = Object.freeze({
  natural: Object.freeze({
    id: 'natural',
    nombre: 'Natural',
    consejo: 'Una orientación sencilla acompaña tu día sin robar protagonismo al outfit. Puedes omitirlo sin afectar tu outfit.',
    labiales: Object.freeze([
      { nombre: 'Nude', color: '#D9A38B', familias: ['neutra', 'cálida'], explicacion: 'Un nude discreto sigue la línea neutra de la propuesta.' },
      { nombre: 'Rosa suave', color: '#D98FA0', familias: ['fría'], explicacion: 'Un rosa suave aporta un matiz fresco sin intensificar el look.' },
      { nombre: 'Coral claro', color: '#E7A07E', familias: ['cálida'], explicacion: 'Un coral claro acompaña los tonos cálidos de la propuesta.' },
    ]),
    sombras: Object.freeze([
      { nombre: 'Beige', color: '#D7C4A3', familias: ['neutra', 'cálida'] },
      { nombre: 'Lavanda suave', color: '#B9A7C4', familias: ['fría'] },
      { nombre: 'Miel clara', color: '#C9A36B', familias: ['cálida'] },
    ]),
  }),
  elegante: Object.freeze({
    id: 'elegante',
    nombre: 'Elegante',
    consejo: 'Una orientación equilibrada suma orden a tu conjunto. Puedes omitirlo sin afectar tu outfit.',
    labiales: Object.freeze([
      { nombre: 'Nude sobrio', color: '#C48F7B', familias: ['neutra', 'cálida'], explicacion: 'Un nude sobrio mantiene la propuesta equilibrada.' },
      { nombre: 'Rosa empolvado', color: '#C98C96', familias: ['fría'], explicacion: 'Un rosa empolvado suaviza los tonos fríos de la propuesta.' },
      { nombre: 'Terracota', color: '#B96F4E', familias: ['cálida'], explicacion: 'Un terracota discreto acompaña la familia cálida de la propuesta.' },
    ]),
    sombras: Object.freeze([
      { nombre: 'Topo', color: '#A89582', familias: ['neutra', 'cálida'] },
      { nombre: 'Gris perla', color: '#B7B9C4', familias: ['fría'] },
      { nombre: 'Canela', color: '#A97654', familias: ['cálida'] },
    ]),
  }),
  noche: Object.freeze({
    id: 'noche',
    nombre: 'De noche',
    consejo: 'Una orientación intensa refuerza el carácter del conjunto. Puedes omitirlo sin afectar tu outfit.',
    labiales: Object.freeze([
      { nombre: 'Vino', color: '#8E2F45', familias: ['intensa'], explicacion: 'Un vino acompaña los tonos profundos de la propuesta.' },
      { nombre: 'Ciruela', color: '#7A3557', familias: ['intensa', 'fría'], explicacion: 'Una ciruela matiza la familia intensa de la propuesta.' },
      { nombre: 'Nude profundo', color: '#9B6A5E', familias: ['neutra', 'cálida'], explicacion: 'Un nude profundo es la opción neutra del look de noche.' },
    ]),
    sombras: Object.freeze([
      { nombre: 'Marrón ahumado', color: '#6E4B3A', familias: ['intensa', 'cálida'] },
      { nombre: 'Morado suave', color: '#7C5C86', familias: ['intensa', 'fría'] },
      { nombre: 'Gris oscuro', color: '#5E5E66', familias: ['neutra'] },
    ]),
  }),
});

const tokensUnicos = (valor, max = 6) => {
  const lista = Array.isArray(valor) ? valor : [valor];
  return [...new Set(lista.map(normalizeToken).filter(Boolean))].slice(0, max);
};

/** Tokens de ocasión/estilo: el arreglo v2 prevalece, como en el motor del outfit. */
const tokensContexto = (contexto, singular, plural) => {
  const delPlural = tokensUnicos(contexto[plural]);
  return delPlural.length > 0 ? delPlural : tokensUnicos(contexto[singular]);
};

/** Familia de CADA color; `mixta` se usa solo para marcar ausencia de dominante. */
const familiaDeToken = (token) => {
  if (COLORES_INTENSOS.has(token)) return 'intensa';
  if (COLORES_CALIDOS.has(token)) return 'cálida';
  if (COLORES_FRIOS.has(token)) return 'fría';
  if (COLORES_NEUTROS.has(token)) return 'neutra';
  return ''; // color real fuera del catálogo: no se inventa una familia
};

/** Colores limpios y deduplicados, sin aceptar datos ajenos ni textos largos. */
const coloresUtiles = (colores, contexto) => {
  const entradas = [...(Array.isArray(colores) ? colores : []), contexto && contexto.color];
  const resultado = [];
  for (const entrada of entradas) {
    const valores = Array.isArray(entrada) ? entrada : [entrada];
    for (const valor of valores) {
      if (typeof valor !== 'string') continue;
      const texto = valor.trim().slice(0, 40);
      if (!texto) continue;
      if (!resultado.some((previo) => previo.toLowerCase() === texto.toLowerCase())) {
        resultado.push(texto);
      }
    }
  }
  return resultado.slice(0, 6);
};

/** Decide el look por puntuación acumulada; desempate fijo y documentado. */
const elegirLook = (ocasiones, estilos, familiaColor) => {
  const puntos = { natural: 0, elegante: 0, noche: 0 };
  for (const look of ORDEN_DESEMPATE) {
    for (const token of ocasiones) puntos[look] += (PUNTAJE_OCASION[look] || {})[token] || 0;
    for (const token of estilos) puntos[look] += (PUNTAJE_ESTILO[look] || {})[token] || 0;
    puntos[look] += (PUNTAJE_COLOR[familiaColor] || {})[look] || 0;
  }
  return ORDEN_DESEMPATE.slice().sort((a, b) => puntos[b] - puntos[a])[0];
};

/**
 * Selección acotada: primero la familia principal, después el matiz del tono
 * declarado (si es distinto) y finalmente una muestra neutra de respaldo.
 * Nunca se repite una muestra y se respeta el tope del contrato (4 / 5).
 */
const seleccionarMuestras = (items, familiaPrincipal, matiz, tope) => {
  const elegidos = [];
  const anadir = (item) => {
    if (item && !elegidos.includes(item) && elegidos.length < tope) elegidos.push(item);
  };
  for (const item of items) if (item.familias.includes(familiaPrincipal)) anadir(item);
  if (matiz && matiz !== familiaPrincipal) {
    for (const item of items) if (item.familias.includes(matiz)) anadir(item);
  }
  for (const item of items) if (item.familias.includes('neutra')) anadir(item);
  return elegidos;
};

const labelDe = (token, mapa) => mapa[token] || token.replace(/-/g, ' ');

const textoProducto = (valor, max) =>
  typeof valor === 'string' && valor.trim() ? valor.trim().slice(0, max) : '';

/**
 * TASK-090 / AMM-03: selección DETERMINISTA entre los productos PROPIOS ya
 * leídos con el JWT. No crea productos: solo conserva los reales cuya familia
 * cromática declarada es compatible con el look elegido (que deriva de la
 * ocasión y el estilo) o con el color real de la propuesta. Un producto sin
 * color declarado es neutro: no se descarta por falta de dato, pero tampoco se
 * le inventa un color. Sin compatibles se devuelve [] y el llamador usa la
 * guía cromática general del catálogo, sin inventar nada.
 */
const seleccionarProductosCompatibles = ({
  productos = [], look, familiaColor = '',
} = {}) => {
  if (!look || !Array.isArray(productos) || productos.length === 0) return [];

  const familiasPermitidas = new Set();
  for (const muestra of [...look.labiales, ...look.sombras]) {
    for (const familia of (Array.isArray(muestra.familias) ? muestra.familias : [])) {
      familiasPermitidas.add(familia);
    }
  }
  if (familiaColor) familiasPermitidas.add(familiaColor);

  const ordenados = productos.slice().sort((a, b) => {
    const ca = textoProducto(a && a.categoria, 40);
    const cb = textoProducto(b && b.categoria, 40);
    if (ca !== cb) return ca < cb ? -1 : 1;
    const na = textoProducto(a && a.nombre, LIMITES.nombre);
    const nb = textoProducto(b && b.nombre, LIMITES.nombre);
    if (na !== nb) return na < nb ? -1 : 1;
    const ia = textoProducto(a && a.id, LIMITES.id);
    const ib = textoProducto(b && b.id, LIMITES.id);
    return ia < ib ? -1 : ia > ib ? 1 : 0;
  });

  const seleccion = [];
  for (const producto of ordenados) {
    if (!producto || typeof producto !== 'object') continue;
    const categoria = normalizeToken(textoProducto(producto.categoria, 40));
    if (!CATEGORIAS_SET.has(categoria)) continue;

    const tokensColor = [
      textoProducto(producto.color, LIMITES.color),
      ...(Array.isArray(producto.tonos) ? producto.tonos : []),
    ].map(normalizeToken).filter(Boolean);
    let familiaProducto = '';
    for (const token of tokensColor) {
      const familia = familiaDeToken(token);
      if (familia) {
        familiaProducto = familia;
        break;
      }
    }
    if (familiaProducto && !familiasPermitidas.has(familiaProducto)) continue;

    const id = textoProducto(producto.id, LIMITES.id);
    const nombre = textoProducto(producto.nombre, LIMITES.nombre);
    if (!id || !nombre) continue;
    const hex = textoProducto(producto.color_hex, 7);
    seleccion.push({
      id,
      nombre,
      categoria,
      color: textoProducto(producto.color, LIMITES.color),
      color_hex: HEX_COLOR_PRODUCTO.test(hex) ? hex : null,
      tonos: (Array.isArray(producto.tonos) ? producto.tonos : [])
        .map((tono) => textoProducto(tono, LIMITES.tono)).filter(Boolean).slice(0, LIMITES.tonos),
      fotoPath: textoProducto(producto.fotoPath, LIMITES.fotoPath) || null,
    });
    if (seleccion.length >= MAX_PRODUCTOS_PROPIOS) break;
  }
  return seleccion;
};

/**
 * TASK-052 (QA cruzado): el parser Flutter `maquillaje.dart` usa
 * `_texto(valor, 280)` y devuelve `null` si, tras recortar espacios, la longitud
 * excede el límite. Acotar en backend evita que un texto extremo degrade a
 * `null` en la app. En casos normales (por debajo del tope) se devuelve el
 * texto original sin tocarlo, así que el contenido se conserva íntegro.
 */
const LIMITES_TEXTO = Object.freeze({
  explicacion: 280,
  consejo: 280,
  explicacionLabial: 160,
});

const acotar = (texto, max) => {
  if (typeof texto !== 'string') return texto;
  const limpio = texto.trim();
  return limpio.length > max ? limpio.slice(0, max) : texto;
};

const acotarSalida = (salida) => ({
  ...salida,
  look: {
    ...salida.look,
    explicacion: acotar(salida.look.explicacion, LIMITES_TEXTO.explicacion),
  },
  labiales: salida.labiales.map((labial) => ({
    ...labial,
    explicacion: acotar(labial.explicacion, LIMITES_TEXTO.explicacionLabial),
  })),
  consejo: acotar(salida.consejo, LIMITES_TEXTO.consejo),
});

/**
 * Construye `data.maquillaje`. Devuelve `null` cuando la compuerta no está
 * activa: el llamador deja entonces la respuesta exactamente como estaba.
 *
 * @param {object} opciones
 * @param {object} opciones.contexto contexto ya validado del agente
 * @param {string} opciones.tonoPiel texto leído de profiles.tono_piel con el JWT
 * @param {string[]} opciones.colores colores REALES de la propuesta y del contexto
 * @param {string} opciones.patron estampado real de la propuesta o del contexto
 * @param {boolean} opciones.usarMaquillajePropio compuerta TASK-090 (default false)
 * @param {object[]} opciones.productosPropios inventario REAL leído del JWT
 */
const buildMaquillaje = ({
  contexto = {},
  tonoPiel = '',
  colores = [],
  patron = '',
  usarMaquillajePropio = false,
  productosPropios = [],
} = {}) => {
  if (!contexto || contexto.incluirMaquillaje !== true) return null;

  const coloresReales = coloresUtiles(colores, contexto);
  const tonoToken = SIN_TONO.has(normalizeToken(tonoPiel)) ? '' : normalizeToken(tonoPiel);
  const matiz = tonoToken && TONO_A_FAMILIA[tonoToken] ? TONO_A_FAMILIA[tonoToken] : '';

  const familiasPresentes = new Set();
  for (const color of coloresReales) {
    const familia = familiaDeToken(normalizeToken(color));
    if (familia) familiasPresentes.add(familia);
  }
  const sinColor = coloresReales.length === 0;
  // Multicolor sin dominante: dos o más familias distintas y ninguna intensa.
  const mixtoSinDominante = familiasPresentes.size > 1 && !familiasPresentes.has('intensa');
  const familiaColor = mixtoSinDominante
    ? 'neutra'
    : (familiasPresentes.has('intensa') ? 'intensa'
      : (familiasPresentes.has('cálida') ? 'cálida'
        : (familiasPresentes.has('fría') ? 'fría' : 'neutra')));

  const general = !matiz || sinColor || mixtoSinDominante;

  const ocasiones = tokensContexto(contexto, 'ocasion', 'ocasiones');
  const estilos = tokensContexto(contexto, 'estilo', 'estilos');
  const lookId = elegirLook(ocasiones, estilos, familiaColor);
  const look = CATALOGO[lookId];

  const ocasionLegible = ocasiones.length > 0 ? labelDe(ocasiones[0], OCASION_LABELS) : '';
  const estiloLegible = estilos.length > 0 ? labelDe(estilos[0], ESTILO_LABELS) : '';
  const parteColor = sinColor
    ? 'sin un color dominante registrado en la propuesta'
    : `con ${coloresReales.length === 1
      ? `el color ${coloresReales[0]}`
      : `los colores ${coloresReales.slice(0, 2).join(' y ')}`} de la propuesta`;
  const partePatron = typeof patron === 'string' && patron.trim()
    ? `, con el estampado ${labelDe(normalizeToken(patron), {})}`
    : '';

  let explicacion = `Look ${look.nombre.toLowerCase()} pensado`
    + `${ocasionLegible ? ` para ${ocasionLegible}` : ''}`
    + `${estiloLegible ? `, de estilo ${estiloLegible}` : ''}, ${parteColor}${partePatron}. `
    + MOTIVO_LOOK[lookId];

  if (general) {
    const razones = [];
    if (!matiz) razones.push('no hay un tono de piel declarado');
    if (sinColor) razones.push('no hay color registrado en la propuesta');
    if (mixtoSinDominante) razones.push('la propuesta es multicolor sin un dominante');
    explicacion += ` Es una recomendación general: ${razones.join(' y ')}.`;
  }

  const labiales = seleccionarMuestras(look.labiales, familiaColor, matiz, 4)
    .map((muestra) => ({
      nombre: muestra.nombre,
      color: muestra.color,
      explicacion: muestra.explicacion,
    }));
  const sombras = seleccionarMuestras(look.sombras, familiaColor, matiz, 5)
    .map((muestra) => ({ nombre: muestra.nombre, color: muestra.color }));

  // Defensa de forma: el contrato exige ≥1 muestra por lista y hexadecimal
  // válido. El catálogo siempre tiene una muestra neutra por lista, así que
  // este respaldo es solo una red de seguridad (sin recursión).
  if (labiales.length === 0 || sombras.length === 0
      || ![...labiales, ...sombras].every((muestra) => HEX_COLOR.test(muestra.color))) {
    const neutro = (items) => items.find((item) => item.familias.includes('neutra')) || items[0];
    labiales.length = 0;
    sombras.length = 0;
    const respaldoLabial = neutro(look.labiales);
    const respaldoSombra = neutro(look.sombras);
    labiales.push({
      nombre: respaldoLabial.nombre,
      color: respaldoLabial.color,
      explicacion: respaldoLabial.explicacion,
    });
    sombras.push({ nombre: respaldoSombra.nombre, color: respaldoSombra.color });
  }

  // TASK-052: se acota JUSTO antes de devolver, de modo que también cubre la
  // ruta de respaldo y no altera ninguna regla de selección ni puntuación.
  const salida = acotarSalida({
    look: { id: look.id, nombre: look.nombre, explicacion },
    labiales,
    sombras,
    consejo: look.consejo,
    general,
    reglas_version: REGLAS_VERSION,
  });

  // TASK-090: aditivo y SOLO si la usuaria activó `usarMaquillajePropio` junto
  // con `incluirMaquillaje`. Sin la compuerta la forma es EXACTAMENTE la de
  // RF-501…507 (contrato v3), sin `origen`, sin `productos` y sin fotos.
  if (usarMaquillajePropio === true) {
    const compatibles = seleccionarProductosCompatibles({
      productos: productosPropios,
      look,
      familiaColor,
    });
    salida.origen = compatibles.length > 0 ? 'propios' : 'general';
    salida.productos = compatibles;
  }
  return salida;
};

module.exports = {
  REGLAS_VERSION,
  FAMILIAS,
  CATALOGO,
  LIMITES_TEXTO,
  acotar,
  buildMaquillaje,
  elegirLook,
  familiaDeToken,
  seleccionarProductosCompatibles,
  MAX_PRODUCTOS_PROPIOS,
};
