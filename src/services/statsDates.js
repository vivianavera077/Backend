'use strict';

/**
 * TASK-060 — aritmética civil para los periodos de estadísticas (RF-707).
 *
 * Reutiliza `ordinalCivil` de M6: las etiquetas `YYYY-MM-DD` siguen siendo
 * días civiles del dispositivo. Nunca se construye un `Date`, no se llama a
 * `toISOString()` y no interv zona horaria: «últimos N días» es una ventana
 * inclusiva [hoy−(N−1), hoy] compuesta solo por etiquetas civiles.
 */

const { ordinalCivil } = require('./historyDates');

const esFechaCivilWindow = (anio, mes, dia) =>
  anio >= 1 && mes >= 1 && mes <= 12 && dia >= 1 && dia <= 31;

/** Inverso civil de `ordinalCivil` (algoritmo civil de Hinnant, sin Date/UTC). */
const ordinalACivil = (valor) => {
  const z = Number(valor) + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor(
    (doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365,
  );
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const dia = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const mes = mp + (mp < 10 ? 3 : -9);
  const anio = y + (mes <= 2 ? 1 : 0);
  if (!esFechaCivilWindow(anio, mes, dia)) return '';
  return `${String(anio).padStart(4, '0')}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
};

/** Etiqueta civil `N` días antes de `hoy`, extremos inclusivos. */
const diasAntesDe = (hoy, dias) => ordinalACivil(ordinalCivil(hoy) - dias);

module.exports = { ordinalACivil, diasAntesDe };
