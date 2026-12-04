'use strict';

/**
 * TASK-020 / Fase 3 — Orquestación del agente de recomendación de StyleMate.
 *
 * Flujo verificable y acotado: inventario real (RLS) → reglas duras → pesos
 * personales (solo orden) → propuesta validada contra IDs reales → trazabilidad.
 * Sin APIs externas, sin modelos generativos y sin bucle abierto.
 */

const { createHash } = require('crypto');
const model = require('./preferences.model');
const makeup = require('./makeup.model');
const { AgentToolError, tokensPatron } = require('./tools');
const { rolPrincipal } = require('./outfit.validator');

const MAX_PROPUESTAS = 5;
const MAX_PIEZAS = 4;
/**
 * Versión de las reglas duras persistida en `agent_decision_log.reglas_version`.
 * TASK-042 / contrato TASK-039-FASE1 §1.5: '2' SOLO cuando la petición trae
 * valores v2; un cliente v1 sigue registrando '1' (sin backfill).
 */
const REGLA_VERSION = '1';
const REGLA_VERSION_V2 = '2';
const V2_FIELDS = ['estilos', 'ocasiones', 'incluirChaqueta', 'maxAccesorios', 'patron'];

const textOrEmpty = (value, max = 60) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : '';

const idOrEmpty = (value) => textOrEmpty(value, 64);

// TASK-034: categorías reales de `garments.categoria`. Las compuertas de
// contexto NO son columnas de prenda y jamás entran en `contextFields`.
const CATEGORIAS_ACCESORIO = new Set(['accesorio', 'accesorios']);
const CATEGORIAS_CARTERA = new Set(['cartera', 'carteras']);

const categoriaDe = (prenda) => model.normalizeToken(
  model.isPlainObject(prenda) && typeof prenda.categoria === 'string' ? prenda.categoria : '',
);
const esAccesorio = (prenda) => rolPrincipal(prenda) === 'accesorio';
const esCartera = (prenda) => rolPrincipal(prenda) === 'cartera';
const esComplemento = (prenda) => esAccesorio(prenda) || esCartera(prenda);

/**
 * TASK-037 (obs. 21): canoniza un token de rol con los MISMOS conjuntos que
 * ya usan `esAccesorio`/`esCartera`. Así `accesorio`/`accesorios` y
 * `cartera`/`carteras` cuentan como un único rol al comparar alternativas,
 * sin crear reglas nuevas ni alterar el contrato v1.
 */
const canonRol = (token) => {
  const valor = model.normalizeToken(token);
  if (CATEGORIAS_ACCESORIO.has(valor)) return 'accesorio';
  if (CATEGORIAS_CARTERA.has(valor)) return 'cartera';
  return valor;
};

/**
 * TASK-042 / RF-404: clave real que distingue complementos. Se usa la
 * `subcategoria` de la ficha cuando existe; si no, el rol canónico. Así dos
 * accesorios del mismo rol pero sin dato de subcategoría NO se duplican, y
 * sí pueden convivir una pulsera y un collar cuando ese dato es real.
 */
const claveComplemento = (prenda) => {
  const subcategoria = model.valuesFor(prenda, ['subcategoria', 'subcategoria_accesorio'])[0];
  if (subcategoria) return `sub:${subcategoria}`;
  const roles = model.valuesFor(prenda, ['rol', 'categoria_principal', 'tipo', 'categoria']).map(canonRol);
  return `rol:${roles[0] || 'sin-rol'}`;
};

/** Prendas de abrigo reales; nunca se añaden por existir (contrato TASK-039 §1.1). */
const ROLES_CHAQUETA = new Set(['chaqueta', 'abrigo']);
const esChaqueta = (prenda) => model.valuesFor(
  prenda, ['categoria', 'rol', 'categoria_principal', 'tipo', 'subcategoria'],
).some((valor) => ROLES_CHAQUETA.has(canonRol(valor)));

/** RF-401: solo complementos activos y disponibles del inventario real del JWT. */
const activaYDisponible = (prenda) => model.isPlainObject(prenda)
  && prenda.activa === true && model.isAvailable(prenda);

const buildCriterios = (contexto = {}) => {
  const criterios = {
    ocasion: textOrEmpty(contexto.ocasion),
    clima: textOrEmpty(contexto.clima),
    estilo: textOrEmpty(contexto.estilo),
    color: textOrEmpty(contexto.color),
    ancla: idOrEmpty(contexto.ancla),
    modo: contexto.modo === 'cambiar' ? 'cambiar' : 'completo',
    prendaId: idOrEmpty(contexto.prendaId),
    prendasActuales: Array.isArray(contexto.prendasActuales)
      ? contexto.prendasActuales.map(idOrEmpty).filter(Boolean).slice(0, 12)
      : [],
    maxPropuestas: Number.isInteger(contexto.maxPropuestas)
      ? Math.min(MAX_PROPUESTAS, Math.max(1, contexto.maxPropuestas))
      : 3,
    // Contrato v1: ausente ⇒ false/null (cliente anterior, sin complementos).
    incluirAccesorios: contexto.incluirAccesorios === true,
    incluirCartera: contexto.incluirCartera === true,
    tipoCartera: typeof contexto.tipoCartera === 'string' && contexto.tipoCartera.trim()
      ? textOrEmpty(contexto.tipoCartera, 60) : null,
  };
  // TASK-094 / RF-307: aditivo; clientes anteriores conservan `criterios` y decisionId.
  if (typeof contexto.tipoCalzado === 'string' && contexto.tipoCalzado.trim()) {
    criterios.tipoCalzado = textOrEmpty(contexto.tipoCalzado, 40);
  }

  // TASK-042. Los tokens se normalizan con el mismo normalizador del modelo.
  // El alias de ocasiones se aplica al comparar, no aquí, para conservar el
  // texto pedido en las razones y en la bitácora.
  const tokens = (valor, max) => Array.isArray(valor)
    ? [...new Set(valor.map((item) => model.normalizeToken(item)).filter(Boolean))].slice(0, max)
    : [];
  const estilos = tokens(contexto.estilos, 4);
  const ocasiones = tokens(contexto.ocasiones, 6);
  const incluirChaqueta = contexto.incluirChaqueta === true
    ? true : contexto.incluirChaqueta === false ? false : null;
  const maxAccesorios = Number.isInteger(contexto.maxAccesorios)
    ? Math.min(3, Math.max(0, contexto.maxAccesorios)) : 1;
  const patron = textOrEmpty(contexto.patron, 60) || null;

  // Retrocompatibilidad estricta: si no hay valores nuevos, el objeto de
  // criterios (y por tanto `decisionIdFor`) es exactamente el de v1.
  if (estilos.length > 0 || ocasiones.length > 0 || incluirChaqueta !== null
      || maxAccesorios !== 1 || patron !== null) {
    criterios.estilos = estilos;
    criterios.ocasiones = ocasiones;
    criterios.incluirChaqueta = incluirChaqueta;
    criterios.maxAccesorios = maxAccesorios;
    criterios.patron = patron;
  }
  return criterios;
};

const byId = (inventario, id) => inventario.find((prenda) => String(prenda.id) === String(id)) || null;

/** ID estable y opaco por recomendación; ante la misma entrada no cambia. */
const decisionIdFor = (userId, criterios, propuestaIds) => {
  const base = JSON.stringify({ u: String(userId), c: criterios, p: propuestaIds });
  return `dec-${createHash('sha1').update(base).digest('hex').slice(0, 24)}`;
};

/**
 * TASK-050 / M5: solo dos marcas cortas en la bitácora. El tono de piel, las
 * fotos, el JWT y cualquier dato de otra cuenta quedan FUERA. Se añaden solo
 * cuando la compuerta `incluirMaquillaje` estuvo activa; el cliente v1/v2 sin
 * maquillaje conserva su bitácora exactamente igual (sin backfill).
 */
const criteriosParaLog = (criterios, maquillajeInfo = null) => {
  const resultado = {};
  for (const campo of ['ocasion', 'clima', 'estilo', 'color', 'ancla', 'modo', 'prendaId']) {
    if (typeof criterios[campo] === 'string' && criterios[campo]) {
      resultado[campo] = criterios[campo].slice(0, 80);
    }
  }
  // TASK-035 (pendiente 11): `decisionIdFor` ya incluye las compuertas del
  // contrato TASK-034 en el ID de decisión. La bitácora debe poder explicar
  // esa misma decisión, así que se registran también. Se normalizan a texto
  // porque `logDecision` solo persiste cadenas (`shortId`); ausencia equivale
  // al default conservador `false`/`null`. No se tocan reglas, JWT ni v1.
  for (const campo of ['incluirAccesorios', 'incluirCartera']) {
    resultado[campo] = criterios[campo] === true ? 'true' : 'false';
  }
  if (typeof criterios.tipoCartera === 'string' && criterios.tipoCartera) {
    resultado.tipoCartera = criterios.tipoCartera.slice(0, 80);
  }
  if (typeof criterios.tipoCalzado === 'string' && criterios.tipoCalzado) {
    resultado.tipoCalzado = criterios.tipoCalzado.slice(0, 80);
  }
  // TASK-038 (obs. 22): `decisionIdFor` ya distingue el conjunto original y el
  // tope de propuestas, pero la bitácora no los explicaba. Se serializan a texto
  // corto porque `logDecision` solo persiste cadenas (`shortId`): IDs reales
  // unidos por coma y acotados, y el tope como texto numérico. Sin estos campos
  // se degrada a '' / '0'; no se tocan reglas, JWT, el tope 1+1 ni el contrato v1.
  const actuales = Array.isArray(criterios.prendasActuales)
    ? criterios.prendasActuales.filter((valor) => typeof valor === 'string' && valor)
    : [];
  resultado.prendasActuales = actuales.join(',').slice(0, 80);
  const tope = Number(criterios.maxPropuestas);
  resultado.maxPropuestas = Number.isInteger(tope) && tope >= 0 ? String(tope) : '0';

  // TASK-042: solo se serializan si la petición activó v2. El cliente v1
  // conserva la bitácora de siempre, sin campos nuevos ni backfill. Arreglos
  // unidos por coma y acotados, mismo patrón que `prendasActuales`; nada de
  // fotos, IDs ajenos ni identidad.
  if (Array.isArray(criterios.estilos)) {
    resultado.estilos = criterios.estilos.join(',').slice(0, 80);
  }
  if (Array.isArray(criterios.ocasiones)) {
    resultado.ocasiones = criterios.ocasiones.join(',').slice(0, 80);
  }
  if (criterios.incluirChaqueta !== undefined) {
    resultado.incluirChaqueta = criterios.incluirChaqueta === null
      ? 'null' : (criterios.incluirChaqueta === true ? 'true' : 'false');
  }
  if (criterios.maxAccesorios !== undefined) {
    resultado.maxAccesorios = String(criterios.maxAccesorios);
  }
  if (typeof criterios.patron === 'string' && criterios.patron) {
    resultado.patron = criterios.patron.slice(0, 80);
  }
  if (maquillajeInfo && typeof maquillajeInfo.look === 'string' && maquillajeInfo.look) {
    resultado.maquillaje_look = maquillajeInfo.look.slice(0, 24);
    resultado.maquillaje_general = maquillajeInfo.general === true ? 'true' : 'false';
  }
  return resultado;
};

/** Features agregadas: conteo por rol y coincidencias; sin fotos ni coordenadas. */
const featuresParaLog = (inventario, propuestas, criterios) => {
  const ids = [...new Set(propuestas.flatMap((propuesta) => propuesta.propuestaIds))];
  const porId = new Map(inventario.map((prenda) => [String(prenda.id), prenda]));
  const conteoPorRol = {};
  let coincidenciasClima = 0;
  let coincidenciasOcasion = 0;
  for (const id of ids) {
    const prenda = porId.get(id);
    if (!prenda) continue;
    const rol = rolPrincipal(prenda) || 'sin-rol';
    conteoPorRol[rol] = (conteoPorRol[rol] || 0) + 1;
    const climasPedidos = model.criterioTokens(criterios, 'clima');
    if (climasPedidos.length > 0 && model.matchesAny(
      prenda, climasPedidos, ['clima', 'climas'], model.aliasOcasion,
    ) === true) {
      coincidenciasClima += 1;
    }
    const ocasionesPedidas = model.criterioTokens(criterios, 'ocasion');
    if (ocasionesPedidas.length > 0 && model.matchesAny(
      prenda, ocasionesPedidas, ['ocasion', 'ocasiones'], model.aliasOcasion,
    ) === true) {
      coincidenciasOcasion += 1;
    }
  }
  return { conteoPorRol, coincidenciasClima, coincidenciasOcasion, numPropuestas: propuestas.length };
};

/**
 * TASK-050: colores REALES de la primera propuesta (columnas ya existentes de
 * `garments`) más el color pedido en el contexto. Solo se usan para explicar
 * la recomendación de maquillaje; no entran en reglas duras ni en ranking.
 */
const CAMPOS_COLOR = ['color_dominante', 'color', 'color_id', 'colores'];

const coloresDePropuesta = (propuesta, inventario, contexto = {}) => {
  const porId = new Map(inventario.map((prenda) => [String(prenda.id), prenda]));
  const colores = [];
  const anadir = (valor) => {
    for (const color of (Array.isArray(valor) ? valor : [valor])) {
      const texto = textOrEmpty(color, 40);
      if (texto && !colores.some((previo) => previo.toLowerCase() === texto.toLowerCase())) {
        colores.push(texto);
      }
    }
  };
  for (const id of (propuesta && Array.isArray(propuesta.propuestaIds) ? propuesta.propuestaIds : [])) {
    const prenda = porId.get(String(id));
    if (!prenda) continue;
    for (const campo of CAMPOS_COLOR) anadir(prenda[campo]);
  }
  anadir(contexto.color);
  return colores.slice(0, 6);
};

/**
 * TASK-050: estampado real del contexto (v2) o de las prendas base de la
 * propuesta, con la misma convención de TASK-044 (`patron` o `subcategoria` en
 * prenda base; en accesorios/carteras/calzado esa columna es subtipo).
 */
const patronDePropuesta = (propuesta, inventario, contexto = {}) => {
  const delContexto = textOrEmpty(contexto.patron, 40);
  if (delContexto) return delContexto;
  const porId = new Map(inventario.map((prenda) => [String(prenda.id), prenda]));
  for (const id of (propuesta && Array.isArray(propuesta.propuestaIds) ? propuesta.propuestaIds : [])) {
    const prenda = porId.get(String(id));
    if (!prenda) continue;
    const tokens = tokensPatron(prenda);
    if (tokens.length > 0) return tokens[0];
  }
  return '';
};

const createOrchestrator = ({
  tools,
  preferenceModel = model,
  maxIterations = MAX_PROPUESTAS,
} = {}) => {
  if (!tools || typeof tools.getInventory !== 'function'
      || typeof tools.evaluateCandidate !== 'function'
      || typeof tools.composeProposal !== 'function'
      || typeof tools.getPreferences !== 'function'
      || typeof tools.assessProposal !== 'function') {
    throw new TypeError('El orquestador requiere herramientas inyectadas.');
  }
  const limite = Number.isInteger(maxIterations)
    ? Math.min(MAX_PROPUESTAS, Math.max(1, maxIterations))
    : 3;

  const recommend = async ({ jwt, userId, contexto = {} }) => {
    // La identidad vinculante es la del JWT verificado; nunca la del cuerpo.
    if (typeof userId !== 'string' || !userId.trim()) {
      throw new AgentToolError('AGENT_IDENTITY_INVALID', 'No se pudo identificar a la usuaria.', 401);
    }
    if (typeof jwt !== 'string' || !jwt.trim()) {
      throw new AgentToolError('AGENT_IDENTITY_INVALID', 'Falta la sesión verificada.', 401);
    }
    void jwt; // las tools ya están ligadas a este JWT; no se registra ni se devuelve.

    const criterios = buildCriterios(contexto);
    const iteracionesMaximas = Math.min(limite, criterios.maxPropuestas);
    // TASK-042: '2' solo si la petición trajo campos nuevos con valor.
    const v2Activo = V2_FIELDS.some((campo) => Object.prototype.hasOwnProperty.call(criterios, campo));
    const reglasVersion = v2Activo ? REGLA_VERSION_V2 : REGLA_VERSION;
    const incluirChaqueta = criterios.incluirChaqueta === true
      ? true : criterios.incluirChaqueta === false ? false : null;
    const trazabilidad = {
      herramientas: ['getInventory', 'evaluateCandidate', 'getPreferences', 'rankingScore', 'composeProposal'],
      reglasAplicadas: [],
      inventario: 0,
      elegibles: 0,
      pesosAplicados: 0,
      iteraciones: 0,
      sinApiExterna: true,
      v2Activo,
      reglasVersion,
      tipo: 'Orquestación determinista con pesos personales; no es un modelo generativo entrenado.',
    };

    const inventario = await tools.getInventory();
    trazabilidad.inventario = inventario.length;
    const idsReales = inventario.map((prenda) => String(prenda.id));

    const evaluaciones = inventario.map((prenda) => {
      const evaluacion = tools.evaluateCandidate(prenda, criterios);
      for (const regla of (evaluacion.reglas || [])) {
        if (!trazabilidad.reglasAplicadas.includes(regla)) trazabilidad.reglasAplicadas.push(regla);
      }
      return { prenda, evaluacion };
    });
    const elegibles = evaluaciones.filter((entry) => entry.evaluacion.elegible).map((entry) => entry.prenda);
    trazabilidad.elegibles = elegibles.length;

    // TASK-034 RF-402/403: los interruptores se aplican DESPUÉS de las reglas
    // duras y de forma independiente. Un interruptor en false excluye la
    // categoría aunque haya candidatos; nunca se rehabilita automáticamente.
    const poolAccesorios = criterios.incluirAccesorios
      ? elegibles.filter((prenda) => esAccesorio(prenda) && activaYDisponible(prenda))
      : [];
    const poolCarteras = criterios.incluirCartera
      ? elegibles.filter((prenda) => esCartera(prenda) && activaYDisponible(prenda)
        && (!criterios.tipoCartera
          || model.matchesField(prenda, criterios.tipoCartera, ['subcategoria']) === true))
      : [];
    // TASK-042: `true` solo abre un pozo de chaquetas REALES que ya pasaron las
    // reglas duras (clima/ocasión/estilo/color/estampado). `false` excluye.
    // `null` mantiene el comportamiento RF-308 previo sininnovaciones.
    const poolChaqueta = incluirChaqueta === true
      ? elegibles.filter((prenda) => esChaqueta(prenda) && activaYDisponible(prenda))
      : [];
    // RF-404: las prendas principales siguen intactas; accesorios y carteras
    // nunca se seleccionan como prenda principal del conjunto. Con la
    // compuerta explícita, la chaqueta tampoco se elige como principal: se
    // ofrece como complemento comprobable o se excluye.
    const elegiblesPrincipales = elegibles.filter((prenda) => {
      if (esComplemento(prenda)) return false;
      if (incluirChaqueta === null) return true;
      return !esChaqueta(prenda);
    });

    const preferencias = await tools.getPreferences();
    const pesos = model.isPlainObject(preferencias.pesos) ? preferencias.pesos : {};
    trazabilidad.pesosAplicados = Object.keys(pesos).length;
    const modeloVersion = preferencias.modelo_version || model.MODEL_VERSION;
    const ordenados = preferenceModel.rankingScore(elegiblesPrincipales, pesos, criterios);
    const accesoriosOrdenados = preferenceModel.rankingScore(poolAccesorios, pesos, criterios);
    const carterasOrdenadas = preferenceModel.rankingScore(poolCarteras, pesos, criterios);
    const chaquetasOrdenadas = preferenceModel.rankingScore(poolChaqueta, pesos, criterios);
    const metadataCriterios = { ...criterios, inventarioIds: idsReales };

    const propuestas = [];
    let fijas = [];
    let candidatos = ordenados;
    let piezaCambio = null;
    let swapOriginalIds = [];
    let swapOriginalRawIds = [];

    if (criterios.modo === 'cambiar') {
      const pieza = byId(inventario, criterios.prendaId);
      if (!pieza || !idsReales.includes(criterios.prendaId)) {
        throw new AgentToolError('AGENT_OUTPUT_INVALID', 'La pieza a sustituir no pertenece a tu inventario.', 500);
      }
      piezaCambio = pieza;
      const base = criterios.prendasActuales.length > 0
        ? criterios.prendasActuales
        : [String(pieza.id)];
      // RF-319/TASK-094: swap cambia EXCLUSIVAMENTE el ID seleccionado.
      // No se elimina una chaqueta ni se añade el ancla como efecto secundario.
      swapOriginalRawIds = base.map((id) => String(id || '').trim()).filter(Boolean);
      swapOriginalIds = [...new Set(swapOriginalRawIds)];
      fijas = base
        .filter((id) => id !== criterios.prendaId)
        .map((id) => byId(inventario, id))
        .filter(Boolean);
      metadataCriterios.rolDestino = rolPrincipal(pieza);
      // Si se cambia un complemento, sus alternativas salen del mismo pozo
      // filtrado (activo, disponible, reglas duras y tipo de cartera).
      const fuente = esAccesorio(pieza)
        ? accesoriosOrdenados
        : esCartera(pieza) ? carterasOrdenadas : ordenados;
      candidatos = fuente.filter((item) => String(item.prenda.id) !== String(pieza.id)
        && !swapOriginalIds.includes(String(item.prenda.id)));
      // TASK-037 (obs. 21): se conserva la regla de mismo rol, pero la
      // comparación usa la normalización compartida con `esAccesorio`/
      // `esCartera`. Un dato homogéneo mantiene su resultado; un dato mixto
      // (singular/plural o `rol` distinto de `categoria`) no pierde una
      // alternativa válida del mismo complemento.
      const rolDestino = rolPrincipal(pieza);
      candidatos = candidatos.filter((item) => rolPrincipal(item.prenda) === rolDestino);
      // TASK-042: si el accesorio sustituido tiene subcategoría real, la
      // alternativa respeta también esa subcategoría. Sin ese dato se mantiene
      // la regla de rol de TASK-037 y no se pierden alternativas válidas.
      if (esAccesorio(pieza) && model.valuesFor(pieza, ['subcategoria']).length > 0) {
        const claveDestino = claveComplemento(pieza);
        candidatos = candidatos.filter((item) => claveComplemento(item.prenda) === claveDestino);
      }
    } else if (criterios.ancla) {
      fijas = [byId(inventario, criterios.ancla)].filter(Boolean);
      candidatos = ordenados.filter((item) => String(item.prenda.id) !== criterios.ancla);
    }

    // TASK-042: `false` excluye la chaqueta del conjunto, pero NUNCA borra el
    // ancla: es inmutable y se explica por qué permanece.
    const anclaPrenda = criterios.ancla ? byId(inventario, criterios.ancla) : null;
    const anclaChaqueta = Boolean(anclaPrenda && esChaqueta(anclaPrenda));
    if (incluirChaqueta === false && criterios.modo !== 'cambiar') {
      fijas = fijas.filter((prenda) => !(esChaqueta(prenda) && String(prenda.id) !== criterios.ancla));
    }

    // TASK-042 / RF-404: hasta `maxAccesorios` complementos de subcategoría o
    // rol DISTINTO, sin duplicados y conservando cartera máx. 1 independiente.
    // Las elecciones manuales ya fijadas bloquean solo su propia clave; nunca
    // se tocan las prendas principales ni se añaden piezas inventadas.
    const tieneEnFijas = (predicado) => fijas.some(predicado);
    const cambioEsAccesorio = criterios.modo === 'cambiar' && esAccesorio(piezaCambio);
    const cambioEsCartera = criterios.modo === 'cambiar' && esCartera(piezaCambio);
    const cambioEsChaqueta = criterios.modo === 'cambiar' && esChaqueta(piezaCambio);
    const topeAccesorios = criterios.maxAccesorios === undefined
      ? 1 : Math.min(3, Math.max(0, criterios.maxAccesorios));
    const clavesOcupadas = new Set(fijas.filter(esAccesorio).map(claveComplemento));
    const accesoriosElegidos = [];
    if (criterios.modo !== 'cambiar' && criterios.incluirAccesorios && !cambioEsAccesorio && topeAccesorios > 0) {
      for (const item of accesoriosOrdenados) {
        if (accesoriosElegidos.length >= topeAccesorios) break;
        const clave = claveComplemento(item.prenda);
        if (clavesOcupadas.has(clave)) continue;
        clavesOcupadas.add(clave);
        accesoriosElegidos.push(item);
      }
    }
    const complementos = criterios.modo === 'cambiar' ? [] : [
      ...accesoriosElegidos,
      ...(criterios.incluirCartera && !tieneEnFijas(esCartera) && !cambioEsCartera
        && carterasOrdenadas.length > 0 ? [carterasOrdenadas[0]] : []),
      ...(incluirChaqueta === true && !tieneEnFijas(esChaqueta) && !cambioEsChaqueta
        && chaquetasOrdenadas.length > 0 ? [chaquetasOrdenadas[0]] : []),
    ];
    trazabilidad.complementos = {
      accesorios: complementos.filter((item) => esAccesorio(item.prenda)).length,
      carteras: complementos.filter((item) => esCartera(item.prenda)).length,
      chaquetas: complementos.filter((item) => esChaqueta(item.prenda)).length,
    };

    const fijasOrdenadas = [
      ...fijas.map((prenda) => ({ prenda, score: 0, razones: ['Se conserva del conjunto original.'] })),
      // Razones verificables: vienen de `rankingScore` sobre metadatos reales.
      ...complementos.map((item) => ({
        prenda: item.prenda,
        score: item.score,
        razones: (item.razones || []).slice(0, 2),
      })),
    ];
    const anclaEvaluacion = criterios.ancla
      ? evaluaciones.find((entry) => String(entry.prenda.id) === criterios.ancla)
      : null;
    const anclaValida = !criterios.ancla || Boolean(anclaEvaluacion && anclaEvaluacion.evaluacion.elegible);

    // Un ancla no disponible bloquea la generación: no se produce un outfit sin ella.
    if (anclaValida && criterios.modo === 'cambiar') {
      for (let i = 0; i < iteracionesMaximas && i < candidatos.length; i += 1) {
        trazabilidad.iteraciones += 1;
        propuestas.push(tools.composeProposal([...fijasOrdenadas, candidatos[i]], metadataCriterios));
      }
    } else if (anclaValida) {
      // TASK-094: generar sólo plantillas estructurales completas. No usar un
      // `roles` global que produzca vestido+top+inferior o dos inferiores.
      const rolesDisponibles = new Set([
        ...fijas.map(rolPrincipal),
        ...elegiblesPrincipales.map(rolPrincipal),
        ...fijasOrdenadas.map((item) => rolPrincipal(item.prenda)),
      ].filter((rol) => rol !== 'otro'));
      const plantillas = [];
      if (rolesDisponibles.has('superior') && rolesDisponibles.has('inferior') && rolesDisponibles.has('calzado')) {
        plantillas.push(['superior', 'inferior', 'calzado']);
      }
      if (rolesDisponibles.has('vestido') && rolesDisponibles.has('calzado')) {
        plantillas.push(['vestido', 'calzado']);
      }
      // El ancla ya está en `fijas`; se incluye en el pozo para cubrir su rol
      // aunque no haya otra prenda del mismo rol entre los candidatos. Los
      // complementos van en `fijasOrdenadas`, así que también se incluyen.
      const pozo = fijasOrdenadas.length ? [...fijasOrdenadas, ...candidatos] : candidatos;
      for (const roles of plantillas) {
        for (let i = 0; i < iteracionesMaximas; i += 1) {
          const seleccion = [];
          for (const rol of roles) {
            const delRol = pozo.filter((item) => rolPrincipal(item.prenda) === rol);
            seleccion.push(delRol[Math.min(i, delRol.length - 1)] || null);
          }
          if (seleccion.some((item) => item === null)) break;
          trazabilidad.iteraciones += 1;
          propuestas.push(tools.composeProposal([...fijasOrdenadas, ...seleccion], metadataCriterios));
        }
      }
    }

    const esSustitucionUnica = (propuesta) => {
      if (criterios.modo !== 'cambiar') return true;
      const original = swapOriginalRawIds.slice();
      const originalUnicos = [...new Set(original)];
      const prendaId = String(criterios.prendaId || '');
      const esperados = original.filter((id) => id !== prendaId);
      const finales = new Set(propuesta.propuestaIds);
      const anadidos = propuesta.propuestaIds.filter((id) => !esperados.includes(id));
      const reemplazo = anadidos.length === 1 ? byId(inventario, anadidos[0]) : null;
      return original.length === originalUnicos.length
        && originalUnicos.every((id) => idsReales.includes(id))
        && originalUnicos.includes(prendaId)
        && !finales.has(prendaId)
        && esperados.every((id) => finales.has(id))
        && propuesta.propuestaIds.length === esperados.length + 1
        && anadidos.length === 1 && anadidos[0] !== prendaId
        && Boolean(reemplazo) && Boolean(piezaCambio)
        && rolPrincipal(reemplazo) === rolPrincipal(piezaCambio);
    };

    // TASK-094 + deduplicación por firma real: nunca se devuelven propuestas
    // incompletas/incompatibles ni variantes repetidas. `assessProposal`
    // revalida IDs reales, roles, reglas duras y ancla ANTES de responder.
    const vistas = new Set();
    const unicas = [];
    let propuestasIncompatibles = 0;
    for (const propuesta of propuestas) {
      const firma = propuesta.propuestaIds.slice().sort().join('|');
      if (vistas.has(firma)) continue;
      vistas.add(firma);
      const evaluacion = tools.assessProposal(propuesta.propuestaIds, inventario, metadataCriterios);
      if (!evaluacion.usable || !esSustitucionUnica(propuesta)) {
        propuestasIncompatibles += 1;
        continue;
      }
      unicas.push({ ...propuesta, usable: true });
    }
    trazabilidad.propuestasDeduplicadas = propuestas.length - unicas.length - propuestasIncompatibles;
    trazabilidad.propuestasIncompatibles = propuestasIncompatibles;
    propuestas.length = 0;
    for (const propuesta of unicas) propuestas.push(propuesta);
    const unicaCombinacion = propuestas.length === 1;

    const explicacionBase = propuestas.length > 0
      ? 'Propuestas elaboradas con prendas reales y disponibles de tu armario, ordenadas por tus valoraciones. '
        + 'No sustituimos el ancla ni añadimos piezas que no tengas. Es una recomendación basada en reglas, '
        + 'no un modelo generativo entrenado.'
        + (unicaCombinacion
          ? ' Solo hay una combinación válida con tu armario actual; agrega más prendas para ver alternativas.'
          : '')
      : 'No encontramos una combinación válida con tus prendas disponibles y el contexto elegido. '
        + 'No hemos inventado ninguna prenda para completar la propuesta.';

    // Estado honesto: si se pidieron complementos y no hay ninguno real que
    // cumpla, se dice; nunca se inventa una pieza para rellenar el hueco.
    const avisosComplementos = [];
    if (criterios.incluirAccesorios && topeAccesorios > 0 && !tieneEnFijas(esAccesorio)
        && !cambioEsAccesorio && poolAccesorios.length === 0) {
      avisosComplementos.push('No encontramos accesorios activos y disponibles para tu contexto; no los hemos inventado.');
    } else if (criterios.incluirAccesorios && topeAccesorios > 1 && !cambioEsAccesorio
        && accesoriosElegidos.length < topeAccesorios) {
      avisosComplementos.push(`Solo encontramos ${accesoriosElegidos.length} accesorio(s) compatible(s) de roles distintos; no inventamos más.`);
    }
    if (criterios.incluirCartera && !tieneEnFijas(esCartera) && !cambioEsCartera
        && poolCarteras.length === 0) {
      avisosComplementos.push('No encontramos carteras activas y disponibles para tu contexto; no las hemos inventado.');
    }
    if (incluirChaqueta === true && !tieneEnFijas(esChaqueta) && !cambioEsChaqueta
        && poolChaqueta.length === 0) {
      avisosComplementos.push('No encontramos una chaqueta activa, disponible y compatible con el clima y la base; no la hemos inventado.');
    }
    if (incluirChaqueta === false && anclaChaqueta) {
      avisosComplementos.push('Pediste no incluir chaqueta, pero es tu prenda anclada: la conservamos sin sustituirla.');
    }
    const explicacion = explicacionBase
      + (avisosComplementos.length ? ` ${avisosComplementos.join(' ')}` : '');

    // TASK-050 / contrato v3: compuerta estricta. Ausente o false NO toca nada:
    // ni el objeto devuelto, ni la bitácora, ni consultas al perfil. Solo cuando
    // es true se lee `profiles.tono_piel` con el JWT ya verificado (nunca del
    // cuerpo) y se genera la recomendación. El motor del outfit ya terminó: no
    // se reordenan propuestas, no cambian IDs, ancla, reglas ni puntuaciones.
    let maquillaje = null;
    let maquillajeInfo = null;
    if (contexto.incluirMaquillaje === true) {
      const tonoPiel = typeof tools.getSkinTone === 'function' ? await tools.getSkinTone() : '';
      // TASK-090: la compuerta de productos propios es ADITIVA e independiente.
      // Con `false`/ausencia NO se consulta la tabla nueva: cliente v1/v2/v3
      // conserva su respuesta y su bitácora exactamente iguales.
      const usarPropios = contexto.usarMaquillajePropio === true;
      let productosPropios = [];
      if (usarPropios && typeof tools.listMakeupProducts === 'function') {
        try {
          productosPropios = await tools.listMakeupProducts();
        } catch (error) {
          // Maquillaje es opcional (RF-507): un fallo de lectura degrada a
          // origen general, nunca bloquea el outfit ni filtra detalles de conexión.
          void error;
          productosPropios = [];
        }
      }
      maquillaje = makeup.buildMaquillaje({
        contexto,
        tonoPiel,
        colores: coloresDePropuesta(propuestas[0], inventario, contexto),
        patron: patronDePropuesta(propuestas[0], inventario, contexto),
        usarMaquillajePropio: usarPropios,
        productosPropios,
      });
      if (maquillaje) {
        maquillajeInfo = { look: maquillaje.look.id, general: maquillaje.general === true };
      }
    }

    // RF-328: la decisión se registra DESPUÉS de reglas duras y deduplicación,
    // con los IDs reales resultantes. Es auxiliar: si el orquestador recibe un
    // doble de herramientas sin bitácora, no se rompe la recomendación.
    const idsLog = [...new Set(propuestas.flatMap((propuesta) => propuesta.propuestaIds))];
    const decisionId = decisionIdFor(userId, criterios, idsLog);
    if (typeof tools.logDecision === 'function') {
      await tools.logDecision({
        decisionId,
        criterios: criteriosParaLog(criterios, maquillajeInfo),
        propuestaIds: idsLog,
        features: featuresParaLog(inventario, propuestas, criterios),
        reglasVersion,
        modeloVersion: model.MODEL_VERSION,
      });
    }
    trazabilidad.decisionId = decisionId;

    const respuesta = {
      propuestas,
      usable: propuestas.length > 0,
      estado: propuestas.length > 0 ? 'propuestas-validas' : 'sin-combinacion-valida',
      faltantes: propuestas.length > 0 ? [] : ['combinacion-valida'],
      explicacion,
      modeloVersion,
      trazabilidad,
    };
    if (maquillaje) respuesta.maquillaje = maquillaje;
    return respuesta;
  };

  return { recommend };
};

module.exports = {
  createOrchestrator,
  buildCriterios,
  decisionIdFor,
  criteriosParaLog,
  REGLA_VERSION,
  REGLA_VERSION_V2,
  V2_FIELDS,
  claveComplemento,
  esChaqueta,
  coloresDePropuesta,
  patronDePropuesta,
  MAX_PROPUESTAS,
};
