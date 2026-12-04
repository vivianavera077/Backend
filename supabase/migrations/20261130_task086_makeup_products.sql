-- =====================================================================
-- TASK-086 — Ampliación de M5: registro de productos de maquillaje propios.
-- ANEXO: docs/orquestacion/ANEXO_AMPLIACION_MAQUILLAJE_PROPIO.md
-- DERCAS: M5 RF-501…RF-507 PERMANECEN INTACTOS. Esta tabla es una
--         ampliación documentada, con aprobación académica pendiente.
-- ESTADO: AUTORIZADA POR VIVIANA EL 30-11-2026; ejecutar tras respaldo y
-- verificación de reversión. Aprobación académica de AMM-01…04 pendiente.
-- La herramienta de migraciones debe envolverla en una transacción.
-- No contiene datos reales, fotos ni credenciales.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Tabla de fichas de maquillaje propias.
--    Una fila = un producto declarado por la usuaria autenticada.
--    `categoria` y `disponibilidad` son vocabulario controlado; el color es
--    una SUGERENCIA editable, nunca una clasificación automática por visión.
--    `tonos text[]` permite guardar la paleta de un producto (por ejemplo,
--    una paleta de sombras) sin inventar piezas ni marcas.
--    `activa = false` es la baja lógica: NO se borra la fila ni su foto.
-- ---------------------------------------------------------------------
create table if not exists public.makeup_products (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  categoria text not null,
  nombre text not null,
  color text,
  color_hex text,
  acabado text,
  disponibilidad text not null default 'disponible',
  foto_path text,
  tonos text[] not null default '{}',
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  activa boolean not null default true,

  constraint makeup_products_categoria_check
    check (categoria in ('labial', 'sombras', 'rubor', 'delineador',
                         'mascara', 'iluminador', 'base', 'otro')),
  -- Autorizado por Viviana: estados 'disponible' y 'no_disponible'.
  -- La baja lógica (`activa=false`) es INDEPENDIENTE de este estado.
  constraint makeup_products_disponibilidad_check
    check (disponibilidad in ('disponible', 'no_disponible')),
  constraint makeup_products_color_hex_check
    check (color_hex is null or color_hex ~ '^#[0-9A-Fa-f]{6}$'),
  constraint makeup_products_nombre_limite
    check (char_length(nombre) between 1 and 120),
  constraint makeup_products_color_limite
    check (color is null or char_length(color) <= 60),
  constraint makeup_products_acabado_limite
    check (acabado is null or char_length(acabado) <= 60),
  constraint makeup_products_tonos_limite
    check (cardinality(tonos) <= 24)
);

comment on table public.makeup_products is
  'TASK-086: productos de maquillaje propios de la usuaria; ampliación de M5 pendiente de aprobación académica.';
comment on column public.makeup_products.categoria is
  'Categoría declarada manualmente; sin reconocimiento automático por visión (DERCAS §6).';
comment on column public.makeup_products.color_hex is
  'Propuesta de color corregible por la persona; formato #RRGGBB.';
comment on column public.makeup_products.foto_path is
  'Ruta de Storage PRIVADO, nunca una URL pública ni permanente. Sin buckets públicos.';
comment on column public.makeup_products.tonos is
  'Paleta declarada por la usuaria (RF-503); máximo 24 entradas.';
comment on column public.makeup_products.activa is
  'Baja lógica: false retira la ficha sin borrado físico.';

-- ---------------------------------------------------------------------
-- 2) Índices por usuario y por usuario+categoría (consulta del agente y
--    listados filtrados). No se indexa `foto_path` ni dato sensible.
-- ---------------------------------------------------------------------
create index if not exists makeup_products_usuario_idx
  on public.makeup_products (user_id);

create index if not exists makeup_products_usuario_categoria_idx
  on public.makeup_products (user_id, categoria);

create index if not exists makeup_products_usuario_activa_idx
  on public.makeup_products (user_id, activa);

-- ---------------------------------------------------------------------
-- 3) RLS. `TO authenticated` SIEMPRE acompañado del predicado de propiedad;
--    SELECT explícito para que UPDATE/DELETE puedan ver la fila; UPDATE con
--    USING y WITH CHECK para impedir reasignar `user_id` (skill supabase).
--    Sin SECURITY DEFINER, sin vistas que sorteen RLS y sin service_role.
--    La política de DELETE cubre RLS por completeness, pero el contrato de
--    producto NO expone borrado físico: la baja es `activa = false`.
-- ---------------------------------------------------------------------
alter table public.makeup_products enable row level security;

drop policy if exists makeup_products_select_own on public.makeup_products;
create policy makeup_products_select_own on public.makeup_products
  for select to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists makeup_products_insert_own on public.makeup_products;
create policy makeup_products_insert_own on public.makeup_products
  for insert to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists makeup_products_update_own on public.makeup_products;
create policy makeup_products_update_own on public.makeup_products
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists makeup_products_delete_own on public.makeup_products;
create policy makeup_products_delete_own on public.makeup_products
  for delete to authenticated
  using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------
-- 4) Privilegios: anon sin acceso; authenticated solo con RLS activa.
--    El propietario se deriva del JWT en el backend; nunca se acepta un
--    `user_id` enviado por el cliente como fuente de autorización.
-- ---------------------------------------------------------------------
revoke all on public.makeup_products from anon, public;
grant select, insert, update, delete on public.makeup_products to authenticated;

-- Nota de compatibilidad: no se modifica `profiles`, `garments`,
-- `saved_outfits`, `saved_outfit_items`, `outfit_usage_events` ni
-- `outfit_plans`. RF-501…RF-507 y el motor de outfits siguen sin cambios:
-- los productos propios serán una entrada OPCIONAL posterior, apagada por
-- defecto, que no altera reglas duras, ancla, sustitución única, ranking,
-- explicaciones ni feedback. Tampoco se crea aquí ningún bucket de Storage:
-- su política privada es una dependencia separada y autorizada aparte.
