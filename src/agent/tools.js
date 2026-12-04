'use strict';

/**
 * TASK-020 / Fase 3 — Herramientas internas del agente (inyectables).
 *
 * Todas trabajan sobre el JWT verificado de la usuaria: el cliente Supabase se
 * crea por petición con `Authorization: Bearer <jwt>` para que RLS aplique.
 * Nunca se usa service_role, nunca se inventa una prenda y nunca se acepta un
 * user_id proveniente del cuerpo de la petición.
 */

const { createClient } = require('@supabase/supabase-js');
const env = require('../config/env');
const { isSupabaseConfigured } = require('../config/supabase');
const model = require('./preferences.model');
const { CATEGORIAS_SET, HEX_COLOR, LIMITES } = require('../services/makeup.constants');
const { rolPrincipal, validarConjuntoEstructural } = require('./outfit.validator');

const GARMENTS_TABLE = 'garments';
// TASK-090: tabla real de la migración TASK-086; se lee con el JWT de la usuaria.
const MAKEUP_TABLE = 'makeup_products';
const PREFERENCES_TABLE = 'preference_model';
const FEEDBACK_TABLE = 'outfit_feedback';
// TASK-050 / contrato v3: `profiles.tono_piel` ya existe y es opcional, manual,
// editable y eliminable. Se lee SOLO con el JWT de la usuaria (RLS); nunca se
// acepta del cuerpo de la petición ni se escribe desde esta herramienta.
const PROFILES_TABLE = 'profiles';
// RF-328. Conservación propuesta: 90 días desde `created_at`. NO se ejecuta
// borrado automático: solo la propietaria puede eliminar sus decisiones mediante
// POST /api/v1/agent/decisions/clear. La política concreta se confirma con ORQ/Viviana.
const DECISIONS_TABLE = 'agent_decision_log';

class AgentToolError extends Error {
  constructor(code, message, status = 500) {
    super(message);
    this.name = 'AgentToolError';
    this.code = code;
    this.status = status;
  }
}

const unavailableError = () => new AgentToolError(
  'SUPABASE_UNAVAILABLE',
  'El servicio de recomendaciones no está disponible en este momento.',
  503,
);

/**
 * Cliente por petición. El cliente cacheado de config/supabase.js es anónimo y
 * no sirve aquí: sin el JWT de la usuaria no se puede affidar en RLS.
 */
const defaultClientFactory = (jwt) => {
  if (!isSupabaseConfigured() || typeof jwt !== 'string' || jwt.length === 0) {
    throw unavailableError();
  }
  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
};

const contextFields = {
  ocasion: ['ocasion', 'ocasiones'],
  clima: ['clima', 'climas'],
  estilo: ['estilo', 'estilos'],
  // TASK-034: `color_dominante` es metadato real ya existente (node-vibrant),
  // no una columna nueva. `incluirAccesorios`, `incluirCartera` y `tipoCartera`
  // NO se añaden aquí: son compuertas de selección, no campos de match.
  color: ['color', 'color_id', 'colores', 'color_dominante'],
  // RF-323: motivo es solo auditoría del feedback. Se persiste en `contexto`
  // jsonb (recordFeedback), pero no es columna de prenda ni regla dura: el
  // bucle de evaluateCandidate lo omite explícitamente. Tampoco entra en
  // FIELD_KEYS del modelo, asi que nunca crea un peso nuevo.
  motivo: ['motivo'],
  // TASK-022: texto libre del feedback. Solo auditoría en `contexto jsonb`:
  // nunca es columna de prenda, regla dura ni peso (no está en FIELD_KEYS).
  comentario: ['comentario'],
};

const MAX_RAZONES = 3;

/**
 * TASK-044: `garments.patron` no existe en la BD. El estampado de las prendas
 * base se persiste en `garments.subcategoria` (columna real, sin migración).
 * En accesorios, carteras y calzado esa misma columna es un SUBTIPO
 * (collar, crossbody, botas...), nunca un estampado. Convención FE confirmada:
 * los accesorios de cabello usan `categoria='accesorios'` + `subcategoria`.
 */
const CATEGORIAS_NO_BASE = new Set([
  'accesorio', 'accesorios', 'cartera', 'carteras', 'calzado',
]);

const esPrendaBase = (prenda) => {
  const roles = model.valuesFor(prenda, ['categoria', 'rol', 'categoria_principal', 'tipo']);
  return roles.length > 0 && !roles.some((rol) => CATEGORIAS_NO_BASE.has(rol));
};

/**
 * Tokens de estampado: un `patron` real prevalece siempre; solo si no existe
 * se usa `subcategoria`, y únicamente para prendas base. Todo se normaliza con
 * el mismo normalizador del modelo (sin aliases ni sinónimos inventados).
 */
const tokensPatron = (prenda) => {
  const propios = model.valuesFor(prenda, ['patron']);
  if (propios.length > 0) return propios;
  return esPrendaBase(prenda) ? model.valuesFor(prenda, ['subcategoria']) : [];
};

/** Igualdad exacta de token normalizado; ausencia = neutra (null), sin `includes`. */
const coincidePatron = (prenda, esperado) => {
  const token = model.normalizeToken(esperado);
  if (!token) return null;
  const valores = tokensPatron(prenda);
  if (valores.length === 0) return null;
  return valores.includes(token);
};

/** Solo texto breve: nada de fotografías, coordenadas, tokens ni datos libres. */
const shortId = (value, max = 120) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : '';

/** Campos de criterio con los que se reconstruye una recomendación. */
const LOG_CRITERIO_FIELDS = [
  'ocasion', 'clima', 'estilo', 'color', 'ancla', 'modo', 'prendaId',
  // TASK-035 (pendiente 11): compuertas del contrato TASK-034. El orquestador
  // las envía como texto estable ('true'/'false' y tipoCartera); sin ampliar
  // esta lista `shortId` las descartaría antes de persistir la bitácora.
  'incluirAccesorios', 'incluirCartera', 'tipoCartera',
  // TASK-038 (obs. 22): el orquestador ya envía el conjunto original y el tope
  // como texto; sin ampliar esta lista `shortId` los descartaría al persistir.
  'prendasActuales', 'maxPropuestas',
  // TASK-042 / contrato v2: el orquestador serializa estos cinco campos como
  // texto corto solo cuando la petición trae valores nuevos. Sin ampliar la
  // lista, `shortId` los descartaría y la bitácora no explicaría la decisión.
  'estilos', 'ocasiones', 'incluirChaqueta', 'maxAccesorios', 'patron',
  // TASK-050 / M5: solo texto corto; nunca el tono de piel, fotos ni JWT.
  'maquillaje_look', 'maquillaje_general',
  // TASK-094 / RF-307: subtipo real de calzado; no es condición sobre otras piezas.
  'tipoCalzado',
];

/** Resumen numérico: conteos y coincidencias, nunca metadatos sensibles. */
const safeFeatures = (features) => {
  const raw = model.isPlainObject(features) ? features : {};
  const roles = model.isPlainObject(raw.conteoPorRol) ? raw.conteoPorRol : {};
  const conteoPorRol = {};
  for (const [rol, valor] of Object.entries(roles)) {
    const token = model.normalizeToken(rol).slice(0, 40);
    const numero = Number(valor);
    if (token && Number.isInteger(numero) && numero >= 0) conteoPorRol[token] = Math.min(numero, 1000);
  }
  const entero = (valor) => {
    const numero = Number(valor);
    return Number.isInteger(numero) && numero >= 0 ? Math.min(numero, 1000) : 0;
  };
  return {
    conteoPorRol,
    coincidenciasClima: entero(raw.coincidenciasClima),
    coincidenciasOcasion: entero(raw.coincidenciasOcasion),
    numPropuestas: entero(raw.numPropuestas),
  };
};

/** Etiquetas legibles para los valores reales de `categoria` (sin inventar prendas). */
const CATEGORY_LABELS = {
  superior: 'Prenda superior',
  inferior: 'Prenda inferior',
  calzado: 'Calzado',
  vestido: 'Vestido',
  abrigo: 'Abrigo',
  accesorio: 'Accesorio',
  // TASK-035 (pendiente 12): valor real de `garments.categoria` ya usado por
  // el agente como cartera. Etiqueta legible en singular, como `accesorio`;
  // no crea categorías ni inventa prendas. El fallback de `prendaLabel`
  // sigue vigente para cualquier valor desconocido.
  cartera: 'Cartera',
  complemento: 'Complemento',
};

/**
 * Nombre legible tomado SOLO de columnas reales de `garments`:
 * `nombre_etiqueta` y, si falta, `categoria`. Nunca `nombre`/`tipo`, que no
 * existen en la base de datos y producían explicaciones genéricas.
 */
const prendaLabel = (prenda) => {
  if (!model.isPlainObject(prenda)) return 'prenda de tu armario';
  if (typeof prenda.nombre_etiqueta === 'string' && prenda.nombre_etiqueta.trim()) {
    return prenda.nombre_etiqueta.trim().slice(0, 60);
  }
  const token = model.normalizeToken(
    typeof prenda.categoria === 'string' ? prenda.categoria : '',
  );
  if (!token) return 'prenda de tu armario';
  if (CATEGORY_LABELS[token]) return CATEGORY_LABELS[token];
  return token.replace(/-/g, ' ').replace(/^./, (letra) => letra.toUpperCase());
};

/**
 * Crea el conjunto de herramientas ligado a una identidad ya verificada.
 * @param {{jwt:string, userId:string, clientFactory?:Function}} opciones
 */
const createTools = ({
  jwt = '',
  userId,
  clientFactory = defaultClientFactory,
  now = () => new Date().toISOString(),
} = {}) => {
  if (typeof userId !== 'string' || userId.trim().length === 0) {
    throw new AgentToolError('AGENT_IDENTITY_INVALID', 'No se pudo identificar a la usuaria.', 401);
  }

  const owner = userId.trim();
  // Defensa en profundidad: ninguna herramienta acepta un dueño distinto al del
  // JWT verificado, aunque un llamador interno pase un argumento explícito.
  const assertOwner = (userIdRecibido) => {
    if (userIdRecibido !== undefined && userIdRecibido !== null
        && String(userIdRecibido) !== owner) {
      throw new AgentToolError('AGENT_IDENTITY_INVALID', 'No se pudo identificar a la usuaria.', 401);
    }
  };
  let client = null;
  const clientFor = () => {
    if (!client) client = clientFactory(jwt);
    return client;
  };

  const execute = async (operation) => {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof AgentToolError) throw error;
      // No se devuelve ni se registra el error original: puede contener la URL,
      // el JWT u otros datos de conexión.
      throw unavailableError();
    }
  };

  const readRows = (query) => query.then(({ data, error }) => {
    if (error) throw new Error('consulta rechazada');
    return Array.isArray(data) ? data : [];
  });

  /**
   * Inventario REAL de la usuaria: filtro explícito + RLS con su JWT.
   * TASK-046: `activa === true` se filtra también aquí, no solo en la regla
   * dura, para que una prenda dada de baja no pueda volver a entrar por el
   * conjunto original (`prendasActuales`) ni por el ancla.
   */
  const getInventory = () => execute(async () => {
    const filas = await readRows(
      clientFor().from(GARMENTS_TABLE).select('*').eq('user_id', owner).eq('activa', true),
    );
    // RLS y el filtro SQL no sustituyen la comprobación local de propiedad.
    // Un registro mal formado o ajeno nunca entra al motor ni a sus explicaciones.
    return filas.filter((prenda) => model.isPlainObject(prenda)
      && prenda.activa === true
      && prenda.id !== undefined && prenda.id !== null && String(prenda.id).trim() !== ''
      && (prenda.user_id === undefined || prenda.user_id === null
        || String(prenda.user_id) === owner));
  });

  const getPreferences = () => execute(async () => {
    const { data: row, error } = await clientFor()
      .from(PREFERENCES_TABLE).select('*').eq('user_id', owner).maybeSingle();
    if (error) throw new Error('consulta rechazada');
    return {
      modelo_version: row && typeof row.modelo_version === 'string' && row.modelo_version
        ? row.modelo_version : model.MODEL_VERSION,
      pesos: row && model.isPlainObject(row.pesos) ? model.sanitizeWeights(row.pesos) : model.initialWeights(),
    };
  });

  /**
   * TASK-050 / RF-110, RF-504, RF-506: tono de piel declarado por la usuaria,
   * leído de `public.profiles` con SU JWT. No se acepta argumento de dueño: el
   * filtro es el `owner` verificado. `prefiero-no-indicarlo`, ausencia, error de
   * consulta o valor desconocido degradan a '' (recomendación general), sin
   * lanzar ni exponer el error de conexión.
   */
  const getSkinTone = async () => {
    try {
      const filas = await readRows(
        clientFor().from(PROFILES_TABLE).select('tono_piel').eq('user_id', owner).limit(1),
      );
      const valor = filas.length > 0 ? filas[0].tono_piel : '';
      if (typeof valor !== 'string') return '';
      const token = model.normalizeToken(valor).slice(0, 40);
      return token === 'prefiero-no-indicarlo' ? '' : token;
    } catch (error) {
      void error; // degradación silenciosa: sin tono ⇒ general, nunca 500
      return '';
    }
  };

  /**
   * TASK-090 / contrato v7 §3: inventario de maquillaje PROPIO.
   * Solo filas activas y disponibles, leídas con el JWT verificado (RLS) y con
   * el filtro explícito de `owner` como defensa en profundidad. Se devuelven
   * referencias opacas (`fotoPath`), nunca URLs de Storage ni dueños ajenos.
   * Un fallo de lectura se degrada a lista vacía en el orquestador: el
   * maquillaje es opcional y no bloquea el outfit (RF-507 intacto).
   */
  const listMakeupProducts = () => execute(async () => {
    const filas = await readRows(
      clientFor().from(MAKEUP_TABLE)
        .select('id,nombre,categoria,color,color_hex,tonos,foto_path,disponibilidad,activa')
        .eq('user_id', owner)
        .eq('activa', true)
        .eq('disponibilidad', 'disponible'),
    );
    const productos = [];
    for (const fila of filas) {
      if (!model.isPlainObject(fila) || fila.activa !== true) continue;
      if (fila.disponibilidad !== 'disponible') continue;
      const id = shortId(fila.id, LIMITES.id);
      const nombre = shortId(fila.nombre, LIMITES.nombre);
      const categoria = shortId(fila.categoria, 40).toLowerCase();
      if (!id || !nombre || !CATEGORIAS_SET.has(categoria)) continue;
      const hex = shortId(fila.color_hex, 7);
      const tonos = Array.isArray(fila.tonos)
        ? fila.tonos.map((tono) => shortId(tono, LIMITES.tono)).filter(Boolean).slice(0, LIMITES.tonos)
        : [];
      productos.push({
        id,
        nombre,
        categoria,
        color: shortId(fila.color, LIMITES.color),
        color_hex: HEX_COLOR.test(hex) ? hex : null,
        tonos,
        fotoPath: shortId(fila.foto_path, LIMITES.fotoPath) || null,
      });
    }
    return productos;
  });

  const setPreferences = (pesos, modeloVersion = model.MODEL_VERSION) => execute(async () => {
    const payload = {
      user_id: owner,
      modelo_version: typeof modeloVersion === 'string' && modeloVersion
        ? modeloVersion : model.MODEL_VERSION,
      pesos: model.sanitizeWeights(pesos),
      actualizado_en: now(),
    };
    const { error } = await clientFor()
      .from(PREFERENCES_TABLE)
      .upsert(payload, { onConflict: 'user_id' });
    if (error) throw new Error('escritura rechazada');
    return { modelo_version: payload.modelo_version, pesos: payload.pesos };
  });

  /** Reset = pesos vacíos + versión; NO toca outfit_feedback (historial intacto). */
  const resetPreferences = async () => {
    const result = await setPreferences(model.initialWeights(), model.MODEL_VERSION);
    return { ...result, feedback_conservado: true };
  };

  /** Registro de feedback; mejor esfuerzo de idempotencia por propuesta y valoración. */
  const recordFeedback = ({ propuestaId, valoracion, contexto = {} }) => execute(async () => {
    const client = clientFor();
    const id = String(propuestaId).slice(0, 200);
    const existing = await readRows(
      client.from(FEEDBACK_TABLE)
        .select('id')
        .eq('user_id', owner)
        .eq('propuesta_id', id)
        .eq('valoracion', valoracion)
        .limit(1),
    );
    if (existing.length > 0) return { guardado: false, duplicado: true };

    const safeContext = {};
    for (const field of Object.keys(contextFields)) {
      // El comentario tiene su propio límite (280) y se omite si está vacío.
      if (field === 'comentario') continue;
      if (typeof contexto[field] === 'string') safeContext[field] = contexto[field].slice(0, 80);
    }
    if (typeof contexto.comentario === 'string' && contexto.comentario.trim()) {
      safeContext.comentario = contexto.comentario.trim().slice(0, 280);
    }
    const { data, error } = await client.from(FEEDBACK_TABLE).insert({
      user_id: owner,
      propuesta_id: id,
      valoracion,
      contexto: safeContext,
    }).select('id');
    if (error) throw new Error('escritura rechazada');
    const fila = Array.isArray(data) ? data[0] : null;
    return {
      guardado: true,
      duplicado: false,
      feedbackId: fila && fila.id !== undefined && fila.id !== null ? String(fila.id) : '',
    };
  });

  /**
   * RF-326: historial de la usuaria, ordenado por created_at descendente.
   * Se devuelven solo columnas permitidas y se filtra por `owner` además de RLS.
   */
  const getFeedback = (userIdRecibido = owner) => {
    assertOwner(userIdRecibido);
    return execute(() => readRows(
      clientFor().from(FEEDBACK_TABLE)
        .select('*')
        .eq('user_id', owner)
        .order('created_at', { ascending: false }),
    )).then((filas) => filas.map((fila) => {
      const contexto = model.isPlainObject(fila.contexto) ? fila.contexto : {};
      const contextoSeguro = {};
      for (const field of Object.keys(contextFields)) {
        // El comentario se lee con el mismo límite con el que se guardó (280).
        if (field === 'comentario') continue;
        if (typeof contexto[field] === 'string') contextoSeguro[field] = contexto[field].slice(0, 80);
      }
      if (typeof contexto.comentario === 'string' && contexto.comentario.trim()) {
        contextoSeguro.comentario = contexto.comentario.trim().slice(0, 280);
      }
      return {
        id: fila.id === undefined || fila.id === null ? '' : String(fila.id),
        propuesta_id: shortId(fila.propuesta_id, 200),
        valoracion: fila.valoracion === 1 ? 1 : fila.valoracion === -1 ? -1 : 0,
        contexto: contextoSeguro,
        created_at: typeof fila.created_at === 'string' ? fila.created_at : '',
      };
    }).filter((evento) => evento.id && evento.valoracion !== 0));
  };

  /** RF-328: una decisión por recomendación; `unique(user_id, decision_id)` evita duplicados. */
  const logDecision = ({
    decisionId,
    criterios = {},
    propuestaIds = [],
    features = {},
    reglasVersion = '1',
    modeloVersion = model.MODEL_VERSION,
  } = {}) => {
    const decision = shortId(decisionId);
    if (!decision) {
      throw new AgentToolError('AGENT_OUTPUT_INVALID', 'No se pudo identificar la decisión.', 500);
    }
    const criteriosSeguros = {};
    if (model.isPlainObject(criterios)) {
      // TASK-038 (obs. 22): `logDecision` solo persiste cadenas cortas. El
      // orquestador ya entrega estos dos como texto; aquí se normalizan también
      // si un llamador directo pasa el array o el número crudos. Cliente sin los
      // campos degrada a '' / '0' (0 nunca es un tope válido) sin romper ni
      // reescribir filas anteriores: no hay backfill.
      const normalizados = { ...criterios };
      const actuales = Array.isArray(criterios.prendasActuales)
        ? criterios.prendasActuales.filter((valor) => typeof valor === 'string' && valor).join(',')
        : criterios.prendasActuales;
      normalizados.prendasActuales = shortId(typeof actuales === 'string' ? actuales : '', 80);
      const tope = Number(criterios.maxPropuestas);
      normalizados.maxPropuestas = Number.isInteger(tope) && tope >= 0 ? String(tope) : '0';
      for (const field of LOG_CRITERIO_FIELDS) {
        const valor = shortId(normalizados[field], 80);
        if (valor) criteriosSeguros[field] = valor;
      }
    }
    const payload = {
      user_id: owner,
      decision_id: decision,
      reglas_version: shortId(reglasVersion, 16) || '1',
      modelo_version: shortId(modeloVersion, 16) || model.MODEL_VERSION,
      criterios: criteriosSeguros,
      propuesta_ids: (Array.isArray(propuestaIds) ? propuestaIds : [])
        .map((valor) => shortId(valor, 64)).filter(Boolean).slice(0, 40),
      features: safeFeatures(features),
    };
    return execute(async () => {
      const { error } = await clientFor().from(DECISIONS_TABLE).upsert(payload, {
        onConflict: 'user_id,decision_id',
        ignoreDuplicates: true,
      });
      if (error) throw new Error('escritura rechazada');
      return { decision_id: decision, registrada: true };
    });
  };

  /** Última decisión de la usuaria, para enlazar el feedback que la explica. */
  const getLatestDecision = () => execute(async () => {
    const filas = await readRows(
      clientFor().from(DECISIONS_TABLE)
        .select('id,decision_id')
        .eq('user_id', owner)
        .order('created_at', { ascending: false })
        .limit(1),
    );
    const fila = filas[0];
    if (!fila) return null;
    return {
      id: fila.id === undefined || fila.id === null ? '' : String(fila.id),
      decision_id: shortId(fila.decision_id),
    };
  });

  /** Enlace feedback ↔ decisión. Puede requerir política UPDATE confirmada por ORQ. */
  const setDecisionFeedback = ({ decisionId, feedbackId }) => execute(async () => {
    const decision = shortId(decisionId);
    const feedback = shortId(feedbackId, 200);
    if (!decision || !feedback) {
      throw new AgentToolError('AGENT_OUTPUT_INVALID', 'No se pudo enlazar la valoración.', 500);
    }
    const { error } = await clientFor().from(DECISIONS_TABLE)
      .update({ feedback_id: feedback })
      .eq('user_id', owner)
      .eq('decision_id', decision);
    if (error) throw new Error('escritura rechazada');
    return { decision_id: decision, feedback_id: feedback };
  });

  /** RF-328 retención: borra SOLO las decisiones de la propietaria. */
  const deleteDecisions = (userIdRecibido = owner) => {
    assertOwner(userIdRecibido);
    return execute(async () => {
      const { data, error } = await clientFor().from(DECISIONS_TABLE)
        .delete()
        .eq('user_id', owner)
        .select('id');
      if (error) throw new Error('borrado rechazado');
      return {
        eliminadas: Array.isArray(data) ? data.length : 0,
        feedback_conservado: true,
        preferencias_conservadas: true,
        prendas_conservadas: true,
        outfits_conservados: true,
        perfil_conservado: true,
      };
    });
  };

  const TIPO_CALZADO_ALIAS = Object.freeze({
    cualquiera: '', sandalia: 'sandalias', tacon: 'tacones', bota: 'botas', mocasin: 'mocasines',
    otro: 'otros', zapato: '', tenis: 'tenis', tacones: 'tacones', sandalias: 'sandalias', botas: 'botas', mocasines: 'mocasines', otros: 'otros',
  });

  const tipoCalzadoPedido = (valor) => {
    const token = model.normalizeToken(valor);
    if (!token) return '';
    return TIPO_CALZADO_ALIAS[token] ?? token;
  };

  /** Coincidencia exacta del subtipo real; ausencia o subtipo distinto no cumple una exigencia. */
  const coincideTipoCalzado = (prenda, pedido) => {
    const esperado = tipoCalzadoPedido(pedido);
    if (!esperado || rolPrincipal(prenda) !== 'calzado') return true;
    const valores = model.valuesFor(prenda, ['subcategoria', 'tipoCalzado', 'tipo_calzado', 'tipo', 'subtipo'])
      .map((valor) => TIPO_CALZADO_ALIAS[valor] ?? valor);
    return valores.includes(esperado);
  };

  /** Regla dura: disponibilidad, ancla, sustitución única, color/estilo/clima/ocasión. */
  const evaluateCandidate = (prenda, criterios = {}) => {
    const reglas = [];
    const razones = [];
    let elegible = true;

    if (!model.isPlainObject(prenda) || prenda.id === undefined || prenda.id === null) {
      return {
        elegible: false,
        razones: ['La prenda no tiene un identificador real.'],
        reglas: ['identidad-real'],
        anclada: false,
      };
    }

    const id = String(prenda.id);
    if (prenda.user_id !== undefined && prenda.user_id !== null
        && String(prenda.user_id) !== owner) {
      return {
        elegible: false,
        razones: ['Esta prenda no pertenece a tu cuenta.'],
        reglas: ['propiedad'],
        anclada: false,
      };
    }
    const ancla = criterios.ancla ? String(criterios.ancla) : '';
    const pieza = criterios.prendaId ? String(criterios.prendaId) : '';

    // TASK-046: regla dura para TODAS las prendas (principales, accesorios,
    // carteras y chaquetas). `activa=false` es baja lógica distinta de la
    // disponibilidad: ambas se comprueban y ninguna se rehabilita por pesos.
    if (prenda.activa !== true) {
      elegible = false;
      reglas.push('activa');
      razones.push('Esta prenda ya no está activa en tu armario.');
    }

    if (!model.isAvailable(prenda)) {
      elegible = false;
      reglas.push('disponibilidad');
      razones.push('La prenda no está disponible (lavandería, prestada, guardada o dada de baja).');
    }

    if (ancla && id === ancla) {
      if (criterios.modo === 'cambiar' && pieza === ancla) {
        return {
          elegible: false,
          razones: ['El ancla no se sustituye sin quitarla explícitamente.'],
          reglas: ['ancla-inmutable'],
          anclada: true,
        };
      }
      return {
        elegible,
        razones: elegible
          ? ['Prenda anclada: se conserva en todas las propuestas.']
          : ['El ancla debe estar disponible para generar propuestas.'],
        reglas: ['ancla-inmutable', ...reglas],
        anclada: true,
      };
    }

    if (criterios.modo === 'cambiar' && pieza && id === pieza) {
      elegible = false;
      reglas.push('sustitucion-unica');
      razones.push('Es la única pieza que se va a sustituir.');
    }

    if (criterios.rolDestino) {
      const rolDestino = rolPrincipal({ rol: criterios.rolDestino });
      if (rolPrincipal(prenda) !== rolDestino) {
        elegible = false;
        reglas.push('mismo-rol');
        razones.push('La alternativa debe ser del mismo rol que la pieza elegida.');
      }
    }

    // TASK-094 / RF-307: si se exige un subtipo, el calzado debe declararlo.
    // No se convierte silenciosamente tenis en tacones/botas/sandalias ni
    // se exige este filtro a las demás piezas del conjunto.
    if (rolPrincipal(prenda) === 'calzado' && !coincideTipoCalzado(prenda, criterios.tipoCalzado)) {
      elegible = false;
      reglas.push('tipo-calzado');
      razones.push('El calzado no coincide con el subtipo solicitado.');
    }

    for (const [field, columns] of Object.entries(contextFields)) {
      if (field === 'motivo') continue; // auditoría, nunca una regla dura de prenda
      if (field === 'comentario') continue; // texto libre: jamás se interpreta como restricción
      // TASK-042: el arreglo v2 prevalece sobre el singular; se admiten solo
      // los alias históricos documentados para ocasiones. Cliente v1: idéntico.
      const tokens = model.criterioTokens(criterios, field);
      if (tokens.length === 0) continue;
      // `diario`/`deporte` y `lluvioso` son alias históricos documentados;
      // se aplican a ocasión y a clima, nunca a color/estilo.
      const alias = field === 'ocasion' || field === 'clima' ? model.aliasOcasion : undefined;
      const result = model.matchesAny(prenda, tokens, columns, alias);
      if (result === false) {
        elegible = false;
        reglas.push(field);
        razones.push(`No cumple la restricción de ${field} solicitada.`);
      }
    }

    // TASK-044: estampado manual. `garments.patron` no existe en la BD: en
    // prendas base se lee de `subcategoria`; en accesorios/cabello, carteras y
    // calzado esa columna es subtipo y NO se interpreta como patrón. La
    // comparación es por token normalizado exacto (sin `includes`, que daba
    // falsos positivos). Ausencia de dato en la prenda = neutra (null), sin
    // inventar valores ni sinónimos. No entra en FIELD_KEYS del modelo.
    if (criterios.patron) {
      const resultadoPatron = coincidePatron(prenda, criterios.patron);
      if (resultadoPatron === false) {
        elegible = false;
        reglas.push('patron');
        razones.push('No cumple el estampado solicitado.');
      }
    }

    return { elegible, razones, reglas, anclada: false };
  };

  /**
   * TASK-094: revalida estructura + reglas duras sobre la prenda REAL actual.
   * Nunca confía en prendas serializadas por el cliente ni en IDs ajenos.
   */
  const assessProposal = (propuestaIds, inventario, criterios = {}) => {
    const ids = (Array.isArray(propuestaIds) ? propuestaIds : [])
      .map((id) => String(id || '').trim()).filter(Boolean);
    const idsUnicos = [...new Set(ids)];
    const porId = new Map((Array.isArray(inventario) ? inventario : [])
      .filter((prenda) => model.isPlainObject(prenda) && prenda.id !== undefined && prenda.id !== null)
      .map((prenda) => [String(prenda.id), prenda]));
    const prendasReales = idsUnicos.map((id) => porId.get(id)).filter(Boolean);
    const incompatibles = [];
    const faltantes = [];

    if (idsUnicos.length !== ids.length) incompatibles.push({ id: '', motivo: 'prenda-repetida' });
    for (const id of idsUnicos) {
      if (!porId.has(id)) incompatibles.push({ id, motivo: 'prenda-no-real-o-no-propia' });
    }

    const estructura = validarConjuntoEstructural(
      prendasReales,
      (prenda) => String(prenda.id),
      (prenda) => prenda,
    );
    incompatibles.push(...estructura.incompatibles);
    faltantes.push(...estructura.faltantes);

    const criteriosFinales = {
      ...(model.isPlainObject(criterios) ? criterios : {}),
      // El conjunto final se evalúa completo. Los campos de construcción del
      // swap no se vuelven a aplicar por error a cada prenda fija.
      modo: 'completo',
      prendaId: '',
      prendasActuales: [],
    };
    delete criteriosFinales.rolDestino;

    for (const prenda of prendasReales) {
      const evaluacion = evaluateCandidate(prenda, criteriosFinales);
      if (!evaluacion.elegible) {
        for (const motivo of evaluacion.reglas || ['no-compatible']) {
          incompatibles.push({ id: String(prenda.id), motivo });
        }
      }
    }

    const anclaId = typeof criterios.ancla === 'string' && criterios.ancla.trim()
      ? criterios.ancla.trim() : '';
    if (anclaId) {
      if (!idsUnicos.includes(anclaId)) {
        faltantes.push('ancla');
        incompatibles.push({ id: anclaId, motivo: 'ancla-no-conservada' });
      } else if (!porId.has(anclaId)) {
        incompatibles.push({ id: anclaId, motivo: 'ancla-no-real-o-no-propia' });
      }
    }

    const calzadoTipoInvalido = incompatibles.some((item) => item.motivo === 'tipo-calzado');
    if (calzadoTipoInvalido) faltantes.push('calzado-tipo');

    return {
      usable: idsUnicos.length > 0
        && prendasReales.length === idsUnicos.length
        && estructura.valida && incompatibles.length === 0 && faltantes.length === 0,
      tipoConjunto: estructura.tipoConjunto,
      roles: estructura.roles,
      faltantes: [...new Set(faltantes)],
      incompatibles,
      propuestaIds: idsUnicos,
    };
  };

  /** Revalida contra una lectura nueva de inventario y comprueba que swap toca UN SOLO ID. */
  const revalidateProposal = async ({ propuestaIds, contexto = {} } = {}) => {
    const inventario = await getInventory();
    const evaluacion = assessProposal(propuestaIds, inventario, contexto);
    let cambio = null;

    if (contexto.modo === 'cambiar') {
      const originalIds = (Array.isArray(contexto.prendasActuales) ? contexto.prendasActuales : [])
        .map((id) => String(id || '').trim()).filter(Boolean);
      const originalUnicos = [...new Set(originalIds)];
      if (originalIds.length !== originalUnicos.length) {
        evaluacion.usable = false;
        evaluacion.incompatibles.push({ id: '', motivo: 'conjunto-original-con-prendas-repetidas' });
      }
      const prendaId = typeof contexto.prendaId === 'string' ? contexto.prendaId.trim() : '';
      const finalIds = evaluacion.propuestaIds;
      const porId = new Map(inventario.map((prenda) => [String(prenda.id), prenda]));
      const original = prendaId ? porId.get(prendaId) : null;
      const esperados = originalUnicos.filter((id) => id !== prendaId);
      const finales = new Set(finalIds);
      const anadidos = finalIds.filter((id) => !esperados.includes(id));
      const reemplazo = anadidos.length === 1 ? porId.get(anadidos[0]) : null;
      const soloUnCambio = originalUnicos.length > 0
        && Boolean(original)
        && originalUnicos.includes(prendaId)
        && !finales.has(prendaId)
        && esperados.every((id) => finales.has(id))
        && finalIds.length === esperados.length + 1
        && anadidos.length === 1
        && anadidos[0] !== prendaId
        && Boolean(reemplazo)
        && rolPrincipal(original) === rolPrincipal(reemplazo);

      if (!soloUnCambio) {
        evaluacion.usable = false;
        evaluacion.incompatibles.push({ id: prendaId, motivo: 'sustitucion-unica-no-verificable' });
      } else {
        cambio = {
          prendaSustituidaId: prendaId,
          prendaNuevaId: anadidos[0],
          rol: rolPrincipal(reemplazo),
          piezasConservadas: esperados,
          anclaConservada: !contexto.ancla || finales.has(String(contexto.ancla)),
        };
      }
    }

    if (!evaluacion.usable) {
      throw new AgentToolError(
        'AGENT_PROPOSAL_INVALID',
        'La propuesta ya no es completa ni compatible con tu armario actual. No se ha guardado ni registrado uso.',
        409,
      );
    }
    return {
      ...evaluacion,
      usable: true,
      revalidada: true,
      ancla: typeof contexto.ancla === 'string' && contexto.ancla ? contexto.ancla : null,
      cambio,
      // Una revalidación NO produce efectos persistentes por sí misma.
      efectos: { outfitGuardado: false, planCreado: false, usoRegistrado: false },
    };
  };

  /** Compone una propuesta SOLO con IDs verificados del inventario. */
  const composeProposal = (items, criterios = {}) => {
    const scored = (Array.isArray(items) ? items : []).map((item) =>
      model.isPlainObject(item) && model.isPlainObject(item.prenda) ? item : { prenda: item, razones: [], score: 0 });
    const realIds = new Set(
      (Array.isArray(criterios.inventarioIds) ? criterios.inventarioIds : [])
        .filter((id) => id !== undefined && id !== null && String(id).trim() !== '').map(String),
    );
    if (realIds.size === 0) {
      throw new AgentToolError('AGENT_OUTPUT_INVALID', 'No hay inventario verificable para la propuesta.', 500);
    }

    const propuestaIds = [];
    const razones = [];
    for (const item of scored) {
      const id = String(item.prenda.id);
      if (!realIds.has(id)) {
        throw new AgentToolError(
          'AGENT_OUTPUT_INVALID',
          'Se detectó una prenda que no pertenece al inventario de la usuaria.',
          500,
        );
      }
      if (!propuestaIds.includes(id)) propuestaIds.push(id);
      for (const razon of item.razones || []) {
        if (!razones.includes(razon)) razones.push(razon);
      }
    }

    if (criterios.ancla && !propuestaIds.includes(String(criterios.ancla))) {
      throw new AgentToolError('AGENT_OUTPUT_INVALID', 'La propuesta no conserva la prenda anclada.', 500);
    }

    const nombres = scored.map((item) => prendaLabel(item.prenda));
    const lista = nombres.length > 1
      ? `${nombres.slice(0, -1).join(', ')} y ${nombres[nombres.length - 1]}`
      : nombres[0] || 'prendas de tu armario';
    const explicacion = `Conjunto formado por ${lista}, todas tomadas de tu armario y disponibles. `
      + 'El orden tiene en cuenta las reglas de ocasión, clima y estilo y tus valoraciones anteriores. '
      + 'No se han inventado prendas ni se ha usado un modelo generativo.';

    // Consolidadas, sin duplicadas y como máximo 3, derivadas de metadatos
    // reales (rankingScore) y del conjunto original (fijas). Texto breve,
    // sin IDs ni terminología técnica (RF-324).
    const razonesFinales = razones.slice(0, MAX_RAZONES);
    return {
      propuestaIds,
      razones: razonesFinales,
      explicacion,
      confianza: Math.min(0.9, 0.55 + razonesFinales.length * 0.05),
    };
  };

  return {
    getInventory,
    getPreferences,
    getSkinTone,
    listMakeupProducts,
    setPreferences,
    resetPreferences,
    recordFeedback,
    getFeedback,
    logDecision,
    getLatestDecision,
    setDecisionFeedback,
    deleteDecisions,
    evaluateCandidate,
    composeProposal,
    assessProposal,
    revalidateProposal,
    clientFor,
  };
};

/** Conveniencia que refleja la firma `getInventory(jwt)` del contrato. */
const getInventory = async (jwt, userId) => createTools({ jwt, userId }).getInventory();

module.exports = {
  createTools,
  getInventory,
  defaultClientFactory,
  AgentToolError,
  unavailableError,
  contextFields,
  CATEGORY_LABELS,
  LOG_CRITERIO_FIELDS,
  tokensPatron,
  esPrendaBase,
};
