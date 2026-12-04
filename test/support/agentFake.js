'use strict';

/** Cliente Supabase simulado, SIN red: aplica el filtro de propietario como si RLS estuviera activo. */

const makeState = () => ({
  tokens: {}, // jwt simulado -> usuario del claim
  tables: {
    garments: [],
    preference_model: [],
    outfit_feedback: [],
    agent_decision_log: [],
  },
});

// `garments.activa` es `bool not null default true` en Supabase: el doble
// replica ese default para que una ficha sin el campo explícito siga siendo
// una prenda activa. `activa: false` explícito simula la baja lógica.
const garment = (id, userId, extra = {}) => ({
  id,
  user_id: userId,
  nombre: id,
  categoria: 'superior',
  activa: true,
  disponible: true,
  ...extra,
});

const createFakeClientFactory = (state) => {
  const calls = [];
  let reloj = 0;

  const factory = (jwt) => {
    calls.push({ jwt });
    const jwtUser = state.tokens[jwt];

    const coincide = (row, filters) => {
      const solicitado = filters.user_id;
      if (solicitado !== undefined && String(solicitado) !== String(jwtUser)) return false;
      if (row.user_id !== undefined && String(row.user_id) !== String(jwtUser)) return false;
      return Object.entries(filters).every(([key, value]) => String(row[key]) === String(value));
    };

    const filterRows = (table, filters) => (state.tables[table] || []).filter((row) => coincide(row, filters));

    const selectBuilder = (table) => {
      const filters = {};
      const ordenes = [];
      const resuelve = () => {
        let filas = filterRows(table, filters);
        if (ordenes.length > 0) {
          filas = filas.slice().sort((a, b) => {
            for (const { columna, ascendente } of ordenes) {
              const av = a[columna] === undefined || a[columna] === null ? '' : String(a[columna]);
              const bv = b[columna] === undefined || b[columna] === null ? '' : String(b[columna]);
              if (av < bv) return ascendente ? -1 : 1;
              if (av > bv) return ascendente ? 1 : -1;
            }
            return 0;
          });
        }
        return filas;
      };
      const builder = {
        select() { return builder; },
        eq(field, value) { filters[field] = String(value); return builder; },
        order(columna, opciones = {}) {
          ordenes.push({ columna, ascendente: opciones.ascending !== false });
          return builder;
        },
        limit(count) {
          return Promise.resolve({ data: resuelve().slice(0, count), error: null });
        },
        maybeSingle() {
          return Promise.resolve({ data: resuelve()[0] || null, error: null });
        },
        then(resolve, reject) {
          return Promise.resolve({ data: resuelve(), error: null }).then(resolve, reject);
        },
      };
      return builder;
    };

    const writeGuard = (payload) => {
      if (payload && payload.user_id !== undefined && String(payload.user_id) !== String(jwtUser)) {
        return { error: new Error('RLS rechazó la escritura') };
      }
      return null;
    };

    /** Resultado de escritura signed-by-thenable: admite `await` y `.select()`. */
    const writeResult = (filas, error = null) => {
      const builder = {
        select() { return builder; },
        maybeSingle() { return Promise.resolve({ data: filas[0] || null, error }); },
        single() { return Promise.resolve({ data: filas[0] || null, error }); },
        then(resolve, reject) {
          return Promise.resolve({ data: filas, error }).then(resolve, reject);
        },
      };
      return builder;
    };

    const insert = (table, payload) => {
      const guard = writeGuard(payload);
      if (guard) return writeResult([], guard.error);
      state.tables[table] = state.tables[table] || [];
      reloj += 1;
      const fila = {
        id: `row-${state.tables[table].length + 1}`,
        created_at: new Date(1700000000000 + reloj * 1000).toISOString(),
        ...payload,
      };
      state.tables[table].push(fila);
      return writeResult([fila]);
    };

    const upsert = (table, payload, opciones = {}) => {
      const guard = writeGuard(payload);
      if (guard) return writeResult([], guard.error);
      const filas = state.tables[table] || (state.tables[table] = []);
      const columnas = typeof opciones.onConflict === 'string'
        ? opciones.onConflict.split(',').map((valor) => valor.trim())
        : ['user_id'];
      const indice = filas.findIndex((fila) =>
        columnas.every((columna) => String(fila[columna]) === String(payload[columna])));
      if (indice >= 0) {
        if (opciones.ignoreDuplicates) return writeResult([filas[indice]]);
        filas[indice] = { ...filas[indice], ...payload };
        return writeResult([filas[indice]]);
      }
      reloj += 1;
      const fila = { created_at: new Date(1700000000000 + reloj * 1000).toISOString(), ...payload };
      filas.push(fila);
      return writeResult([fila]);
    };

    const update = (table, patch) => {
      const filters = {};
      const builder = {
        eq(field, value) { filters[field] = String(value); return builder; },
        select() { return builder; },
        then(resolve, reject) {
          const afectadas = (state.tables[table] || [])
            .filter((fila) => coincide(fila, filters))
            .map((fila) => Object.assign(fila, patch));
          return Promise.resolve({ data: afectadas, error: null }).then(resolve, reject);
        },
      };
      return builder;
    };

    const remove = (table) => {
      const filters = {};
      const builder = {
        eq(field, value) { filters[field] = String(value); return builder; },
        select() { return builder; },
        then(resolve, reject) {
          const actuales = state.tables[table] || [];
          const borradas = actuales.filter((fila) => coincide(fila, filters));
          if (borradas.length > 0) {
            state.tables[table] = actuales.filter((fila) => !coincide(fila, filters));
          }
          return Promise.resolve({ data: borradas, error: null }).then(resolve, reject);
        },
      };
      return builder;
    };

    return {
      from(table) {
        return {
          select() { return selectBuilder(table); },
          insert(payload) { return insert(table, payload); },
          upsert(payload, opciones) { return upsert(table, payload, opciones); },
          update(patch) { return update(table, patch); },
          delete() { return remove(table); },
        };
      },
    };
  };

  factory.calls = calls;
  return factory;
};

module.exports = { makeState, garment, createFakeClientFactory };
