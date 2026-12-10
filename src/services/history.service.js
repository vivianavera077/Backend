'use strict';

/**
 * TASK-056 — servicios del Módulo 6 (historial, calendario y repetición).
 *
 * Toda identidad llega como argumento `userId` ya verificado por el JWT; el
 * servicio nunca acepta un dueño leído del cuerpo. El puerto inyectado
 * (`port`) imita las operaciones de Supabase y permite probar sin red.
 *
 * Instantánea histórica (RF-612): los eventos y planes guardan
 * `firma_prendas`, `garment_ids` y `metadatos` con items (rol, posición,
 * subtipo), criterios y sugerencias —incluido `maquillaje`— tal como se
 * guardaron. Archivar una prenda o editar su etiqueta no reescribe la ficha.
 */

const { HistoryServiceError, errores } = require('./history.errors');
const { esFechaCivil, esMenorOIgual, esMayor, diasEntre, ordinalCivil } = require('./historyDates');
const { esConjuntoEstructuralCompleto } = require('../agent/outfit.validator');

const UMBRALES = [3, 7, 14, 30];
const UMBRAL_POR_DEFECTO = 7;

const texto = (valor, max = 120) =>
  typeof valor === 'string' && valor.trim() ? valor.trim().slice(0, max) : '';

const copia = (valor) => {
  if (Array.isArray(valor)) return valor.map(copia);
  if (valor && typeof valor === 'object') {
    const salida = {};
    for (const [clave, contenido] of Object.entries(valor)) salida[clave] = copia(contenido);
    return salida;
  }
  return valor;
};

const objeto = (valor) => (valor && typeof valor === 'object' && !Array.isArray(valor) ? valor : {});

const dedup = (valores) => {
  const vistos = new Set();
  const salida = [];
  for (const valor of valores) {
    if (valor && !vistos.has(valor)) {
      vistos.add(valor);
      salida.push(valor);
    }
  }
  return salida;
};

/** Items reales del guardado; nunca se inventa una prenda ni se relee una archivada. */
const itemsDelOutfit = (fila) => {
  const items = Array.isArray(fila && fila.saved_outfit_items) ? fila.saved_outfit_items : [];
  return items.map((item) => ({
    id: texto(item && item.id, 64),
    garmentId: texto(item && item.garment_id, 64),
    rol: texto(item && item.rol, 40),
    posicion: Number.isInteger(Number(item && item.posicion)) ? Number(item.posicion) : 0,
    subtipo: texto(item && item.subtipo, 60),
  })).filter((item) => item.garmentId && item.rol);
};

const ordenItems = (a, b) =>
  a.rol.localeCompare(b.rol) || a.posicion - b.posicion || a.garmentId.localeCompare(b.garmentId);

/** Firma estable de roles + IDs + posición; distingue accesorios del mismo rol. */
const firmaDeItems = (items) =>
  items.slice().sort(ordenItems).map((item) =>
    `${item.rol}:${item.garmentId}:${item.posicion}`).join('|');

const itemsDeSnapshot = (metadatos) => {
  const items = Array.isArray(metadatos && metadatos.items) ? metadatos.items : [];
  return items.map((item) => ({
    id: texto(item && item.id, 64),
    garmentId: texto(item && item.garment_id || item && item.garmentId, 64),
    rol: texto(item && item.rol, 40),
    posicion: Number.isInteger(Number(item && item.posicion)) ? Number(item.posicion) : 0,
    subtipo: texto(item && item.subtipo, 60),
  })).filter((item) => item.garmentId && item.rol);
};

/** Construye la instantánea que se persiste en el evento o en el plan. */
const snapshotDesdeOutfit = (fila, cuerpo = {}, solicitud = '') => {
  const items = itemsDelOutfit(fila);
  const criterios = copia(objeto(fila && fila.criterios));
  const sugerencias = copia(objeto(fila && fila.sugerencias));
  // TASK-094: snapshot deriva del outfit real. `garmentIds` legado no permite
  // inventar piezas; stats adicionalmente filtra IDs desconocidos. `firmaPrendas`
  // no puede sobrescribir la firma real; si se recibe, se conserva compatibilidad.
  const savedGarmentIds = dedup(items.map((item) => item.garmentId));
  const garmentIds = Array.isArray(cuerpo.garmentIds)
    ? dedup(cuerpo.garmentIds.map((id) => texto(id, 64)).filter(Boolean))
      .filter((id) => savedGarmentIds.includes(id))
    : savedGarmentIds;
  const firmaPrendas = firmaDeItems(items);

  const metadatos = {
    items,
    criterios,
    sugerencias,
    ocasion: texto(criterios.ocasion, 60),
    clima: texto(criterios.clima, 60),
    estilo: texto(criterios.estilo, 60),
    fechaSeleccionada: texto(fila && fila.fecha_seleccionada, 10),
    fechaCreacion: texto(fila && fila.created_at, 40),
  };
  if (solicitud) metadatos.solicitudId = solicitud;
  return { firmaPrendas, garmentIds, metadatos };
};

/** Instantánea ya persistida, usada si el guardado original dejó de existir. */
const snapshotPersistido = (fila = {}) => ({
  firmaPrendas: texto(fila.firma_prendas, 500),
  garmentIds: Array.isArray(fila.garment_ids) ? dedup(fila.garment_ids.map((id) => texto(id, 64))) : [],
  metadatos: copia(objeto(fila.metadatos)),
});

const resumenDe = (metadatos) => {
  const partes = [];
  if (metadatos && metadatos.ocasion) partes.push(`Ocasión: ${metadatos.ocasion}`);
  if (metadatos && metadatos.clima) partes.push(`Clima: ${metadatos.clima}`);
  if (metadatos && metadatos.estilo) partes.push(`Estilo: ${metadatos.estilo}`);
  return partes.join(' · ').slice(0, 240);
};

const mapearEvento = (fila) => ({
  id: texto(fila && fila.id, 64),
  outfitId: texto(fila && fila.outfit_id, 64),
  fechaUso: texto(fila && fila.fecha_uso, 10),
  firmaPrendas: texto(fila && fila.firma_prendas, 500),
  garmentIds: Array.isArray(fila && fila.garment_ids) ? fila.garment_ids.map((id) => texto(id, 64)) : [],
  creadoEn: texto((fila && fila.creado_en) || (fila && fila.created_at), 40),
});

const mapearPlan = (fila) => ({
  id: texto(fila && fila.id, 64),
  outfitId: texto(fila && fila.outfit_id, 64),
  fecha: texto(fila && fila.fecha, 10),
  firmaPrendas: texto(fila && fila.firma_prendas, 500),
  garmentIds: Array.isArray(fila && fila.garment_ids) ? fila.garment_ids.map((id) => texto(id, 64)) : [],
});

const umbralSeguro = (valor) => (UMBRALES.includes(Number(valor)) ? Number(valor) : UMBRAL_POR_DEFECTO);

const dosDigitos = (valor) => String(valor).padStart(2, '0');

/**
 * TASK-207: suma días a una etiqueta civil sin `Date` ni UTC. Es el inverso del
 * algoritmo de Hinnant ya usado en `historyDates.ordinalCivil`, de modo que el
 * límite calculado coincide exactamente con `diasEntre`.
 */
const sumarDiasCiviles = (fecha, dias) => {
  const z = ordinalCivil(fecha) + Number(dias) + 719468;
  const era = Math.floor(z / 146097);
  const diaDeEra = z - era * 146097;
  const anioDeEra = Math.floor(
    (diaDeEra - Math.floor(diaDeEra / 1460) + Math.floor(diaDeEra / 36524)
      - Math.floor(diaDeEra / 146096)) / 365,
  );
  const anioBase = anioDeEra + era * 400;
  const diaDelAnio = diaDeEra - (365 * anioDeEra + Math.floor(anioDeEra / 4) - Math.floor(anioDeEra / 100));
  const mesProvisional = Math.floor((5 * diaDelAnio + 2) / 153);
  const dia = diaDelAnio - Math.floor((153 * mesProvisional + 2) / 5) + 1;
  const mes = mesProvisional + (mesProvisional < 10 ? 3 : -9);
  const anio = anioBase + (mes <= 2 ? 1 : 0);
  return `${String(anio).padStart(4, '0')}-${dosDigitos(mes)}-${dosDigitos(dia)}`;
};

const hoyDelServicio = (port, hoyRecibido) => {
  if (esFechaCivil(hoyRecibido)) return hoyRecibido;
  // El contrato exige que `hoy` lo envíe el dispositivo. Si no viene en la
  // consulta de repetición se usa la fecha civil del puerto (inyectable en
  // pruebas; vacía en el adaptador real); nunca se construye una etiqueta
  // desde `toISOString()`, que desplazaría el día según la zona del servidor.
  return typeof port.hoyCivil === 'function' ? port.hoyCivil() : '';
};

/**
 * @param {{port: object}} opciones puerto Supabase-like inyectable
 */
const createHistoryService = ({ port } = {}) => {
  if (!port || typeof port !== 'object') {
    throw new Error('El servicio de historial necesita un puerto inyectado.');
  }

  const listarOutfits = async (userId) => {
    const [guardados, eventos, planes] = await Promise.all([
      port.listSavedOutfits(userId),
      port.listUsageEvents(userId),
      port.listPlans(userId),
    ]);

    // TASK-058: una sola lectura de eventos para TODOS los outfits. Se agrupan
    // por outfit y se ordenan por fecha civil ascendente; así el calendario
    // mensual/semanal puede mostrar cada uso, no solo el último (RF-605).
    // No se consulta la base de datos una vez por outfit.
    const eventosPorOutfit = new Map();
    for (const evento of eventos) {
      const id = texto(evento && evento.outfit_id, 64);
      if (!id || !texto(evento && evento.fecha_uso, 10)) continue;
      if (!eventosPorOutfit.has(id)) eventosPorOutfit.set(id, []);
      eventosPorOutfit.get(id).push(evento);
    }
    for (const lista of eventosPorOutfit.values()) {
      lista.sort((a, b) => {
        const fa = texto(a && a.fecha_uso, 10);
        const fb = texto(b && b.fecha_uso, 10);
        if (fa !== fb) return fa < fb ? -1 : 1;
        const ia = texto(a && a.id, 64);
        const ib = texto(b && b.id, 64);
        return ia < ib ? -1 : ia > ib ? 1 : 0;
      });
    }
    const planesPorOutfit = new Map();
    const planesDetallePorOutfit = new Map();
    for (const plan of planes) {
      const id = texto(plan && plan.outfit_id, 64);
      const fecha = texto(plan && plan.fecha, 10);
      if (!id || !fecha) continue;
      const lista = planesPorOutfit.get(id) || [];
      lista.push(fecha);
      planesPorOutfit.set(id, lista);
      const detalle = planesDetallePorOutfit.get(id) || [];
      detalle.push(mapearPlan(plan));
      planesDetallePorOutfit.set(id, detalle);
    }

    return guardados.map((fila) => {
      const id = texto(fila && fila.id, 64);
      const snap = snapshotDesdeOutfit(fila);
      const items = itemsDelOutfit(fila);
      const fechasPlan = (planesPorOutfit.get(id) || []).slice().sort();
      const planesDetalle = (planesDetallePorOutfit.get(id) || []).slice()
        .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id.localeCompare(b.id));
      const eventosDelOutfit = (eventosPorOutfit.get(id) || []).map(mapearEvento);
      const ultimoUso = eventosDelOutfit.length > 0
        ? eventosDelOutfit[eventosDelOutfit.length - 1].fechaUso
        : null;
      return {
        id,
        fechaCreacion: texto(fila && fila.created_at, 40) || null,
        ocasion: snap.metadatos.ocasion || null,
        clima: snap.metadatos.clima || null,
        estado: ultimoUso ? 'usado' : fechasPlan.length > 0 ? 'planificado' : 'guardado',
        planes: fechasPlan,
        planesDetalle,
        ultimoUso,
        // TASK-058: TODOS los eventos confirmados, con id/fecha/outfitId y la
        // instantánea; `ultimoUso` se conserva por compatibilidad con FE.
        eventos: eventosDelOutfit,
        miniaturaIds: dedup(items.map((item) => item.garmentId)).slice(0, 4),
        resumen: resumenDe(snap.metadatos),
      };
    });
  };

  const detalleOutfit = async (userId, outfitIdRecibido) => {
    const outfitId = texto(outfitIdRecibido, 64);
    if (!outfitId) throw errores.noEncontrado('No pudimos identificar el outfit.');

    const [fila, todosLosEventos, todosLosPlanes] = await Promise.all([
      port.getSavedOutfit(userId, outfitId),
      port.listUsageEvents(userId),
      port.listPlans(userId),
    ]);
    const eventos = todosLosEventos.filter((e) => texto(e && e.outfit_id, 64) === outfitId);
    const planesPropios = todosLosPlanes.filter((p) => texto(p && p.outfit_id, 64) === outfitId);
    if (!fila && eventos.length === 0 && planesPropios.length === 0) {
      throw errores.noEncontrado('No encontramos el outfit en tu historial.');
    }

    const snap = fila
      ? snapshotDesdeOutfit(fila)
      : snapshotPersistido(eventos[0] || planesPropios[0]);
    const items = fila ? itemsDelOutfit(fila) : itemsDeSnapshot(snap.metadatos);

    return {
      id: outfitId,
      fechaCreacion: texto(fila && fila.created_at, 40) || snap.metadatos.fechaCreacion || null,
      ocasion: snap.metadatos.ocasion || null,
      clima: snap.metadatos.clima || null,
      estilo: snap.metadatos.estilo || null,
      items: items.slice().sort(ordenItems),
      criterios: snap.metadatos.criterios || {},
      // `sugerencias.maquillaje` se devuelve tal como se guardó (RF-507/M5).
      sugerencias: snap.metadatos.sugerencias || {},
      planes: planesPropios.map((plan) => texto(plan && plan.fecha, 10)).filter(Boolean).sort(),
      usos: eventos.map((evento) => texto(evento && evento.fecha_uso, 10)).filter(Boolean).sort(),
      eventos: eventos.map(mapearEvento),
      resumen: resumenDe(snap.metadatos),
    };
  };

  const exigirConjuntoCompleto = (fila) => {
    const completo = esConjuntoEstructuralCompleto(
      Array.isArray(fila && fila.saved_outfit_items) ? fila.saved_outfit_items : [],
      (item) => String(item && item.garment_id ? item.garment_id : ''),
      (item) => item,
    );
    if (!completo) {
      throw new HistoryServiceError(
        'CONJUNTO_INCOMPLETO', 400,
        'Este outfit no tiene una base completa y compatible; no se puede registrar uso ni crear un plan.',
      );
    }
  };

  const outfitPropio = async (userId, outfitId) => {
    const fila = await port.getSavedOutfit(userId, texto(outfitId, 64));
    if (!fila) throw errores.noEncontrado('No encontramos el outfit en tu historial.');
    return fila;
  };

  const registrarUso = async (userId, cuerpo = {}) => {
    const fechaUso = texto(cuerpo.fechaUso, 10);
    const hoy = texto(cuerpo.hoy, 10);
    if (!esFechaCivil(fechaUso) || !esFechaCivil(hoy)) {
      throw new HistoryServiceError('VALIDATION_ERROR', 400, 'Los datos enviados no son válidos.');
    }
    if (!esMenorOIgual(fechaUso, hoy)) {
      throw errores.fechaFutura('No puedes registrar un uso en el futuro.');
    }
    const fila = await outfitPropio(userId, cuerpo.outfitId);
    exigirConjuntoCompleto(fila);
    const solicitudId = texto(cuerpo.solicitudId, 120);
    const snap = snapshotDesdeOutfit(fila, cuerpo, solicitudId);
    const resultado = await port.createUsageEvent({
      userId,
      outfitId: texto(fila.id, 64),
      fechaUso,
      solicitudId,
      firmaPrendas: snap.firmaPrendas,
      garmentIds: snap.garmentIds,
      metadatos: snap.metadatos,
    });
    return {
      evento: mapearEvento(resultado.evento),
      duplicado: resultado.duplicado === true,
    };
  };

  const corregirUso = async (userId, id, cuerpo = {}) => {
    const fechaUso = texto(cuerpo.fechaUso, 10);
    const hoy = texto(cuerpo.hoy, 10);
    if (!esFechaCivil(fechaUso) || !esFechaCivil(hoy)) {
      throw new HistoryServiceError('VALIDATION_ERROR', 400, 'Los datos enviados no son válidos.');
    }
    if (!esMenorOIgual(fechaUso, hoy)) {
      throw errores.fechaFutura('No puedes registrar un uso en el futuro.');
    }
    // PATCH solo cambia la fecha: no reescribe outfit, firma ni instantánea.
    const resultado = await port.updateUsageEvent({ userId, id: texto(id, 64), fechaUso });
    return { evento: mapearEvento(resultado.evento) };
  };

  const deshacerUso = async (userId, id) => {
    await port.deleteUsageEvent({ userId, id: texto(id, 64) });
    return { eliminado: true };
  };

  /**
   * RF-608/609: solo eventos confirmados. Ni guardados ni planes cuentan.
   * `avisar` es informativo: el servicio nunca bloquea la acción de origen.
   */
  const consultarRepeticion = async (userId, consulta = {}) => {
    const outfitId = texto(consulta.outfitId, 64);
    if (!outfitId) throw errores.noEncontrado('No pudimos identificar el outfit.');
    const firma = texto(consulta.firma, 500);
    const hoy = hoyDelServicio(port, consulta.hoy);
    const umbralDias = umbralSeguro(await port.getRepetitionThreshold(userId));
    const eventos = await port.listUsageEvents(userId);

    let ultimoUso = null;
    for (const evento of eventos) {
      const fecha = texto(evento && evento.fecha_uso, 10);
      if (!fecha || !esFechaCivil(fecha)) continue;
      const coincideOutfit = texto(evento && evento.outfit_id, 64) === outfitId;
      const coincideFirma = Boolean(firma) && texto(evento && evento.firma_prendas, 500) === firma;
      if (!coincideOutfit && !coincideFirma) continue;
      if (hoy && !esMenorOIgual(fecha, hoy)) continue;
      if (ultimoUso === null || fecha > ultimoUso) ultimoUso = fecha;
    }

    const distancia = ultimoUso && hoy ? diasEntre(ultimoUso, hoy) : -1;
    return {
      ultimoUso,
      avisar: distancia >= 0 && distancia <= umbralDias,
      umbralDias,
    };
  };

  const listarPlanes = async (userId, filtro = {}) => {
    const desde = texto(filtro.desde, 10);
    const hasta = texto(filtro.hasta, 10);
    const planes = await port.listPlans(userId);
    return planes
      .filter((plan) => {
        const fecha = texto(plan && plan.fecha, 10);
        if (desde && fecha < desde) return false;
        if (hasta && fecha > hasta) return false;
        return true;
      })
      .map(mapearPlan);
  };

  const crearPlan = async (userId, cuerpo = {}) => {
    const fecha = texto(cuerpo.fecha, 10);
    const hoy = texto(cuerpo.hoy, 10);
    if (!esFechaCivil(fecha) || !esFechaCivil(hoy)) {
      throw new HistoryServiceError('VALIDATION_ERROR', 400, 'Los datos enviados no son válidos.');
    }
    if (!esMayor(fecha, hoy)) {
      throw errores.fechaFutura('La fecha del plan debe ser futura.');
    }
    const fila = await outfitPropio(userId, cuerpo.outfitId);
    exigirConjuntoCompleto(fila);
    const outfitId = texto(fila.id, 64);
    const solicitudId = texto(cuerpo.solicitudId, 120);

    // TASK-207: el aviso de repetición (RF-609) también se aplica al planificar.
    // Solo cuentan los usos reales confirmados de la propia usuaria; un plan no
    // es un uso ni mueve el límite (RN-11). El umbral y los eventos se leen con
    // el `userId` del JWT a través del puerto (RLS).
    const [umbralRecibido, eventos, planes] = await Promise.all([
      port.getRepetitionThreshold(userId),
      port.listUsageEvents(userId),
      port.listPlans(userId),
    ]);
    // La idempotencia se conserva: un plan ya registrado (misma solicitud o
    // mismo outfit y fecha) sigue devolviendo su resultado sin revalidarse.
    const yaPlanificado = planes.some((plan) => {
      const mismaSolicitud = Boolean(solicitudId)
        && texto(plan && plan.metadatos && plan.metadatos.solicitudId, 120) === solicitudId;
      const mismoPlan = texto(plan && plan.outfit_id, 64) === outfitId
        && texto(plan && plan.fecha, 10) === fecha;
      return mismaSolicitud || mismoPlan;
    });
    if (!yaPlanificado) {
      const umbralDias = umbralSeguro(umbralRecibido);
      let ultimoUso = null;
      for (const evento of eventos) {
        const fechaUso = texto(evento && evento.fecha_uso, 10);
        if (!fechaUso || !esFechaCivil(fechaUso)) continue;
        if (texto(evento && evento.outfit_id, 64) !== outfitId) continue;
        if (ultimoUso === null || fechaUso > ultimoUso) ultimoUso = fechaUso;
      }
      if (ultimoUso !== null && diasEntre(ultimoUso, fecha) < umbralDias) {
        const fechaMinima = sumarDiasCiviles(ultimoUso, umbralDias);
        throw new HistoryServiceError(
          'PLAN_ANTES_DEL_LIMITE', 409,
          `No puedes planificar este outfit tan pronto: se usó recientemente. Elige una fecha igual o posterior al ${fechaMinima} (plazo de repetición de ${umbralDias} días).`,
        );
      }
    }

    const snap = snapshotDesdeOutfit(fila, cuerpo, solicitudId);
    const resultado = await port.createPlan({
      userId,
      outfitId: texto(fila.id, 64),
      fecha,
      solicitudId,
      firmaPrendas: snap.firmaPrendas,
      garmentIds: snap.garmentIds,
      metadatos: snap.metadatos,
    });
    return {
      plan: mapearPlan(resultado.plan),
      duplicado: resultado.duplicado === true,
    };
  };

  const moverPlan = async (userId, id, cuerpo = {}) => {
    const fecha = texto(cuerpo.fecha, 10);
    const hoy = texto(cuerpo.hoy, 10);
    if (!esFechaCivil(fecha) || !esFechaCivil(hoy)) {
      throw new HistoryServiceError('VALIDATION_ERROR', 400, 'Los datos enviados no son válidos.');
    }
    if (!esMayor(fecha, hoy)) {
      throw errores.fechaFutura('La fecha del plan debe ser futura.');
    }
    // PATCH solo cambia la fecha: no toca el outfit ni los eventos.
    const resultado = await port.updatePlan({ userId, id: texto(id, 64), fecha });
    return { plan: mapearPlan(resultado.plan) };
  };

  const cancelarPlan = async (userId, id) => {
    await port.deletePlan({ userId, id: texto(id, 64) });
    return { eliminado: true };
  };

  return {
    listarOutfits,
    detalleOutfit,
    registrarUso,
    corregirUso,
    deshacerUso,
    consultarRepeticion,
    listarPlanes,
    crearPlan,
    moverPlan,
    cancelarPlan,
  };
};

module.exports = {
  createHistoryService,
  UMBRALES,
  UMBRAL_POR_DEFECTO,
  itemsDelOutfit,
  itemsDeSnapshot,
  firmaDeItems,
  snapshotDesdeOutfit,
  resumenDe,
};
