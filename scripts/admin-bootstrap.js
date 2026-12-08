#!/usr/bin/env node
'use strict';

/**
 * TASK-122 / CT-ADM-01 §9 — aprovisionamiento técnico de administradoras.
 *
 * Uso (fuera del panel, por la operadora técnica):
 *   node scripts/admin-bootstrap.js --email <correo>            # simulación (por defecto)
 *   node scripts/admin-bootstrap.js --email <correo> --apply    # concede
 *   node scripts/admin-bootstrap.js --email <correo> --revoke   # revoca (con --apply)
 *
 * Reglas:
 * - Requiere SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY SOLO en el entorno del
 *   operador. Nunca se imprimen ni se guardan en el repositorio.
 * - Sin `--apply` no escribe nada (dry-run por defecto).
 * - Nunca muestra el correo completo ni el UUID de la cuenta.
 * - La escritura es UNA RPC transaccional (`admin_bootstrap_membresia`,
 *   ejecutable solo por service_role): membresía y auditoría se confirman o
 *   revierten juntas. No se hacen upserts sueltos desde el script.
 * - RNF-34: el texto de --motivo se clasifica en un código cerrado; el texto
 *   libre nunca se persiste.
 * - No existe endpoint público ni formulario de alta de administradoras.
 */

const { createClient } = require('@supabase/supabase-js');
const { motivoACodigo, MOTIVO_CODIGOS } = require('../src/services/admin.service');

const ESTADO_CONCEDIDO = 'activo';
const ESTADO_REVOCADO = 'revocado';
const MOTIVO_POR_DEFECTO = 'operacion_tecnica';

/** Forma parcial del contrato: primera letra + *** + dominio completo. */
const enmascararCorreo = (correo) => {
  const valor = typeof correo === 'string' ? correo.trim() : '';
  const arroba = valor.indexOf('@');
  if (!valor || arroba < 1) return null;
  const local = valor.slice(0, arroba);
  const dominio = valor.slice(arroba + 1);
  return local.length <= 1 ? `***@${dominio}` : `${local.slice(0, 1)}***@${dominio}`;
};

/**
 * Interpreta los argumentos. Devuelve `{ ok:true, opciones }` o
 * `{ ok:false, error }` con un mensaje en español.
 */
const parseArgs = (argv = []) => {
  const opciones = { email: '', apply: false, revoke: false, motivo: MOTIVO_POR_DEFECTO };
  for (let indice = 0; indice < argv.length; indice += 1) {
    const arg = argv[indice];
    if (arg === '--email') {
      opciones.email = String(argv[indice + 1] || '').trim();
      indice += 1;
    } else if (arg === '--apply') {
      opciones.apply = true;
    } else if (arg === '--revoke') {
      opciones.revoke = true;
    } else if (arg === '--motivo') {
      opciones.motivo = String(argv[indice + 1] || MOTIVO_POR_DEFECTO).trim() || MOTIVO_POR_DEFECTO;
      indice += 1;
    } else if (arg === '--help' || arg === '-h') {
      return { ok: true, opciones: { ...opciones, ayuda: true } };
    } else {
      return { ok: false, error: `Argumento no reconocido: ${arg}` };
    }
  }
  if (!opciones.email && !opciones.ayuda) {
    return { ok: false, error: 'Falta --email <correo>.' };
  }
  if (opciones.revoke && !opciones.apply) {
    return { ok: false, error: '--revoke requiere --apply para ejecutarse.' };
  }
  return { ok: true, opciones };
};

const textoAyuda = [
  'Uso: node scripts/admin-bootstrap.js --email <correo> [--apply] [--revoke] [--motivo <texto>]',
  '  Sin --apply solo simula el cambio (dry-run).',
  `  Códigos de motivo admitidos en auditoría: ${MOTIVO_CODIGOS.join(', ')}.`,
  '  Requiere SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY en el entorno del operador.',
].join('\n');

/** Busca una cuenta por correo con la API administrativa de Auth (paginada). */
const buscarUsuarioPorCorreo = async (cliente, correo, { porPagina = 200, maximoPaginas = 50 } = {}) => {
  const objetivo = correo.trim().toLowerCase();
  for (let pagina = 1; pagina <= maximoPaginas; pagina += 1) {
    const { data, error } = await cliente.auth.admin.listUsers({ page: pagina, perPage: porPagina });
    if (error) throw new Error('No se pudo consultar la lista de cuentas.');
    const usuarios = (data && data.users) || [];
    const encontrado = usuarios.find((usuario) => (usuario.email || '').toLowerCase() === objetivo);
    if (encontrado) return encontrado;
    if (usuarios.length < porPagina) return null;
  }
  return null;
};

/**
 * Construye la única llamada de escritura del bootstrap. Función pura para
 * probar que el texto libre del motivo se reduce a un código cerrado.
 */
const construirLlamadaBootstrap = ({ userId, estado, accionId, motivo }) => ({
  funcion: 'admin_bootstrap_membresia',
  parametros: {
    p_objetivo: userId,
    p_estado: estado,
    p_accion_id: accionId,
    p_motivo_codigo: motivoACodigo(motivo),
  },
});

/**
 * Ejecuta la RPC transaccional. Un error no deja escrituras parciales porque
 * membresía y auditoría viven en la misma función SQL.
 */
const aplicarBootstrap = async (cliente, llamada) => {
  const { data, error } = await cliente.rpc(llamada.funcion, llamada.parametros);
  if (error) return { ok: false };
  return { ok: true, data };
};

const main = async () => {
  const analisis = parseArgs(process.argv.slice(2));
  if (!analisis.ok) {
    console.error(analisis.error);
    console.error(textoAyuda);
    process.exitCode = 2;
    return;
  }
  const { opciones } = analisis;
  if (opciones.ayuda) {
    console.log(textoAyuda);
    return;
  }

  const url = process.env.SUPABASE_URL || '';
  const clave = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !clave) {
    console.error('Faltan SUPABASE_URL y/o SUPABASE_SERVICE_ROLE_KEY en el entorno del operador.');
    process.exitCode = 2;
    return;
  }

  const cliente = createClient(url, clave, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });

  const correoParcial = enmascararCorreo(opciones.email);
  const usuario = await buscarUsuarioPorCorreo(cliente, opciones.email);
  if (!usuario) {
    console.log(`No existe una cuenta con el correo ${correoParcial || 'indicado'}.`);
    process.exitCode = 1;
    return;
  }

  const { data: membresia, error: errorMembresia } = await cliente
    .from('admin_memberships')
    .select('user_id, estado')
    .eq('user_id', usuario.id)
    .maybeSingle();
  if (errorMembresia) {
    console.error('No se pudo leer la membresía actual.');
    process.exitCode = 1;
    return;
  }

  const estadoDeseado = opciones.revoke ? ESTADO_REVOCADO : ESTADO_CONCEDIDO;
  const estadoActual = membresia ? membresia.estado : null;
  const accion = opciones.revoke ? 'revocar' : 'conceder';
  console.log(`Cuenta: ${correoParcial}`);
  console.log(`Membresía actual: ${estadoActual || 'sin membresía'}`);
  console.log(`Acción: ${accion} → ${estadoDeseado} (motivo: ${motivoACodigo(opciones.motivo)})`);

  if (estadoActual === estadoDeseado) {
    console.log('Sin cambios: la membresía ya está en el estado deseado.');
    return;
  }

  if (!opciones.apply) {
    console.log('Simulación: no se escribió nada. Añade --apply para ejecutar.');
    return;
  }

  const llamada = construirLlamadaBootstrap({
    userId: usuario.id,
    estado: estadoDeseado,
    accionId: require('node:crypto').randomUUID(),
    motivo: opciones.motivo,
  });
  const resultado = await aplicarBootstrap(cliente, llamada);
  if (!resultado.ok) {
    console.error('La operación de bootstrap falló; no se aplicó ningún cambio parcial.');
    process.exitCode = 1;
    return;
  }

  console.log(`Membresía ${estadoDeseado} registrada con auditoría en una sola transacción.`);
};

if (require.main === module) {
  main().catch(() => {
    // Sin rastros ni credenciales en el mensaje.
    console.error('La operación de bootstrap falló.');
    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs,
  enmascararCorreo,
  buscarUsuarioPorCorreo,
  construirLlamadaBootstrap,
  aplicarBootstrap,
  textoAyuda,
};
