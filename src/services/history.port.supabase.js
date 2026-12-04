'use strict';

/**
 * TASK-056 — adaptador Supabase del puerto de historial.
 *
 * Cliente por petición con `Authorization: Bearer <jwt>` para que RLS aplique.
 * Nunca service_role, nunca identidad del cuerpo: el `owner` se fija con el userId
 * verificado y se repite en cada filtro como defensa en profundidad.
 */

const { createClient } = require('@supabase/supabase-js');
const env = require('../config/env');
const { isSupabaseConfigured } = require('../config/supabase');
const { HistoryServiceError, errores } = require('./history.errors');
const { hoyCivilEcuador } = require('./historyDates');
const { UMBRALES, UMBRAL_POR_DEFECTO } = require('./history.service');

const TABLA_GUARDADOS = 'saved_outfits';
const TABLA_EVENTOS = 'outfit_usage_events';
const TABLA_PLANES = 'outfit_plans';
const TABLA_PERFILES = 'profiles';
// TASK-060: misma tabla real del agente; sin `.eq('activa', true)` porque M7
// necesita también las prendas archivadas para no falsificar el histórico.
const TABLA_PRENDAS = 'garments';
const SELECCION_GUARDADO = '*, saved_outfit_items(*)';

const defaultClientFactory = (jwt) => {
  if (!isSupabaseConfigured() || typeof jwt !== 'string' || jwt.length === 0) {
    throw errores.servicioNoDisponible();
  }
  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
};

const esConflicto = (error) => Boolean(error)
  && (error.code === '23505' || /duplicate key|unique constraint/i.test(String(error.message || '')));

/**
 * @param {{jwt:string, userId:string, clientFactory?:Function, ahora?:Function}} opciones
 */
const createHistoryPort = ({
  jwt = '',
  userId,
  clientFactory = defaultClientFactory,
  ahora = () => new Date().toISOString(),
} = {}) => {
  const owner = typeof userId === 'string' ? userId.trim() : '';
  if (!owner) throw errores.identidad();

  let cliente = null;
  const client = () => {
    if (!cliente) cliente = clientFactory(jwt);
    return cliente;
  };

  const leer = async (consulta) => {
    const { data, error } = await consulta;
    if (error) throw new Error('consulta rechazada');
    return Array.isArray(data) ? data : [];
  };
  const leerUno = async (consulta) => {
    const { data, error } = await consulta;
    if (error) throw new Error('consulta rechazada');
    return data || null;
  };
  const escribir = async (consulta) => {
    const { data, error } = await consulta;
    if (error) throw error;
    return data;
  };

  const listSavedOutfits = () => leer(
    client().from(TABLA_GUARDADOS).select(SELECCION_GUARDADO)
      .eq('user_id', owner).order('created_at', { ascending: false }),
  );

  const getSavedOutfit = (userIdRecibido, outfitId) => {
    if (userIdRecibido && String(userIdRecibido) !== owner) return Promise.resolve(null);
    return leerUno(
      client().from(TABLA_GUARDADOS).select(SELECCION_GUARDADO)
        .eq('user_id', owner).eq('id', String(outfitId)).maybeSingle(),
    );
  };

  /** TASK-058: TODOS los eventos confirmados de la usuaria, nunca solo el último.
   *  El servicio los agrupa por outfit y los ordena ascendantemente para el
   *  calendario de RF-605; una sola lectura sirve a todos los outfits. */
  const listUsageEvents = () => leer(
    client().from(TABLA_EVENTOS).select('*')
      .eq('user_id', owner).order('fecha_uso', { ascending: false }),
  );

  const listPlans = () => leer(
    client().from(TABLA_PLANES).select('*')
      .eq('user_id', owner).order('fecha', { ascending: true }),
  );

  /** TASK-060 / RF-711: inventario propio para los agregados de M7. */
  const listGarments = () => leer(
    client().from(TABLA_PRENDAS).select('*').eq('user_id', owner),
  );

  /** TASK-060: perfil propio (umbral de repetición); nunca identidad del cuerpo. */
  const getProfile = () => leerUno(
    client().from(TABLA_PERFILES).select('*').eq('user_id', owner).limit(1).maybeSingle(),
  );

  const crearFilaEvento = (entrada) => ({
    user_id: owner,
    outfit_id: String(entrada.outfitId),
    fecha_uso: String(entrada.fechaUso),
    firma_prendas: String(entrada.firmaPrendas || ''),
    garment_ids: Array.isArray(entrada.garmentIds) ? entrada.garmentIds.map(String) : [],
    metadatos: entrada.metadatos || {},
    creado_en: ahora(),
    actualizado_en: ahora(),
  });

  const eventoPorClave = async (entrada) => {
    if (entrada.solicitudId) {
      const porSolicitud = await leerUno(
        client().from(TABLA_EVENTOS).select('*').eq('user_id', owner)
          .eq('metadatos->>solicitudId', String(entrada.solicitudId)).limit(1).maybeSingle(),
      );
      if (porSolicitud) return porSolicitud;
    }
    return leerUno(
      client().from(TABLA_EVENTOS).select('*').eq('user_id', owner)
        .eq('outfit_id', String(entrada.outfitId)).eq('fecha_uso', String(entrada.fechaUso))
        .limit(1).maybeSingle(),
    );
  };

  const createUsageEvent = async (entrada) => {
    const previo = await eventoPorClave(entrada);
    if (previo) return { evento: previo, duplicado: true };
    const fila = crearFilaEvento(entrada);
    try {
      const guardado = await escribir(
        client().from(TABLA_EVENTOS).insert(fila).select('*').single(),
      );
      return { evento: guardado, duplicado: false };
    } catch (error) {
      // Carrera real: otra petición insertó la misma clave entre lectura y escritura.
      if (esConflicto(error)) {
        const ganador = await eventoPorClave(entrada);
        if (ganador) return { evento: ganador, duplicado: true };
      }
      throw error;
    }
  };

  const updateUsageEvent = async ({ userId: recibido, id, fechaUso }) => {
    if (recibido && String(recibido) !== owner) throw errores.identidad();
    const actual = await leerUno(
      client().from(TABLA_EVENTOS).select('*').eq('user_id', owner).eq('id', String(id)).maybeSingle(),
    );
    if (!actual) throw errores.noEncontrado('No encontramos el registro en tu historial.');
    if (actual.fecha_uso === String(fechaUso)) return { evento: actual };
    const otro = await leerUno(
      client().from(TABLA_EVENTOS).select('*').eq('user_id', owner)
        .eq('outfit_id', String(actual.outfit_id)).eq('fecha_uso', String(fechaUso))
        .limit(1).maybeSingle(),
    );
    if (otro && String(otro.id) !== String(id)) throw errores.duplicado();
    try {
      const guardado = await escribir(
        client().from(TABLA_EVENTOS)
          .update({ fecha_uso: String(fechaUso), actualizado_en: ahora() })
          .eq('user_id', owner).eq('id', String(id)).select('*').single(),
      );
      return { evento: guardado };
    } catch (error) {
      if (esConflicto(error)) throw errores.duplicado();
      throw error;
    }
  };

  const deleteUsageEvent = async ({ userId: recibido, id }) => {
    if (recibido && String(recibido) !== owner) throw errores.identidad();
    await escribir(
      client().from(TABLA_EVENTOS).delete().eq('user_id', owner).eq('id', String(id)).select('id'),
    );
    return { eliminado: true };
  };

  const crearFilaPlan = (entrada) => ({
    user_id: owner,
    outfit_id: String(entrada.outfitId),
    fecha: String(entrada.fecha),
    firma_prendas: String(entrada.firmaPrendas || ''),
    garment_ids: Array.isArray(entrada.garmentIds) ? entrada.garmentIds.map(String) : [],
    metadatos: entrada.metadatos || {},
    creado_en: ahora(),
    actualizado_en: ahora(),
  });

  const planPorClave = async (entrada) => {
    if (entrada.solicitudId) {
      const porSolicitud = await leerUno(
        client().from(TABLA_PLANES).select('*').eq('user_id', owner)
          .eq('metadatos->>solicitudId', String(entrada.solicitudId)).limit(1).maybeSingle(),
      );
      if (porSolicitud) return porSolicitud;
    }
    return leerUno(
      client().from(TABLA_PLANES).select('*').eq('user_id', owner)
        .eq('outfit_id', String(entrada.outfitId)).eq('fecha', String(entrada.fecha))
        .limit(1).maybeSingle(),
    );
  };

  const createPlan = async (entrada) => {
    const previo = await planPorClave(entrada);
    if (previo) return { plan: previo, duplicado: true };
    const fila = crearFilaPlan(entrada);
    try {
      const guardado = await escribir(
        client().from(TABLA_PLANES).insert(fila).select('*').single(),
      );
      return { plan: guardado, duplicado: false };
    } catch (error) {
      if (esConflicto(error)) {
        const ganador = await planPorClave(entrada);
        if (ganador) return { plan: ganador, duplicado: true };
      }
      throw error;
    }
  };

  const updatePlan = async ({ userId: recibido, id, fecha }) => {
    if (recibido && String(recibido) !== owner) throw errores.identidad();
    const actual = await leerUno(
      client().from(TABLA_PLANES).select('*').eq('user_id', owner).eq('id', String(id)).maybeSingle(),
    );
    if (!actual) throw errores.noEncontrado('No encontramos el registro en tu historial.');
    if (actual.fecha === String(fecha)) return { plan: actual };
    const otro = await leerUno(
      client().from(TABLA_PLANES).select('*').eq('user_id', owner)
        .eq('outfit_id', String(actual.outfit_id)).eq('fecha', String(fecha))
        .limit(1).maybeSingle(),
    );
    if (otro && String(otro.id) !== String(id)) throw errores.duplicado();
    try {
      const guardado = await escribir(
        client().from(TABLA_PLANES)
          .update({ fecha: String(fecha), actualizado_en: ahora() })
          .eq('user_id', owner).eq('id', String(id)).select('*').single(),
      );
      return { plan: guardado };
    } catch (error) {
      if (esConflicto(error)) throw errores.duplicado();
      throw error;
    }
  };

  const deletePlan = async ({ userId: recibido, id }) => {
    if (recibido && String(recibido) !== owner) throw errores.identidad();
    await escribir(
      client().from(TABLA_PLANES).delete().eq('user_id', owner).eq('id', String(id)).select('id'),
    );
    return { eliminado: true };
  };

  /**
   * RF-609: umbral leído de `profiles` CON el JWT de la usuaria. Si la columna
   * todavía no existe (migración propuesta no aplicada) se degrada a 7 sin
   * filtrar ni inventar datos de otra cuenta.
   */
  const getRepetitionThreshold = async () => {
    try {
      const fila = await leerUno(
        client().from(TABLA_PERFILES).select('repeticion_umbral_dias')
          .eq('user_id', owner).limit(1).maybeSingle(),
      );
      return UMBRALES.includes(Number(fila && fila.repeticion_umbral_dias))
        ? Number(fila.repeticion_umbral_dias)
        : UMBRAL_POR_DEFECTO;
    } catch (error) {
      void error;
      return UMBRAL_POR_DEFECTO;
    }
  };

  /**
   * TASK-094: zona civil Ecuador `America/Guayaquil`.
   * Los campos de fecha `YYYY-MM-DD` nunca se convierten desde UTC. `hoy`
   * explícito del dispositivo tiene prioridad; este fallback se usa sólo por
   * consultas que admiten omitirlo (repetición/estadísticas), no para inventar
   * una fecha de uso o planificación.
   */
  const hoyCivil = () => hoyCivilEcuador();

  return {
    listSavedOutfits,
    getSavedOutfit,
    listUsageEvents,
    listPlans,
    listGarments,
    getProfile,
    createUsageEvent,
    updateUsageEvent,
    deleteUsageEvent,
    createPlan,
    updatePlan,
    deletePlan,
    getRepetitionThreshold,
    hoyCivil,
  };
};

module.exports = { createHistoryPort, defaultClientFactory, esConflicto };
