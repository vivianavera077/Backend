'use strict';

/**
 * Validación estructural del conjunto completo (DERCAS RF-308 / CA-G05).
 *
 * Este módulo NO decide disponibilidad, propiedad, clima ni ocasión: esas
 * reglas duras se comprueban sobre la prenda real en tools.js. Aquí solo se
 * verifica que los IDs formen una base válida, sin piezas repetidas ni dos
 * partes inferiores simultáneas. No crea prendas ni roles por inferencia.
 */

const model = require('./preferences.model');

const SUPERIOR = new Set([
  'superior', 'prenda-superior', 'top', 'blusa', 'camisa', 'camiseta', 'blusas-tops',
]);
const INFERIOR = new Set([
  'inferior', 'prenda-inferior', 'pantalon', 'pantalones', 'falda', 'faldas', 'shorts',
]);
const VESTIDO = new Set(['vestido', 'vestidos', 'dress']);
const CALZADO = new Set(['calzado', 'zapato', 'zapatos', 'shoes']);
const CHAQUETA = new Set(['chaqueta', 'chaquetas', 'abrigo', 'jacket']);
const ACCESORIO = new Set(['accesorio', 'accesorios', 'complemento', 'reloj', 'cadena', 'aretes', 'pulsera', 'cinturon']);
const CARTERA = new Set(['cartera', 'carteras']);
const ROLE_FIELDS = ['rol', 'categoria', 'categoria_principal', 'tipo'];

const canonicalRole = (value) => {
  const token = model.normalizeToken(value);
  if (SUPERIOR.has(token)) return 'superior';
  if (INFERIOR.has(token)) return 'inferior';
  if (VESTIDO.has(token)) return 'vestido';
  if (CALZADO.has(token)) return 'calzado';
  if (CHAQUETA.has(token)) return 'chaqueta';
  if (ACCESORIO.has(token)) return 'accesorio';
  if (CARTERA.has(token)) return 'cartera';
  return 'otro';
};

/** Rol estructural real; `subcategoria` nunca se confunde con rol ni con estampado. */
const rolPrincipal = (prenda) => {
  if (!model.isPlainObject(prenda)) return 'otro';
  // `rol` explícito tiene prioridad. Un subtipo desconocido no invalida una
  // categoría real conocida, pero tampoco se acepta como prenda principal.
  for (const field of ROLE_FIELDS) {
    for (const value of model.valuesFor(prenda, [field])) {
      const role = canonicalRole(value);
      if (role !== 'otro') return role;
    }
  }
  return 'otro';
};

const garmentId = (item) => {
  if (!item || typeof item !== 'object') return '';
  const value = item.garmentId ?? item.garment_id;
  if (value !== undefined && value !== null) return String(value).trim();
  // Para llamadas directas con prendas reales se admite `id`; en
  // saved_outfit_items `id` es el ID del item y `garment_id` es obligatorio.
  if (item.prenda && item.prenda.id !== undefined && item.prenda.id !== null) return String(item.prenda.id).trim();
  return '';
};

const normalizedSavedItemId = (item) => {
  if (!item || typeof item !== 'object') return '';
  const value = item.garmentId ?? item.garment_id ?? item.id;
  return value === undefined || value === null ? '' : String(value).trim();
};

/**
 * Valida estructura sin afirmar que las prendas sigan disponibles.
 * @param {object[]} prendas prendas reales, `saved_outfit_items`, o `{prenda}`.
 * @param {(item:object)=>string} [idFor] extrae garment_id/ID.
 * @param {(item:object)=>object} [prendaFor] extrae la prenda para calcular rol.
 */
const validarConjuntoEstructural = (
  prendas,
  idFor = garmentId,
  prendaFor = (item) => (item && item.prenda ? item.prenda : item),
) => {
  const items = Array.isArray(prendas) ? prendas : [];
  const faltantes = [];
  const incompatibles = [];
  const roles = {};
  const ids = new Set();
  const counts = { superior: 0, inferior: 0, vestido: 0, calzado: 0, chaqueta: 0, accesorio: 0, cartera: 0 };

  for (const item of items) {
    const id = String(idFor(item) || '').trim();
    const prenda = prendaFor(item);
    const rol = rolPrincipal(prenda && typeof prenda === 'object' ? prenda : { rol: prenda });
    if (!id) {
      incompatibles.push({ id: '', motivo: 'identidad-real' });
      continue;
    }
    if (ids.has(id)) {
      incompatibles.push({ id, motivo: 'prenda-repetida' });
      continue;
    }
    ids.add(id);
    if (rol === 'otro') {
      incompatibles.push({ id, motivo: 'rol-no-compatible' });
      continue;
    }
    roles[id] = rol;
    counts[rol] += 1;
  }

  const vestido = counts.vestido > 0;
  const superior = counts.superior > 0;
  const inferior = counts.inferior > 0;
  if (counts.vestido > 1) incompatibles.push({ id: '', motivo: 'un-solo-vestido' });
  if (counts.superior > 1) incompatibles.push({ id: '', motivo: 'una-sola-prenda-principal' });
  if (counts.inferior > 1) incompatibles.push({ id: '', motivo: 'no-dos-partes-inferiores' });
  if (counts.calzado !== 1) {
    if (counts.calzado === 0) faltantes.push('calzado');
    else incompatibles.push({ id: '', motivo: 'un-solo-calzado' });
  }
  if (vestido) {
    if (superior || inferior) incompatibles.push({ id: '', motivo: 'vestido-no-combina-con-base-de-dos-piezas' });
  } else {
    if (!superior) faltantes.push('prenda-principal');
    if (!inferior) faltantes.push('inferior');
  }
  if (counts.chaqueta > 1) incompatibles.push({ id: '', motivo: 'una-sola-chaqueta' });

  // `saved_outfit_items` no debe contener dos entradas para la misma prenda.
  const rawIds = items.map((item) => normalizedSavedItemId(item)).filter(Boolean);
  if (new Set(rawIds).size !== rawIds.length) {
    incompatibles.push({ id: '', motivo: 'prenda-repetida' });
  }

  const tipoConjunto = vestido ? 'vestido' : (superior && inferior ? 'dos-piezas' : 'incompleto');
  return {
    valida: faltantes.length === 0 && incompatibles.length === 0 && ids.size > 0,
    tipoConjunto,
    faltantes: [...new Set(faltantes)],
    incompatibles,
    roles,
    total: ids.size,
  };
};

const esConjuntoEstructuralCompleto = (items, idFor, prendaFor) =>
  validarConjuntoEstructural(items, idFor, prendaFor).valida;

module.exports = {
  rolPrincipal,
  canonicalRole,
  validarConjuntoEstructural,
  esConjuntoEstructuralCompleto,
  garmentId,
};
