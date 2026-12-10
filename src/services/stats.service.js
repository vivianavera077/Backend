'use strict';

/**
 * TASK-060 — agregados del Módulo 7 (RF-701…711) sobre los eventos del M6.
 *
 * NO existe un segundo sistema de eventos: `listUsageEvents` es el mismo puerto
 * de `history.service.js`. Los agregados se reconstruyen en cada petición desde
 * las filas filtradas por RLS con el JWT verificado; nunca se guarda un total
 * calculado ni se lee identidad del cuerpo/query.
 *
 * Reglas documentadas del contrato v4 §4:
 * - `rotacionPorcentaje = outfitsUsadosDistintos / outfitsGuardadosRelevantes * 100`;
 *   si no hay guardados relevantes, 0. Sólo outfits guardados completos del
 *   propietario entran en numerador/denominador; eventos y planes reales no se
 *   inventan. `outfitsGuardados` sigue siendo el total propio actual.
 * - `usosPorPrenda`/`categorias`: una unidad por prenda distinta DENTRO de
 *   cada evento (deduplicado por `garment_ids`). Dos días del mismo outfit
 *   cuentan dos usos (RN-12).
 * - `menosUsadas`: prendas actuales activas, incluidas las de cero usos (RF-703).
 * - `coloresRegistrados` (inventario, sin periodo) y `coloresUsados` (eventos
 *   del periodo) son series separadas; una prenda cuenta una sola vez en cada
 *   serie, aunque aparezca en varios eventos (RF-704, CP-46).
 *   Se incluyen colores personalizados y estampados: si la prenda declara un
 *   color, ese es su valor; si solo declara estampado, el estampado es su
 *   etiqueta. Ninguna prenda se descarta por no tener un color de catálogo.
 * - `estilos`/`ocasiones`: SOLO eventos confirmados; un evento con varios
 *   estilos aporta una unidad a CADA estilo (por eso la suma de estilos puede
 *   superar `eventosUso`). Las planificaciones nunca aportan (RN-11, RF-705).
 * - Inventario (`prendasActuales`, `outfitsGuardados`, `coloresRegistrados`)
 *   es total actual e independiente del periodo (RF-707).
 * - `serieDiaria` (TASK-184): un punto por cada día civil del periodo
 *   resuelto, en orden ascendente. `usos` cuenta los eventos ya deduplicados
 *   de `eventosDelPeriodo` de ese día; `planificados` cuenta filas reales de
 *   `outfit_plans` con esa fecha y NUNCA se suma a `usos` (RN-11). Los días sin
 *   datos van en cero explícito.
 */

const { HistoryServiceError } = require('./history.errors');
const { esFechaCivil, ordinalCivil } = require('./historyDates');
const { ordinalACivil, diasAntesDe } = require('./statsDates');
const { esConjuntoEstructuralCompleto } = require('../agent/outfit.validator');

const PERIODOS = Object.freeze([7, 30, 90]);
const PERIODO_POR_DEFECTO = 30;

const texto = (valor, max = 120) =>
  typeof valor === 'string' && valor.trim() ? valor.trim().slice(0, max) : '';

const objeto = (valor) => (valor && typeof valor === 'object' && !Array.isArray(valor) ? valor : {});

const dedup = (valores) => {
  const vistos = new Set();
  const salida = [];
  for (const valor of valores) {
    if (!valor) continue;
    const clave = valor.toLowerCase();
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    salida.push(valor);
  }
  return salida;
};

/** Un valor o arreglo de valores reales de una prenda, sin inventar defaults. */
const valoresDe = (prenda, campos) => {
  const salida = [];
  for (const campo of campos) {
    const valor = prenda && prenda[campo];
    if (Array.isArray(valor)) {
      for (const item of valor) {
        const etiqueta = texto(item, 60);
        if (etiqueta) salida.push(etiqueta);
      }
    } else {
      const etiqueta = texto(valor, 60);
      if (etiqueta) salida.push(etiqueta);
    }
  }
  return dedup(salida);
};

const CAMPOS_COLOR = [
  'color_dominante', 'color_personalizado', 'colorPersonalizado', 'custom_color',
  'color', 'color_id', 'colores', 'nombre_color', 'color_nombre',
];
const CAMPOS_HEX = ['color_hex', 'colorHex', 'hex', 'hex_origen'];
const CAMPOS_ESTAMPADO = ['patron', 'estampado'];
const CAMPOS_CATEGORIA = ['categoria', 'rol', 'categoria_principal', 'tipo'];
const CAMPOS_NOMBRE = ['nombre', 'nombre_etiqueta', 'etiqueta', 'name'];
const CATEGORIAS_NO_BASE = new Set(['accesorio', 'accesorios', 'cartera', 'carteras', 'calzado']);
const CAMPOS_ESTILO = ['estilo', 'estilos'];
const CAMPOS_OCASION = ['ocasion', 'ocasiones'];

const esPrendaBase = (prenda) => {
  const roles = valoresDe(prenda, CAMPOS_CATEGORIA).map((rol) => rol.toLowerCase());
  return roles.length > 0 && !roles.some((rol) => CATEGORIAS_NO_BASE.has(rol));
};

/** Archivado lógico: no se cuenta como prenda actual (RF-612/RN-13). */
const esArchivada = (prenda) => {
  if (!prenda || typeof prenda !== 'object') return true;
  if (prenda.archivada === true || prenda.archivado === true || prenda.activa === false) return true;
  if (prenda.eliminada === true || prenda.eliminado === true) return true;
  if (typeof prenda.deleted_at === 'string' && prenda.deleted_at.trim()) return true;
  if (typeof prenda.archived_at === 'string' && prenda.archived_at.trim()) return true;
  const estado = texto(prenda.estado, 40).toLowerCase();
  return estado === 'archivada' || estado === 'archivado';
};

const hexDe = (prenda) => {
  for (const campo of CAMPOS_HEX) {
    const valor = texto(prenda && prenda[campo], 16);
    if (/^#?[0-9a-fA-F]{6}$/.test(valor)) return valor.startsWith('#') ? valor.toLowerCase() : `#${valor.toLowerCase()}`;
  }
  return null;
};

/** Etiqueta de color de una prenda; null si no hay ningún dato real. */
const colorDe = (prenda) => {
  const valores = valoresDe(prenda, CAMPOS_COLOR);
  if (valores.length > 0) return { color: valores[0], hex: hexDe(prenda), esEstampado: false };
  // Estampados incluidos: en prendas base `subcategoria` es el estampado real
  // (TASK-044); en accesorios es subtipo y NUNCA se presenta como color.
  const estampados = valoresDe(prenda, CAMPOS_ESTAMPADO);
  if (esPrendaBase(prenda)) estampados.push(...valoresDe(prenda, ['subcategoria']));
  const unico = dedup(estampados)[0];
  if (!unico) return null;
  return { color: `Estampado ${unico}`, hex: hexDe(prenda), esEstampado: true };
};

const estilosDeEvento = (evento) => {
  const metadatos = objeto(evento && evento.metadatos);
  const crit = objeto(metadatos.criterios);
  const valores = [
    ...valoresDe(metadatos, CAMPOS_ESTILO),
    ...valoresDe(crit, CAMPOS_ESTILO),
  ];
  return dedup(valores);
};

const ocasionesDeEvento = (evento) => {
  const metadatos = objeto(evento && evento.metadatos);
  const crit = objeto(metadatos.criterios);
  return dedup([
    ...valoresDe(metadatos, CAMPOS_OCASION),
    ...valoresDe(crit, CAMPOS_OCASION),
  ]);
};

const incrementar = (mapa, clave) => mapa.set(clave, (mapa.get(clave) || 0) + 1);

const comoSerie = (mapa, claveNombre) => [...mapa.entries()]
  .map(([clave, usos]) => ({ [claveNombre]: clave, usos }))
  .sort((a, b) => b.usos - a.usos || a[claveNombre].localeCompare(b[claveNombre]));

const comoSerieColores = (mapa) => [...mapa.entries()]
  .map(([clave, datos]) => ({
    color: clave,
    hex: datos.hex,
    prendas: datos.vistos.size,
    esEstampado: datos.esEstampado,
  }))
  .sort((a, b) => b.prendas - a.prendas || a.color.localeCompare(b.color));

const invalidacion = (mensaje, path) => {
  const error = new HistoryServiceError('VALIDATION_ERROR', 400, mensaje);
  error.path = path;
  return error;
};

/**
 * Resuelve la ventana civil inclusiva. Acepta los presets 7/30/90 (`dias`) y
 * el rango explícito `desde`/`hasta`; ambos a la vez son ambiguos y se rechazan.
 * `hoy` viaja del dispositivo; sin él se usa el puerto inyectable (Ecuador
 * `America/Guayaquil` en el adaptador real, fijo en las pruebas), nunca UTC.
 */
const resolverPeriodo = (consulta = {}, hoyDelPuerto = '') => {
  const hoy = texto(consulta.hoy, 10);
  const desde = texto(consulta.desde, 10);
  const hasta = texto(consulta.hasta, 10);
  const diasCrudo = consulta.dias;

  if (hoy && !esFechaCivil(hoy)) throw invalidacion('La fecha de hoy no es válida.', 'hoy');
  if (desde && !esFechaCivil(desde)) throw invalidacion('La fecha de inicio no es válida.', 'desde');
  if (hasta && !esFechaCivil(hasta)) throw invalidacion('La fecha de fin no es válida.', 'hasta');

  const rango = Boolean(desde || hasta);
  const preset = diasCrudo !== undefined && diasCrudo !== null && diasCrudo !== '';
  if (rango && preset) {
    throw invalidacion('Usa un periodo predefinido o un rango, pero no ambos.', 'dias');
  }
  if (rango && !(desde && hasta)) {
    throw invalidacion('Escribe las dos fechas para aplicar el rango.', desde ? 'hasta' : 'desde');
  }

  if (preset) {
    const dias = Number(diasCrudo);
    if (!PERIODOS.includes(dias)) {
      throw invalidacion('El periodo debe ser 7, 30 o 90 días.', 'dias');
    }
    const base = hoy || texto(hoyDelPuerto, 10);
    if (!esFechaCivil(base)) {
      throw invalidacion('Envía la fecha de hoy del dispositivo para este periodo.', 'hoy');
    }
    return { desde: diasAntesDe(base, dias - 1), hasta: base, dias };
  }

  if (rango) {
    if (ordinalCivil(desde) > ordinalCivil(hasta)) {
      throw invalidacion('La fecha de inicio no puede ser posterior a la fecha de fin.', 'desde');
    }
    const base = hoy || texto(hoyDelPuerto, 10);
    if (base && ordinalCivil(hasta) > ordinalCivil(base)) {
      throw invalidacion('La fecha de fin no puede ser futura.', 'hasta');
    }
    return { desde, hasta, dias: null };
  }

  const base = hoy || texto(hoyDelPuerto, 10);
  if (!esFechaCivil(base)) {
    throw invalidacion('Envía la fecha de hoy del dispositivo.', 'hoy');
  }
  return { desde: diasAntesDe(base, PERIODO_POR_DEFECTO - 1), hasta: base, dias: PERIODO_POR_DEFECTO };
};

/**
 * @param {{port: object, ahora?: Function}} opciones
 *   Puerto inyectable con `listUsageEvents`, `listGarments`, `listSavedOutfits`,
 *   `listPlans` y `getProfile`, todos invocados con el userId del JWT.
 */
const createStatsService = ({ port, ahora = () => new Date().toISOString() } = {}) => {
  if (!port || typeof port !== 'object') {
    throw new Error('El servicio de estadísticas necesita un puerto inyectado.');
  }
  const requeridos = ['listUsageEvents', 'listGarments', 'listSavedOutfits'];
  for (const nombre of requeridos) {
    if (typeof port[nombre] !== 'function') {
      throw new Error(`El puerto de estadísticas necesita ${nombre}.`);
    }
  }

  const obtenerAgregados = async (userId, consulta = {}) => {
    const owner = texto(userId, 64);
    if (!owner) throw invalidacion('No se pudo identificar a la usuaria.', 'userId');
    const periodo = resolverPeriodo(consulta, typeof port.hoyCivil === 'function' ? port.hoyCivil() : '');

    // Una sola tanda de lecturas, todas con el dueño del JWT. `listPlans` y
    // `getProfile` se leen con el mismo token para comprobar la consistencia
    // del puerto, pero NUNCA alimentan cifras: planes ≠ usos (RN-11) y el
    // umbral de repetición (RF-609) no altera M7.
    const [eventos, prendas, guardados, planes, perfil] = await Promise.all([
      port.listUsageEvents(owner),
      port.listGarments(owner),
      port.listSavedOutfits(owner),
      typeof port.listPlans === 'function' ? port.listPlans(owner) : Promise.resolve([]),
      typeof port.getProfile === 'function' ? port.getProfile(owner) : Promise.resolve(null),
    ]);
    void perfil;

    const guardadosRows = Array.isArray(guardados) ? guardados : [];
    const planesRows = Array.isArray(planes) ? planes : [];
    const savedRelevantIds = new Set(guardadosRows.filter((fila) => {
      const id = texto(fila && fila.id, 64);
      return id && esConjuntoEstructuralCompleto(
        Array.isArray(fila && fila.saved_outfit_items) ? fila.saved_outfit_items : [],
        (item) => String(item && item.garment_id ? item.garment_id : ''),
        (item) => item,
      );
    }).map((fila) => texto(fila.id, 64)));
    const planificados = planesRows.filter((plan) => texto(plan && (plan.outfit_id || plan.outfitId), 64)).length;
    const outfitsPlanificadosDistintos = new Set(planesRows
      .map((plan) => texto(plan && (plan.outfit_id || plan.outfitId), 64)).filter(Boolean)).size;

    const desdeOrdinal = ordinalCivil(periodo.desde);
    const hastaOrdinal = ordinalCivil(periodo.hasta);

    const eventosDelPeriodo = [];
    const idsVistos = new Set();
    for (const evento of Array.isArray(eventos) ? eventos : []) {
      const id = texto(evento && evento.id, 64);
      const outfitId = texto(evento && evento.outfit_id, 64);
      const clave = id || `${outfitId}|${texto(evento && evento.fecha_uso, 10)}`;
      if (idsVistos.has(clave)) continue;
      idsVistos.add(clave);
      const fecha = texto(evento && evento.fecha_uso, 10);
      if (!esFechaCivil(fecha)) continue;
      const ordinal = ordinalCivil(fecha);
      if (ordinal < desdeOrdinal || ordinal > hastaOrdinal) continue;
      eventosDelPeriodo.push(evento);
    }

    const prendasPorId = new Map();
    for (const prenda of Array.isArray(prendas) ? prendas : []) {
      const id = texto(prenda && prenda.id, 64);
      if (id && !prendasPorId.has(id)) prendasPorId.set(id, prenda);
    }
    const prendasActuales = [...prendasPorId.values()].filter((prenda) => !esArchivada(prenda));

    const usosPorId = new Map();
    const categorias = new Map();
    const estilos = new Map();
    const ocasiones = new Map();
    const coloresUsadosMap = new Map();
    const outfitsUsados = new Set();

    const sumarColor = (mapa, id, prenda) => {
      const dato = colorDe(prenda);
      if (!id || !dato) return;
      if (!mapa.has(dato.color)) {
        mapa.set(dato.color, { hex: dato.hex, esEstampado: dato.esEstampado, vistos: new Set() });
      }
      // Una prenda distinta cuenta una sola vez en cada serie, aunque
      // aparezca en varios eventos del periodo.
      mapa.get(dato.color).vistos.add(id);
    };

    for (const evento of eventosDelPeriodo) {
      const outfitId = texto(evento && evento.outfit_id, 64);
      // Rotación sólo cuenta outfits guardados relevantes; eventosUso sigue
      // siendo el número real de eventos, sin mezclar planes ni inventar saved.
      if (outfitId && savedRelevantIds.has(outfitId)) outfitsUsados.add(outfitId);

      const garments = Array.isArray(evento && evento.garment_ids) ? evento.garment_ids : [];
      const idsUnicos = dedup(garments.map((id) => texto(id, 64)));
      for (const id of idsUnicos) {
        incrementar(usosPorId, id);
        const prenda = prendasPorId.get(id);
        if (!prenda) continue; // nombre/categoría/color reales; nunca se inventan
        const categoria = valoresDe(prenda, CAMPOS_CATEGORIA)[0];
        if (categoria) incrementar(categorias, categoria);
        sumarColor(coloresUsadosMap, id, prenda);
      }

      for (const estilo of estilosDeEvento(evento)) incrementar(estilos, estilo);
      for (const ocasion of ocasionesDeEvento(evento)) incrementar(ocasiones, ocasion);
    }

    // TASK-184: serie diaria continua para el gráfico «Uso del periodo».
    // Se construye solo con lo ya leído: `eventosDelPeriodo` (deduplicado y
    // dentro del periodo) y `planesRows`; no se añaden consultas. Cubre TODO el
    // periodo (desde..hasta, ambos inclusive), sin recortar días. `usos` y
    // `planificados` son series separadas: un plan nunca incrementa usos (RN-11).
    const usosPorFecha = new Map();
    for (const evento of eventosDelPeriodo) {
      const fecha = texto(evento && evento.fecha_uso, 10);
      usosPorFecha.set(fecha, (usosPorFecha.get(fecha) || 0) + 1);
    }
    const planesPorFecha = new Map();
    for (const plan of planesRows) {
      const fecha = texto(plan && plan.fecha, 10);
      if (!esFechaCivil(fecha)) continue;
      planesPorFecha.set(fecha, (planesPorFecha.get(fecha) || 0) + 1);
    }
    const serieDiaria = [];
    for (let ordinal = desdeOrdinal; ordinal <= hastaOrdinal; ordinal += 1) {
      const fecha = ordinalACivil(ordinal);
      serieDiaria.push({
        fecha,
        usos: usosPorFecha.get(fecha) || 0,
        planificados: planesPorFecha.get(fecha) || 0,
      });
    }

    const filaPrenda = (id, prenda) => ({
      garmentId: id,
      nombre: prenda ? valoresDe(prenda, CAMPOS_NOMBRE)[0] || '' : '',
      categoria: prenda ? valoresDe(prenda, CAMPOS_CATEGORIA)[0] || '' : '',
      usos: usosPorId.get(id) || 0,
    });

    const usosPorPrenda = [...usosPorId.entries()]
      .filter(([id]) => prendasPorId.has(id))
      .map(([id]) => filaPrenda(id, prendasPorId.get(id)))
      .sort((a, b) => b.usos - a.usos || a.nombre.localeCompare(b.nombre) || a.garmentId.localeCompare(b.garmentId));

    const menosUsadas = prendasActuales
      .map((prenda) => filaPrenda(texto(prenda.id, 64), prenda))
      .sort((a, b) => a.usos - b.usos || a.nombre.localeCompare(b.nombre) || a.garmentId.localeCompare(b.garmentId));

    const coloresRegistradosMap = new Map();
    for (const prenda of prendasActuales) {
      sumarColor(coloresRegistradosMap, texto(prenda.id, 64), prenda);
    }

    const outfitsGuardados = guardadosRows
      .filter((fila) => Boolean(texto(fila && fila.id, 64))).length;
    const outfitsGuardadosRelevantes = savedRelevantIds.size;
    const outfitsUsadosDistintos = outfitsUsados.size;
    const sinUsar = Math.max(0, outfitsGuardadosRelevantes - outfitsUsados.size);
    const rotacionPorcentaje = outfitsGuardadosRelevantes === 0
      ? 0
      : Math.round((outfitsUsadosDistintos / outfitsGuardadosRelevantes) * 10000) / 100;

    return {
      totales: {
        prendasActuales: prendasActuales.length,
        outfitsGuardados,
        outfitsGuardadosRelevantes,
        // Planificado ≠ usado; estas cifras NUNCA entran en eventosUso.
        planificados,
        outfitsPlanificadosDistintos,
        // Guardado sin uso confirmado dentro del periodo seleccionado.
        sinUsar,
        outfitsUsadosDistintos,
        eventosUso: eventosDelPeriodo.length,
        eventos: eventosDelPeriodo.length,
        rotacionPorcentaje,
      },
      usosPorPrenda,
      menosUsadas,
      categorias: comoSerie(categorias, 'categoria'),
      coloresRegistrados: comoSerieColores(coloresRegistradosMap),
      coloresUsados: comoSerieColores(coloresUsadosMap),
      estilos: comoSerie(estilos, 'estilo'),
      ocasiones: comoSerie(ocasiones, 'ocasion'),
      periodo: { desde: periodo.desde, hasta: periodo.hasta, dias: periodo.dias },
      serieDiaria,
      inventarioIndependienteDelPeriodo: true,
      definiciones: {
        outfitGuardado: 'Outfit propio guardado; no implica uso real.',
        planificado: 'Plan en outfit_plans; no cuenta como uso ni como evento de rotación.',
        usado: 'Outfit con evento confirmado en outfit_usage_events dentro del periodo.',
        sinUsar: 'Outfit guardado completo sin uso confirmado dentro del periodo seleccionado.',
        evento: 'Fila real en outfit_usage_events; los reintentos idempotentes no duplican.',
        rotacion: 'outfitsUsadosDistintos / outfitsGuardadosRelevantes * 100; 0 si no hay guardados relevantes.',
      },
      estado: eventosDelPeriodo.length === 0 ? 'vacio' : 'con-datos',
      actualizadoEn: texto(ahora(), 40),
    };
  };

  return { obtenerAgregados, resolverPeriodo };
};

module.exports = {
  createStatsService,
  resolverPeriodo,
  PERIODOS,
  PERIODO_POR_DEFECTO,
  colorDe,
  esArchivada,
  esPrendaBase,
};
