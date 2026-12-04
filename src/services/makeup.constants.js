'use strict';

/**
 * TASK-090 — vocabulario y topes cerrados del inventario de maquillaje propio.
 * Espejo exacto de los CHECK de `public.makeup_products` (migración TASK-086).
 * Sirve a la validación de frontera, al puerto Supabase y a la herramienta del
 * agente para que las tres capas hablen el mismo lenguaje sin inventar valores.
 */

const CATEGORIAS_MAQUILLAJE = Object.freeze([
  'labial', 'sombras', 'rubor', 'delineador', 'mascara', 'iluminador', 'base', 'otro',
]);
const CATEGORIAS_SET = new Set(CATEGORIAS_MAQUILLAJE);

/** Autorizado por Viviana: la baja lógica (`activa=false`) es independiente. */
const DISPONIBILIDADES = Object.freeze(['disponible', 'no_disponible']);

/** `#RRGGBB`, el mismo formato que el CHECK de la columna `color_hex`. */
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

const LIMITES = Object.freeze({
  id: 64,
  nombre: 120,
  color: 60,
  acabado: 60,
  tono: 60,
  tonos: 24,
  fotoPath: 300,
});

module.exports = {
  CATEGORIAS_MAQUILLAJE,
  CATEGORIAS_SET,
  DISPONIBILIDADES,
  HEX_COLOR,
  LIMITES,
};
