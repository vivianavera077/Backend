'use strict';

/**
 * TASK-090 — servicios del inventario de maquillaje propio (AMM-01…04).
 *
 * El propietario SIEMPRE llega como `userId` ya verificado por el JWT; el
 * servicio nunca lee una identidad del cuerpo. El puerto (`port`) es inyectable
 * para probar sin red y es el único que habla con Supabase.
 *
 * Seguridad de salida: se devuelve `fotoPath` (referencia opaca para resolver
 * con una URL firmada en Flutter), NUNCA `foto_path` crudo, URL de Storage,
 * `user_id` ni dato de otra cuenta. `DELETE` nunca se expone: la baja es
 * `activa=false` y conserva fila y foto.
 */

const { CATEGORIAS_SET, DISPONIBILIDADES, HEX_COLOR, LIMITES } = require('./makeup.constants');
const { errores } = require('./makeup.errors');

const texto = (valor, max = 120) =>
  typeof valor === 'string' && valor.trim() ? valor.trim().slice(0, max) : '';

const exigirOwner = (userId) => {
  if (typeof userId !== 'string' || !userId.trim()) throw errores.identidad();
  return userId.trim();
};

const ahoraDe = (port) => (typeof port.ahora === 'function' ? port.ahora() : new Date().toISOString());

const categoriaValida = (valor, lanzar = true) => {
  const token = texto(valor, 40).toLowerCase();
  if (!CATEGORIAS_SET.has(token)) {
    if (lanzar) throw errores.validacion('Elige una categoría válida para el producto.');
    return 'otro';
  }
  return token;
};

const disponibleValido = (valor) => (DISPONIBILIDADES.includes(valor) ? valor : 'no_disponible');

const hexValido = (valor) => {
  const hex = texto(valor, 7);
  return HEX_COLOR.test(hex) ? hex : null;
};

const tonosSeguros = (valor) => (Array.isArray(valor)
  ? valor.map((tono) => texto(tono, LIMITES.tono)).filter(Boolean).slice(0, LIMITES.tonos)
  : []);

/** Proyección pública: sin dueño, sin ruta interna y sin metadatos de conexión. */
const mapearProducto = (fila) => ({
  id: texto(fila && fila.id, LIMITES.id),
  categoria: categoriaValida(fila && fila.categoria, false),
  nombre: texto(fila && fila.nombre, LIMITES.nombre),
  color: texto(fila && fila.color, LIMITES.color),
  color_hex: hexValido(fila && fila.color_hex),
  acabado: texto(fila && fila.acabado, LIMITES.acabado),
  disponibilidad: disponibleValido(fila && fila.disponibilidad),
  tonos: tonosSeguros(fila && fila.tonos),
  fotoPath: texto(fila && fila.foto_path, LIMITES.fotoPath) || null,
  activa: Boolean(fila && fila.activa === true),
  creadoEn: texto((fila && (fila.creado_en || fila.created_at)), 40) || null,
  actualizadoEn: texto((fila && (fila.actualizado_en || fila.updated_at)), 40) || null,
});

/**
 * @param {{port: object}} opciones puerto Supabase-like inyectable
 */
const createMakeupService = ({ port } = {}) => {
  if (!port || typeof port !== 'object'
      || typeof port.listProducts !== 'function'
      || typeof port.insertProduct !== 'function'
      || typeof port.updateProduct !== 'function') {
    throw new TypeError('El servicio de maquillaje necesita un puerto inyectado.');
  }

  const listar = async (userId, filtro = {}) => {
    const owner = exigirOwner(userId);
    const consulta = {};
    const categoria = texto(filtro.categoria, 40).toLowerCase();
    if (categoria) consulta.categoria = categoria;
    if (typeof filtro.activa === 'boolean') consulta.activa = filtro.activa;
    const filas = await port.listProducts(owner, consulta);
    return filas.map(mapearProducto);
  };

  const crear = async (userId, datos = {}) => {
    const owner = exigirOwner(userId);
    const nombre = texto(datos.nombre, LIMITES.nombre);
    if (!nombre) throw errores.validacion('Escribe el nombre del producto.');
    const ahora = ahoraDe(port);
    const fila = await port.insertProduct({
      user_id: owner,
      categoria: categoriaValida(datos.categoria),
      nombre,
      color: texto(datos.color, LIMITES.color) || null,
      color_hex: hexValido(datos.color_hex),
      acabado: texto(datos.acabado, LIMITES.acabado) || null,
      disponibilidad: disponibleValido(
        datos.disponibilidad === undefined ? 'disponible' : datos.disponibilidad,
      ),
      foto_path: texto(datos.fotoPath !== undefined ? datos.fotoPath : datos.foto_path,
        LIMITES.fotoPath) || null,
      tonos: tonosSeguros(datos.tonos),
      activa: datos.activa === undefined ? true : datos.activa === true,
      creado_en: ahora,
      actualizado_en: ahora,
    });
    if (!fila) throw errores.servicioNoDisponible();
    return mapearProducto(fila);
  };

  const actualizar = async (userId, id, cambios = {}) => {
    const owner = exigirOwner(userId);
    const identificador = texto(id, LIMITES.id);
    if (!identificador) throw errores.validacion('No pudimos identificar el producto.');
    const patch = {};

    if (Object.prototype.hasOwnProperty.call(cambios, 'categoria')) {
      patch.categoria = categoriaValida(cambios.categoria);
    }
    if (Object.prototype.hasOwnProperty.call(cambios, 'nombre')) {
      const nombre = texto(cambios.nombre, LIMITES.nombre);
      if (!nombre) throw errores.validacion('El nombre del producto no puede quedar vacío.');
      patch.nombre = nombre;
    }
    if (Object.prototype.hasOwnProperty.call(cambios, 'color')) {
      patch.color = texto(cambios.color, LIMITES.color) || null;
    }
    if (Object.prototype.hasOwnProperty.call(cambios, 'color_hex')) {
      patch.color_hex = hexValido(cambios.color_hex);
    }
    if (Object.prototype.hasOwnProperty.call(cambios, 'acabado')) {
      patch.acabado = texto(cambios.acabado, LIMITES.acabado) || null;
    }
    if (Object.prototype.hasOwnProperty.call(cambios, 'disponibilidad')) {
      patch.disponibilidad = disponibleValido(cambios.disponibilidad);
    }
    if (Object.prototype.hasOwnProperty.call(cambios, 'tonos')) {
      patch.tonos = tonosSeguros(cambios.tonos);
    }
    if (Object.prototype.hasOwnProperty.call(cambios, 'fotoPath')
        || Object.prototype.hasOwnProperty.call(cambios, 'foto_path')) {
      const valor = Object.prototype.hasOwnProperty.call(cambios, 'fotoPath')
        ? cambios.fotoPath : cambios.foto_path;
      patch.foto_path = texto(valor, LIMITES.fotoPath) || null;
    }
    if (Object.prototype.hasOwnProperty.call(cambios, 'activa')) {
      patch.activa = cambios.activa === true;
    }
    if (Object.keys(patch).length === 0) {
      throw errores.validacion('Indica al menos un cambio del producto.');
    }
    patch.actualizado_en = ahoraDe(port);

    const fila = await port.updateProduct(owner, identificador, patch);
    if (!fila) throw errores.noEncontrado();
    return mapearProducto(fila);
  };

  /**
   * AMM-04: baja lógica. Nunca borra la fila ni la foto; al ser idempotente,
   * repetir la operación conserva el mismo resultado.
   */
  const darDeBaja = async (userId, id) => {
    const owner = exigirOwner(userId);
    const identificador = texto(id, LIMITES.id);
    if (!identificador) throw errores.validacion('No pudimos identificar el producto.');
    const fila = await port.updateProduct(owner, identificador, {
      activa: false,
      actualizado_en: ahoraDe(port),
    });
    if (!fila) throw errores.noEncontrado();
    return { id: texto(fila.id, LIMITES.id), activa: false, baja: true };
  };

  return { listar, crear, actualizar, darDeBaja, mapearProducto };
};

module.exports = { createMakeupService, mapearProducto };
