'use strict';

/**
 * TASK-090 — adaptador Supabase del puerto de maquillaje.
 *
 * Cliente POR PETICIÓN con `Authorization: Bearer <jwt>` para que RLS aplique
 * (políticas `auth.uid() = user_id` de la migración TASK-086). Nunca se usa
 * service_role, nunca se acepta un dueño del cuerpo: el `owner` se fija con el
 * `userId` verificado y se repite en cada filtro como defensa en profundidad.
 * No se expone operación de borrado físico: la baja es `activa=false`.
 */

const { createClient } = require('@supabase/supabase-js');
const env = require('../config/env');
const { isSupabaseConfigured } = require('../config/supabase');
const { errores } = require('./makeup.errors');

const TABLA = 'makeup_products';

const defaultClientFactory = (jwt) => {
  if (!isSupabaseConfigured() || typeof jwt !== 'string' || jwt.length === 0) {
    throw errores.servicioNoDisponible();
  }
  return createClient(env.supabaseUrl, env.supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${jwt}` } },
  });
};

/**
 * @param {{jwt:string, userId:string, clientFactory?:Function, ahora?:Function}} opciones
 */
const createMakeupPort = ({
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

  const assertOwner = (recibido) => {
    if (recibido !== undefined && recibido !== null && String(recibido) !== owner) {
      throw errores.identidad();
    }
  };

  const leer = async (consulta) => {
    const { data, error } = await consulta;
    if (error) throw error;
    return Array.isArray(data) ? data : [];
  };

  const escribir = async (consulta) => {
    const { data, error } = await consulta;
    if (error) throw error;
    return Array.isArray(data) ? data : [];
  };

  const listProducts = async (recibido, filtro = {}) => {
    assertOwner(recibido);
    let consulta = client().from(TABLA).select('*').eq('user_id', owner);
    if (filtro && typeof filtro.categoria === 'string' && filtro.categoria) {
      consulta = consulta.eq('categoria', filtro.categoria);
    }
    if (filtro && typeof filtro.activa === 'boolean') {
      consulta = consulta.eq('activa', filtro.activa);
    }
    return leer(consulta.order('creado_en', { ascending: false }));
  };

  const insertProduct = async (datos) => {
    if (!datos || String(datos.user_id) !== owner) throw errores.identidad();
    const filas = await escribir(client().from(TABLA).insert(datos).select('*'));
    return filas[0] || null;
  };

  const updateProduct = async (recibido, id, patch) => {
    assertOwner(recibido);
    const identificador = typeof id === 'string' || typeof id === 'number' ? String(id) : '';
    if (!identificador) return null;
    const filas = await escribir(
      client().from(TABLA)
        .update(patch)
        .eq('user_id', owner)
        .eq('id', identificador)
        .select('*'),
    );
    return filas[0] || null;
  };

  return { listProducts, insertProduct, updateProduct, ahora };
};

module.exports = { createMakeupPort, defaultClientFactory, TABLA };
