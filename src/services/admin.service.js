'use strict';

/**
 * TASK-122 — reglas del API administrativo (CT-ADM-01).
 *
 * El servicio NO decide la autorización: el middleware comprueba cuenta y
 * membresía en cada petición y las funciones SQL lo vuelven a comprobar con
 * `auth.uid()` (RN-26). Aquí se aplican la lista blanca de campos de salida,
 * el rango temporal de métricas y la supresión por privacidad (RN-30).
 *
 * El actor llega como `actor` desde `req.userId` (JWT verificado). Nunca se
 * acepta identidad ni rol del cuerpo/consulta.
 */

const { errores } = require('./admin.errors');
const { esFechaCivil, diasEntre } = require('./historyDates');

const UMBRAL_CONTRIBUYENTES = 5;
const ZONA_POR_DEFECTO = 'America/Guayaquil';
const RANGO_MAX_DIAS = 366;
const PERIODO_POR_DEFECTO = 30;
const MOTIVO_SUPRESION = 'menos_de_5_cuentas';

const CAPACIDADES = Object.freeze([
  'cuentas:leer',
  'cuentas:estado',
  'catalogos:leer',
  'catalogos:escribir',
  'metricas:leer',
]);

/**
 * RNF-34: la auditoría solo admite un CÓDIGO CERRADO de motivo. El texto libre
 * que envía el panel no se persiste nunca (podría contener correos, teléfonos
 * o tokens), ni tampoco un hash reversible: se clasifica en uno de estos
 * códigos y el texto se descarta.
 */
const MOTIVO_CODIGOS = Object.freeze([
  'solicitud_usuaria',
  'inactividad',
  'seguridad',
  'soporte',
  'operacion_tecnica',
  'otro',
]);

const motivoACodigo = (motivo) => {
  const valor = typeof motivo === 'string' ? motivo.toLowerCase() : '';
  if (/solicitud|usuaria|pedido/.test(valor)) return 'solicitud_usuaria';
  if (/inactiv|sin uso|tiempo/.test(valor)) return 'inactividad';
  if (/seguridad|fraude|sospech|riesgo/.test(valor)) return 'seguridad';
  if (/soporte|ayuda|inciden/.test(valor)) return 'soporte';
  if (/t[eé]cnic|operaci|mantenimiento|migraci/.test(valor)) return 'operacion_tecnica';
  return 'otro';
};

/**
 * RN-28: el mapeo semántico de una categoría solo puede ser un rol canónico
 * REAL del motor (fuente: src/agent/outfit.validator.js). Estilo y ocasión no
 * llevan mapeo. Un valor arbitrario podría publicarse y romper la
 * interpretación del motor; se rechaza en alta y edición.
 */
const ROLES_CANONICOS_CATEGORIA = Object.freeze([
  'superior', 'inferior', 'vestido', 'calzado', 'chaqueta', 'accesorio', 'cartera',
]);

const validarMapeoSemantico = (tipo, mapeo) => {
  const valor = typeof mapeo === 'string' && mapeo.trim() ? mapeo.trim() : null;
  if (valor === null) return null;
  if (tipo !== 'categoria') {
    throw errores.validacion('Estilo y ocasión no admiten mapeo semántico.');
  }
  if (!ROLES_CANONICOS_CATEGORIA.includes(valor)) {
    throw errores.validacion(
      `El mapeo semántico debe ser un rol canónico: ${ROLES_CANONICOS_CATEGORIA.join(', ')}.`,
    );
  }
  return valor;
};

/** Valida la zona al construir el servicio: sin fallback silencioso a UTC. */
const validarZonaHoraria = (zona) => {
  const valor = typeof zona === 'string' ? zona.trim() : '';
  if (!valor) throw new Error('REPORT_TIMEZONE no puede estar vacía.');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: valor });
  } catch (error) {
    throw new Error(`REPORT_TIMEZONE no es una zona horaria válida: ${valor}`);
  }
  return valor;
};

const texto = (valor, max = 120) =>
  typeof valor === 'string' && valor.trim() ? valor.trim().slice(0, max) : null;

const entero = (valor) => {
  if (valor === null || valor === undefined || valor === '') return null;
  return Number.isInteger(Number(valor)) ? Number(valor) : null;
};

/** Fecha civil `YYYY-MM-DD` de un instante en la zona de reporte (ya validada). */
const fechaCivilEnZona = (instante, zona) => {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: zona,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instante);
  const valor = (tipo) => (partes.find((parte) => parte.type === tipo) || {}).value || '';
  return `${valor('year').padStart(4, '0')}-${valor('month').padStart(2, '0')}-${valor('day').padStart(2, '0')}`;
};

/** Aritmética civil pura sobre `YYYY-MM-DD` (sin Date ni zona horaria). */
const sumarDiasCiviles = (fecha, dias) => {
  const base = Date.UTC(Number(fecha.slice(0, 4)), Number(fecha.slice(5, 7)) - 1, Number(fecha.slice(8, 10)));
  const resultado = new Date(base + dias * 86400000);
  const anio = resultado.getUTCFullYear();
  const mes = String(resultado.getUTCMonth() + 1).padStart(2, '0');
  const dia = String(resultado.getUTCDate()).padStart(2, '0');
  return `${anio}-${mes}-${dia}`;
};

const cuentaSalida = (fila = {}) => ({
  id: texto(fila.id, 64),
  nombreVisible: texto(fila.nombreVisible, 120) || 'Cuenta sin nombre',
  correoParcial: texto(fila.correoParcial, 120),
  estadoAcceso: fila.estadoAcceso === 'suspended' ? 'suspended' : 'active',
  fechaAlta: texto(fila.fechaAlta, 40),
  version: entero(fila.version) || 1,
});

const catalogoSalida = (fila = {}) => ({
  id: texto(fila.id, 64),
  tipo: texto(fila.tipo, 20),
  clave: texto(fila.clave, 40),
  etiqueta: texto(fila.etiqueta, 80),
  estado: texto(fila.estado, 20),
  mapeoSemantico: texto(fila.mapeoSemantico, 60),
  esValorBase: fila.esValorBase === true,
  version: entero(fila.version) || 1,
  creadoEn: texto(fila.creadoEn, 40),
  actualizadoEn: texto(fila.actualizadoEn, 40),
});

const resultadoEstado = (fila = {}) => ({
  id: texto(fila.id, 64),
  estadoAcceso: fila.estadoAcceso === 'suspended' ? 'suspended' : 'active',
  version: entero(fila.version),
  actualizadoEn: texto(fila.actualizadoEn, 40),
});

/**
 * RN-30: un indicador agregado solo se muestra si al menos 5 cuentas distintas
 * contribuyen a ESE indicador y periodo. Por debajo: valor nulo y motivo, nunca
 * un cero ficticio. `valor: 0` con contribuyentes suficientes es un cero real.
 */
const indicadorProtegido = (medida, umbral = UMBRAL_CONTRIBUYENTES) => {
  const valor = medida ? entero(medida.valor) : null;
  const contribuyentes = (medida && entero(medida.contribuyentes)) || 0;
  if (valor === null) return { valor: null, suprimido: true, motivoSupresion: MOTIVO_SUPRESION };
  if (contribuyentes < umbral) return { valor: null, suprimido: true, motivoSupresion: MOTIVO_SUPRESION };
  return { valor, suprimido: false, motivoSupresion: null };
};

const validarRango = (desde, hasta) => {
  if (!esFechaCivil(desde) || !esFechaCivil(hasta) || desde > hasta) {
    throw errores.validacion('El rango de fechas no es válido.');
  }
  if (diasEntre(desde, hasta) + 1 > RANGO_MAX_DIAS) {
    throw errores.validacion(`El rango admite como máximo ${RANGO_MAX_DIAS} días.`);
  }
};

/**
 * @param {{port:object, ahora?:Function, zona?:string, umbral?:number}} opciones
 */
const createAdminService = ({
  port,
  ahora = () => new Date(),
  zona = process.env.REPORT_TIMEZONE || ZONA_POR_DEFECTO,
  umbral = UMBRAL_CONTRIBUYENTES,
} = {}) => {
  if (!port || typeof port !== 'object') {
    throw new TypeError('createAdminService requiere un port administrativo.');
  }
  // Valida la zona al construir: sin degradación silenciosa a UTC.
  const zonaReporte = validarZonaHoraria(zona);

  const hoy = () => fechaCivilEnZona(ahora(), zonaReporte);

  const rangoDe = (consulta = {}) => {
    if (consulta.periodo !== undefined) {
      const dias = Number(consulta.periodo);
      if (!Number.isInteger(dias) || ![7, 30, 90].includes(dias)) {
        throw errores.validacion('El periodo debe ser 7, 30 o 90 días.');
      }
      const hasta = hoy();
      return { desde: sumarDiasCiviles(hasta, -(dias - 1)), hasta, dias };
    }
    if (consulta.desde !== undefined || consulta.hasta !== undefined) {
      validarRango(consulta.desde, consulta.hasta);
      return { desde: consulta.desde, hasta: consulta.hasta, dias: null };
    }
    const hasta = hoy();
    return { desde: sumarDiasCiviles(hasta, -(PERIODO_POR_DEFECTO - 1)), hasta, dias: PERIODO_POR_DEFECTO };
  };

  const obtenerSesion = async () => {
    const administrador = await port.obtenerSesion();
    if (!administrador) throw errores.accesoDenegado();
    return {
      administrador: {
        id: texto(administrador.id, 64),
        nombreVisible: texto(administrador.nombreVisible, 120) || 'Cuenta administrativa',
        correoParcial: texto(administrador.correoParcial, 120),
        capacidades: [...CAPACIDADES],
      },
    };
  };

  const listarCuentas = async (actor, consulta = {}) => {
    const pagina = entero(consulta.page) || 1;
    const tamano = entero(consulta.pageSize) || 20;
    const resultado = await port.listarCuentas({
      busqueda: texto(consulta.search, 80),
      pagina,
      tamano,
      orden: texto(consulta.sort, 30) || 'fechaAlta_desc',
    });
    const items = Array.isArray(resultado && resultado.items) ? resultado.items : [];
    return {
      items: items.map(cuentaSalida),
      page: pagina,
      pageSize: tamano,
      total: entero(resultado && resultado.total) || 0,
    };
  };

  const cambiarEstadoCuenta = async (actor, id, datos = {}) => {
    // Regla inmediata y explícita: nadie se suspende a sí misma (RF-803).
    // La función SQL repite la comprobación de forma transaccional.
    if (datos.estado === 'suspended' && String(id) === String(actor)) {
      throw errores.autosuspension();
    }
    const resultado = await port.cambiarEstadoCuenta({
      objetivo: id,
      estado: datos.estado,
      motivoCodigo: motivoACodigo(datos.motivo),
      versionEsperada: datos.versionEsperada,
      accionId: datos.accionId,
      actor,
    });
    if (!resultado) throw errores.noEncontrado('No encontramos la cuenta solicitada.');
    return resultadoEstado(resultado);
  };

  const listarCatalogos = async (actor, tipo, consulta = {}) => {
    const pagina = entero(consulta.page) || 1;
    const tamano = entero(consulta.pageSize) || 20;
    const resultado = await port.listarCatalogos({
      tipo,
      busqueda: texto(consulta.search, 80),
      estado: texto(consulta.estado, 20),
      pagina,
      tamano,
    });
    const items = Array.isArray(resultado && resultado.items) ? resultado.items : [];
    return {
      items: items.map(catalogoSalida),
      page: pagina,
      pageSize: tamano,
      total: entero(resultado && resultado.total) || 0,
    };
  };

  const crearCatalogo = async (actor, tipo, datos = {}) => {
    const resultado = await port.crearCatalogo({
      tipo,
      clave: datos.clave,
      etiqueta: datos.etiqueta,
      mapeoSemantico: validarMapeoSemantico(tipo, datos.mapeoSemantico),
      accionId: datos.accionId,
      actor,
    });
    if (!resultado) throw errores.noEncontrado('No encontramos el catálogo solicitado.');
    return catalogoSalida(resultado);
  };

  const actualizarCatalogo = async (actor, tipo, id, datos = {}) => {
    const mapeo = datos.mapeoSemantico === undefined
      ? undefined
      : validarMapeoSemantico(tipo, datos.mapeoSemantico);
    const resultado = await port.actualizarCatalogo({
      tipo,
      id,
      etiqueta: datos.etiqueta,
      mapeoSemantico: mapeo,
      estado: datos.estado,
      motivoCodigo: datos.motivo === undefined ? undefined : motivoACodigo(datos.motivo),
      versionEsperada: datos.versionEsperada,
      accionId: datos.accionId,
      actor,
    });
    if (!resultado) throw errores.noEncontrado('No encontramos el catálogo solicitado.');
    return catalogoSalida(resultado);
  };

  const resumenEstadisticas = async (actor, consulta = {}) => {
    const rango = rangoDe(consulta);
    const datos = await port.resumenEstadisticas({
      desde: rango.desde,
      hasta: rango.hasta,
      zona: zonaReporte,
    });
    const registradas = entero(datos && datos.cuentasRegistradas);
    const activas = entero(datos && datos.cuentasActivas);
    const suspendidas = entero(datos && datos.cuentasSuspendidas);
    // Un fallo o una respuesta incompleta NUNCA se convierte en cero (RN-30).
    if (registradas === null || activas === null || suspendidas === null) {
      throw errores.servicioNoDisponible();
    }
    return {
      zona: zonaReporte,
      desde: rango.desde,
      hasta: rango.hasta,
      actualizadoEn: ahora().toISOString(),
      indicadores: {
        cuentasRegistradas: {
          valor: registradas,
          suprimido: false,
          motivoSupresion: null,
        },
        // Estado de acceso: agregado de gestión de cuentas, no historial de
        // hábitos; no está sujeto al umbral (contrato §5.7).
        cuentasPorEstado: {
          activas,
          suspendidas,
        },
        prendasActivas: indicadorProtegido(datos && datos.prendasActivas, umbral),
        outfitsGuardados: indicadorProtegido(datos && datos.outfitsGuardados, umbral),
        planificacionesVigentes: indicadorProtegido(datos && datos.planificacionesVigentes, umbral),
        usosConfirmados: indicadorProtegido(datos && datos.usosConfirmados, umbral),
      },
    };
  };

  return {
    obtenerSesion,
    listarCuentas,
    cambiarEstadoCuenta,
    listarCatalogos,
    crearCatalogo,
    actualizarCatalogo,
    resumenEstadisticas,
    rangoDe,
  };
};

module.exports = {
  createAdminService,
  indicadorProtegido,
  fechaCivilEnZona,
  sumarDiasCiviles,
  validarZonaHoraria,
  motivoACodigo,
  MOTIVO_CODIGOS,
  validarMapeoSemantico,
  ROLES_CANONICOS_CATEGORIA,
  CAPACIDADES,
  UMBRAL_CONTRIBUYENTES,
  ZONA_POR_DEFECTO,
  RANGO_MAX_DIAS,
};
