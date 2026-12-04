'use strict';

/**
 * TASK-056 — fechas civiles del historial (M6).
 *
 * Las fechas `YYYY-MM-DD` son ETIQUETAS CIVILES del dispositivo. Nunca se
 * convierten a/from timestamp, no se usa `Date`, `toISOString` ni zona horaria:
 * el día 5 sigue siendo el día 5 aunque el dispositivo cambie de zona o cruce
 * la medianoche (RF-605, contrato v4 §2, TASK-055 §4.2).
 *
 * La aritmética de días usa el algoritmo civil de Hinnant: pura aritmética
 * entera, sin convertir `YYYY-MM-DD` ni UTC. `hoy` lo envía el cliente o se
 * formatea en Ecuador; el backend valida formato y la regla `fecha <= hoy`.
 */

const FORMATO_CIVIL = /^\d{4}-\d{2}-\d{2}$/;

const esBisiesto = (anio) => anio % 4 === 0 && (anio % 100 !== 0 || anio % 400 === 0);

const diasDelMes = (anio, mes) => {
  if (mes === 2) return esBisiesto(anio) ? 29 : 28;
  return [4, 6, 9, 11].includes(mes) ? 30 : 31;
};

/** Valida formato estricto y que el día exista en el calendario civil. */
const esFechaCivil = (valor) => {
  if (typeof valor !== 'string' || !FORMATO_CIVIL.test(valor)) return false;
  const anio = Number(valor.slice(0, 4));
  const mes = Number(valor.slice(5, 7));
  const dia = Number(valor.slice(8, 10));
  if (anio < 1 || mes < 1 || mes > 12) return false;
  return dia >= 1 && dia <= diasDelMes(anio, mes);
};

/**
 * Número de día civil desde 1970-01-01. Sin Date, sin UTC, sin zona horaria.
 * Solo se emplea para comparar y restar dos etiquetas civiles ya recibidas.
 */
const ordinalCivil = (valor) => {
  const anio = Number(valor.slice(0, 4));
  const mes = Number(valor.slice(5, 7));
  const dia = Number(valor.slice(8, 10));
  const y = anio - (mes <= 2 ? 1 : 0);
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const mp = mes + (mes > 2 ? -3 : 9);
  const doy = Math.floor((153 * mp + 2) / 5) + dia - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
};

/** Días entre dos etiquetas civiles; positivo si `hasta` es posterior. */
const diasEntre = (desde, hasta) => ordinalCivil(hasta) - ordinalCivil(desde);

/** Comparación pura por etiqueta civil (equivalente a comparar texto ISO). */
const esMenorOIgual = (a, b) => ordinalCivil(a) <= ordinalCivil(b);
const esMayor = (a, b) => ordinalCivil(a) > ordinalCivil(b);

/**
 * Fecha civil actual en Ecuador (`America/Guayaquil`, sin DST).
 * `formatToParts` evita parsear o desplazar una fecha mediante UTC.
 */
const hoyCivilEcuador = (ahora = new Date()) => {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Guayaquil',
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(ahora);
  const valor = (tipo) => partes.find((parte) => parte.type === tipo)?.value || '';
  return `${valor('year').padStart(4, '0')}-${valor('month').padStart(2, '0')}-${valor('day').padStart(2, '0')}`;
};

module.exports = {
  esFechaCivil,
  hoyCivilEcuador,
  ordinalCivil,
  diasEntre,
  esMenorOIgual,
  esMayor,
};
