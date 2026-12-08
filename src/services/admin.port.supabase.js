'use strict';

/**
 * TASK-122 — adaptador Supabase del API administrativo.
 *
 * DECISIÓN DE AUTORIZACIÓN (CT-ADM-01 §7):
 * - Se usa el cliente con `Authorization: Bearer <jwt>` de la persona y RPCs
 *   `SECURITY DEFINER` con `search_path` fijado y comprobación interna de
 *   `auth.uid()`, cuenta activa y membresía. NUNCA `service_role` para atender
 *   peticiones del panel.
 * - La credencial privilegiada queda limitada al procedimiento técnico
 *   `scripts/admin-bootstrap.js`, que se ejecuta fuera del panel y no forma
 *   parte de la API.
 * - Cada función devuelve JSON ya filtrado; el backend aplica además su lista
 *   blanca de campos (nunca la fila completa).
 */

const { createClient } = require('@supabase/supabase-js');
const env = require('../config/env');
const { isSupabaseConfigured } = require('../config/supabase');
const { errores } = require('./admin.errors');

const defaultClientFactory = (jwt) => {
  if (!isSupabaseConfigured() || typeof jwt !== 'string' || jwt.trim().length === 0) {
    throw errores.servicioNoDisponible();
  }
  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${jwt.trim()}` } },
  });
};

/**
 * Traduce el error de una RPC a un error del contrato. Las funciones SQL
 * lanzan `raise exception '<CODIGO>' using detail = '<dato mínimo>'`; el
 * detalle nunca contiene correos, tokens ni datos privados.
 */
const mapearError = (error) => {
  const mensaje = String((error && error.message) || '');
  const codigo = mensaje.split(':')[0].trim();
  const detalle = error && error.details !== undefined && error.details !== null
    ? String(error.details) : '';
  switch (codigo) {
    case 'ADMIN_ACCESS_DENIED':
      return errores.accesoDenegado();
    case 'ACCOUNT_SUSPENDED':
      return errores.cuentaSuspendida();
    case 'NOT_FOUND':
      return errores.noEncontrado();
    case 'VERSION_CONFLICT': {
      const version = Number.parseInt(detalle, 10);
      return errores.conflictoVersion(Number.isInteger(version) ? version : undefined);
    }
    case 'SELF_SUSPENSION':
      return errores.autosuspension();
    case 'LAST_ADMIN':
      return errores.ultimoAdministrador();
    case 'IDEMPOTENCY_CONFLICT':
      return errores.conflictoIdempotencia();
    case 'CLAVE_DUPLICADA':
      return errores.claveDuplicada();
    case 'CATALOG_BASE_PROTECTED':
      return errores.catalogoBaseProtegido();
    case 'CATALOG_MAPEO_PROTEGIDO':
      return errores.validacion('El mapeo semántico de un valor ya publicado no se puede cambiar; crea un valor nuevo.');
    case 'VALIDATION_ERROR':
      return errores.validacion();
    case '23505':
      return errores.claveDuplicada();
    default:
      // Fallo de red, permisos o esquema: se falla cerrado sin filtrar detalles.
      return errores.servicioNoDisponible();
  }
};

const llamarRpc = async (cliente, nombre, parametros) => {
  const { data, error } = await cliente.rpc(nombre, parametros);
  if (error) throw mapearError(error);
  return data;
};

/**
 * @param {{jwt:string, clientFactory?:Function}} opciones
 */
const createAdminPort = ({ jwt = '', clientFactory = defaultClientFactory } = {}) => {
  let cliente = null;
  const client = () => {
    if (!cliente) cliente = clientFactory(jwt);
    return cliente;
  };

  return {
    obtenerSesion: () => llamarRpc(client(), 'admin_sesion_actual', {}),
    listarCuentas: ({ busqueda, pagina, tamano, orden }) => llamarRpc(client(), 'admin_listar_cuentas', {
      p_busqueda: busqueda || null,
      p_pagina: pagina,
      p_tamano: tamano,
      p_orden: orden,
    }),
    cambiarEstadoCuenta: ({ objetivo, estado, motivoCodigo, versionEsperada, accionId }) =>
      llamarRpc(client(), 'admin_actualizar_estado_cuenta', {
        p_objetivo: objetivo,
        p_estado: estado,
        p_motivo_codigo: motivoCodigo,
        p_version_esperada: versionEsperada,
        p_accion_id: accionId,
      }),
    listarCatalogos: ({ tipo, busqueda, estado, pagina, tamano }) => llamarRpc(client(), 'admin_listar_catalogos', {
      p_tipo: tipo,
      p_busqueda: busqueda || null,
      p_estado: estado || null,
      p_pagina: pagina,
      p_tamano: tamano,
    }),
    crearCatalogo: ({ tipo, clave, etiqueta, mapeoSemantico, accionId }) =>
      llamarRpc(client(), 'admin_crear_catalogo', {
        p_tipo: tipo,
        p_clave: clave,
        p_etiqueta: etiqueta,
        p_mapeo_semantico: mapeoSemantico,
        p_accion_id: accionId,
      }),
    actualizarCatalogo: ({ tipo, id, etiqueta, mapeoSemantico, estado, motivoCodigo, versionEsperada, accionId }) =>
      llamarRpc(client(), 'admin_actualizar_catalogo', {
        p_tipo: tipo,
        p_id: id,
        p_etiqueta: etiqueta,
        p_mapeo_semantico: mapeoSemantico,
        p_estado: estado,
        p_motivo_codigo: motivoCodigo,
        p_version_esperada: versionEsperada,
        p_accion_id: accionId,
      }),
    resumenEstadisticas: ({ desde, hasta, zona }) => llamarRpc(client(), 'admin_resumen_estadisticas', {
      p_desde: desde,
      p_hasta: hasta,
      p_zona: zona,
    }),
  };
};

module.exports = { createAdminPort, mapearError };
