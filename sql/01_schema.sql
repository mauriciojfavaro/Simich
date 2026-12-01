-- =====================================================================
-- SIMICH - Sistema de gestión (arenas, piedras sanitarias, pellets)
-- 01_schema.sql  ->  correr UNA vez en el SQL Editor de Supabase
-- =====================================================================
-- Diseño general:
--   * Todo es "en negro": presupuestos y remitos, sin facturación.
--   * Stock en 3 niveles: material a granel (kg) -> envases vacíos -> producto envasado.
--   * Presupuesto aprobado = remito + débito en cta cte + baja de stock.
--     El precio queda CONGELADO en el ítem; los aumentos de lista no lo tocan.
--   * Cheques: cartera / depositado / entregado a proveedor / rechazado.
--     Cheque rechazado vuelve a la cta cte del cliente (y del proveedor si se endosó).
--   * Estado de resultados: ventas - costo de lo vendido - gastos por concepto.
-- =====================================================================

-- Zona horaria Argentina: sin esto, después de las 21 hs las fechas salen con el día siguiente (UTC)
alter database postgres set timezone to 'America/Argentina/Buenos_Aires';
set timezone to 'America/Argentina/Buenos_Aires';

-- ---------------------------------------------------------------------
-- CONFIGURACIÓN / MAESTROS
-- ---------------------------------------------------------------------

create table empresa (
  id            int primary key default 1 check (id = 1),
  nombre        text not null default 'Mi empresa',
  telefono      text,
  direccion     text,
  pie_presupuesto text default 'Presupuesto válido por 7 días.'
);
insert into empresa (id) values (1);

create table listas_precios (
  id        bigserial primary key,
  nombre    text not null unique,
  activa    boolean not null default true,
  creado_en timestamptz not null default now()
);
insert into listas_precios (nombre) values ('Lista 1');

-- Material a granel: piedra, arena, pellet...
create table materiales (
  id                 bigserial primary key,
  nombre             text not null unique,
  densidad_kg_m3     numeric(10,2),             -- para convertir m3 -> kg (medirlo una vez)
  stock_kg           numeric(14,3) not null default 0,
  costo_promedio_kg  numeric(14,4) not null default 0,  -- promedio ponderado
  stock_minimo_kg    numeric(14,3) not null default 0,
  merma_pct          numeric(5,2)  not null default 0,  -- % que se pierde al envasar
  activo             boolean not null default true
);

-- Bolsas / envases vacíos
create table envases (
  id               bigserial primary key,
  nombre           text not null unique,          -- "Bolsa 4 kg"
  stock            numeric(14,0) not null default 0,
  costo_unitario   numeric(14,4) not null default 0,
  stock_minimo     numeric(14,0) not null default 0,
  activo           boolean not null default true
);

-- Producto que se vende
create table productos (
  id               bigserial primary key,
  nombre           text not null unique,          -- "Piedra sanitaria x 4 kg"
  categoria        text,                          -- arenas / piedras / pellets ...
  material_id      bigint references materiales(id),
  envase_id        bigint references envases(id),
  kg_por_unidad    numeric(10,3),
  stock_unidades   numeric(14,0) not null default 0,
  costo_unitario   numeric(14,4) not null default 0,  -- se actualiza al envasar (promedio)
  stock_minimo     numeric(14,0) not null default 0,
  orden            int not null default 0,        -- orden en la proforma
  activo           boolean not null default true
);

create table producto_precios (
  producto_id  bigint not null references productos(id) on delete cascade,
  lista_id     bigint not null references listas_precios(id) on delete cascade,
  precio       numeric(14,2) not null default 0,
  actualizado  timestamptz not null default now(),
  primary key (producto_id, lista_id)
);

create table precio_historial (
  id              bigserial primary key,
  producto_id     bigint not null references productos(id) on delete cascade,
  lista_id        bigint not null references listas_precios(id) on delete cascade,
  precio_anterior numeric(14,2),
  precio_nuevo    numeric(14,2) not null,
  motivo          text,
  fecha           timestamptz not null default now()
);

create table clientes (
  id         bigserial primary key,
  nombre     text not null,
  cuit       text,
  telefono   text,
  direccion  text,
  localidad  text,
  lista_id   bigint references listas_precios(id),
  notas      text,
  activo     boolean not null default true,
  creado_en  timestamptz not null default now()
);

create table proveedores (
  id         bigserial primary key,
  nombre     text not null,
  cuit       text,
  telefono   text,
  notas      text,
  activo     boolean not null default true
);

-- Conceptos para el estado de resultados
create table conceptos (
  id      bigserial primary key,
  nombre  text not null unique,
  tipo    text not null check (tipo in ('mercaderia','gasto')),
  activo  boolean not null default true
);
insert into conceptos (nombre, tipo) values
  ('Mercadería a granel','mercaderia'),
  ('Envases','mercaderia'),
  ('Alquiler','gasto'),
  ('Flete','gasto'),
  ('Combustible','gasto'),
  ('Servicios (luz, agua, internet)','gasto'),
  ('Sueldos / changas','gasto'),
  ('Impuestos','gasto'),
  ('Varios','gasto');

-- ---------------------------------------------------------------------
-- VENTAS
-- ---------------------------------------------------------------------

create sequence presupuesto_numero_seq;
create sequence remito_numero_seq;

create table presupuestos (
  id               bigserial primary key,
  numero           bigint not null unique default nextval('presupuesto_numero_seq'),
  cliente_id       bigint not null references clientes(id),
  lista_id         bigint references listas_precios(id),
  fecha            date not null default current_date,
  estado           text not null default 'borrador'
                   check (estado in ('borrador','enviado','aprobado','rechazado','anulado')),
  total            numeric(14,2) not null default 0,
  observaciones    text,
  remito_numero    bigint unique,
  fecha_aprobacion date,
  creado_en        timestamptz not null default now()
);

create table presupuesto_items (
  id               bigserial primary key,
  presupuesto_id   bigint not null references presupuestos(id) on delete cascade,
  producto_id      bigint references productos(id),
  descripcion      text not null,
  cantidad         numeric(14,3) not null check (cantidad > 0),
  precio_unitario  numeric(14,2) not null,          -- CONGELADO
  subtotal         numeric(14,2) generated always as (round(cantidad * precio_unitario, 2)) stored,
  costo_unitario   numeric(14,4)                     -- se fija al aprobar (para el CMV)
);

-- ---------------------------------------------------------------------
-- CHEQUES / COBROS / CTA CTE CLIENTES
-- ---------------------------------------------------------------------

create table cheques (
  id              bigserial primary key,
  banco           text not null,
  numero          text not null,
  librador        text,
  cuit_librador   text,
  fecha_emision   date,
  fecha_pago      date not null,
  importe         numeric(14,2) not null check (importe > 0),
  cliente_id      bigint references clientes(id),    -- de quién lo recibimos
  estado          text not null default 'en_cartera'
                  check (estado in ('en_cartera','depositado','entregado','rechazado')),
  proveedor_id    bigint references proveedores(id), -- a quién se lo dimos
  fecha_salida    date,                              -- depósito o entrega
  fecha_rechazo   date,
  observaciones   text,
  creado_en       timestamptz not null default now()
);

create table cobros (
  id            bigserial primary key,
  cliente_id    bigint not null references clientes(id),
  fecha         date not null default current_date,
  total         numeric(14,2) not null default 0,
  observaciones text,
  anulado       boolean not null default false,
  creado_en     timestamptz not null default now()
);

create table cobro_medios (
  id        bigserial primary key,
  cobro_id  bigint not null references cobros(id) on delete cascade,
  medio     text not null check (medio in ('efectivo','transferencia','cheque')),
  importe   numeric(14,2) not null check (importe > 0),
  cheque_id bigint references cheques(id)
);

create table cta_cte_clientes (
  id              bigserial primary key,
  cliente_id      bigint not null references clientes(id),
  fecha           date not null default current_date,
  tipo            text not null check (tipo in ('remito','cobro','cheque_rechazado','ajuste','saldo_inicial')),
  descripcion     text,
  debe            numeric(14,2) not null default 0,
  haber           numeric(14,2) not null default 0,
  presupuesto_id  bigint references presupuestos(id),
  cobro_id        bigint references cobros(id),
  cheque_id       bigint references cheques(id),
  creado_en       timestamptz not null default now()
);
create index on cta_cte_clientes (cliente_id, fecha);

-- ---------------------------------------------------------------------
-- COMPRAS / GASTOS / PAGOS / CTA CTE PROVEEDORES
-- ---------------------------------------------------------------------

create table compras (
  id            bigserial primary key,
  proveedor_id  bigint references proveedores(id),   -- null = compra de contado sin proveedor
  fecha         date not null default current_date,
  comprobante   text,
  a_cuenta      boolean not null default true,       -- true = va a cta cte proveedor
  total         numeric(14,2) not null default 0,
  observaciones text,
  anulada       boolean not null default false,
  creado_en     timestamptz not null default now()
);

create table compra_items (
  id          bigserial primary key,
  compra_id   bigint not null references compras(id) on delete cascade,
  tipo        text not null check (tipo in ('material','envase','producto')),
  material_id bigint references materiales(id),
  envase_id   bigint references envases(id),
  producto_id bigint references productos(id),
  cantidad    numeric(14,3) not null check (cantidad > 0),
  unidad      text not null check (unidad in ('kg','tn','m3','unidad')),
  cantidad_kg numeric(14,3),                          -- calculado para materiales
  importe     numeric(14,2) not null check (importe >= 0)
);

create table gastos (
  id            bigserial primary key,
  fecha         date not null default current_date,
  concepto_id   bigint not null references conceptos(id),
  proveedor_id  bigint references proveedores(id),   -- opcional
  a_cuenta      boolean not null default false,      -- true + proveedor = va a cta cte
  importe       numeric(14,2) not null check (importe > 0),
  descripcion   text,
  anulado       boolean not null default false,
  creado_en     timestamptz not null default now()
);

create table pagos_proveedores (
  id            bigserial primary key,
  proveedor_id  bigint not null references proveedores(id),
  fecha         date not null default current_date,
  total         numeric(14,2) not null default 0,
  observaciones text,
  anulado       boolean not null default false,
  creado_en     timestamptz not null default now()
);

create table pago_medios (
  id        bigserial primary key,
  pago_id   bigint not null references pagos_proveedores(id) on delete cascade,
  medio     text not null check (medio in ('efectivo','transferencia','cheque_tercero')),
  importe   numeric(14,2) not null check (importe > 0),
  cheque_id bigint references cheques(id)
);

create table cta_cte_proveedores (
  id            bigserial primary key,
  proveedor_id  bigint not null references proveedores(id),
  fecha         date not null default current_date,
  tipo          text not null check (tipo in ('compra','gasto','pago','cheque_rechazado','ajuste','saldo_inicial')),
  descripcion   text,
  debe          numeric(14,2) not null default 0,   -- lo que le pagamos
  haber         numeric(14,2) not null default 0,   -- lo que le debemos
  compra_id     bigint references compras(id),
  gasto_id      bigint references gastos(id),
  pago_id       bigint references pagos_proveedores(id),
  cheque_id     bigint references cheques(id),
  creado_en     timestamptz not null default now()
);
create index on cta_cte_proveedores (proveedor_id, fecha);

-- ---------------------------------------------------------------------
-- STOCK: ENVASADO Y MOVIMIENTOS
-- ---------------------------------------------------------------------

create table envasados (
  id             bigserial primary key,
  fecha          date not null default current_date,
  producto_id    bigint not null references productos(id),
  cantidad       numeric(14,0) not null check (cantidad > 0),
  kg_consumidos  numeric(14,3) not null,      -- incluye merma
  costo_unitario numeric(14,4) not null,
  observaciones  text,
  creado_en      timestamptz not null default now()
);

create table stock_movimientos (
  id           bigserial primary key,
  fecha        timestamptz not null default now(),
  item_tipo    text not null check (item_tipo in ('material','envase','producto')),
  item_id      bigint not null,
  cantidad     numeric(14,3) not null,         -- + entra / - sale
  origen       text not null,                  -- compra / envasado / venta / ajuste / anulacion
  referencia   bigint,
  observaciones text
);
create index on stock_movimientos (item_tipo, item_id, fecha);

-- =====================================================================
-- SEGURIDAD: solo usuarios logueados ven / tocan datos
-- =====================================================================
do $$
declare t text;
begin
  foreach t in array array[
    'empresa','listas_precios','materiales','envases','productos','producto_precios',
    'precio_historial','clientes','proveedores','conceptos','presupuestos','presupuesto_items',
    'cheques','cobros','cobro_medios','cta_cte_clientes','compras','compra_items','gastos',
    'pagos_proveedores','pago_medios','cta_cte_proveedores','envasados','stock_movimientos']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy "auth_all_%s" on %I for all to authenticated using (true) with check (true)', t, t);
  end loop;
end $$;

grant usage, select on all sequences in schema public to authenticated;
