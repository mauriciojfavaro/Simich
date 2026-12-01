-- =====================================================================
-- SIMICH - 02_funciones.sql  ->  correr DESPUÉS de 01_schema.sql
-- Toda la lógica que mueve plata o stock vive acá, en transacciones,
-- para que la cta cte y el stock nunca queden a medias.
-- =====================================================================

-- ---------------------------------------------------------------------
-- PRECIOS
-- ---------------------------------------------------------------------

-- Cada cambio de precio queda en el historial automáticamente
create or replace function trg_precio_historial() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT' or new.precio is distinct from old.precio then
    insert into precio_historial (producto_id, lista_id, precio_anterior, precio_nuevo, motivo)
    values (new.producto_id, new.lista_id,
            case when tg_op = 'UPDATE' then old.precio end,
            new.precio,
            current_setting('simich.motivo_precio', true));
    new.actualizado := now();
  end if;
  return new;
end $$;

create trigger precio_historial_trg
before insert or update on producto_precios
for each row execute function trg_precio_historial();

-- Aumento masivo por %. Lista y categoría opcionales (null = todas).
-- p_redondeo: 0 = sin redondeo, 10 = redondea a múltiplo de 10, etc.
create or replace function aumentar_precios(
  p_pct numeric, p_lista_id bigint default null,
  p_categoria text default null, p_redondeo numeric default 0
) returns int
language plpgsql as $$
declare n int;
begin
  if p_pct is null or p_pct = 0 then raise exception 'Porcentaje inválido'; end if;
  perform set_config('simich.motivo_precio', 'Aumento masivo ' || p_pct || '%', true);

  update producto_precios pp
     set precio = case when p_redondeo > 0
                       then round(pp.precio * (1 + p_pct/100) / p_redondeo) * p_redondeo
                       else round(pp.precio * (1 + p_pct/100), 2) end
    from productos p
   where p.id = pp.producto_id
     and p.activo
     and (p_lista_id is null or pp.lista_id = p_lista_id)
     and (p_categoria is null or p.categoria = p_categoria);
  get diagnostics n = row_count;
  return n;
end $$;

-- ---------------------------------------------------------------------
-- PRESUPUESTOS
-- ---------------------------------------------------------------------

-- Aprobar: congela costo, genera remito, baja stock y debita cta cte
create or replace function aprobar_presupuesto(p_id bigint) returns bigint
language plpgsql as $$
declare
  v presupuestos%rowtype;
  it record;
  v_total numeric(14,2);
  v_remito bigint;
begin
  select * into v from presupuestos where id = p_id for update;
  if not found then raise exception 'Presupuesto inexistente'; end if;
  if v.estado not in ('borrador','enviado') then
    raise exception 'El presupuesto % ya está %', v.numero, v.estado;
  end if;

  select coalesce(sum(subtotal),0) into v_total from presupuesto_items where presupuesto_id = p_id;
  if v_total <= 0 then raise exception 'El presupuesto no tiene ítems'; end if;

  for it in select * from presupuesto_items where presupuesto_id = p_id and producto_id is not null loop
    update presupuesto_items i
       set costo_unitario = p.costo_unitario
      from productos p
     where i.id = it.id and p.id = it.producto_id;

    update productos set stock_unidades = stock_unidades - it.cantidad where id = it.producto_id;
    insert into stock_movimientos (item_tipo, item_id, cantidad, origen, referencia)
    values ('producto', it.producto_id, -it.cantidad, 'venta', p_id);
  end loop;

  v_remito := nextval('remito_numero_seq');

  update presupuestos
     set estado = 'aprobado', total = v_total, remito_numero = v_remito,
         fecha_aprobacion = current_date
   where id = p_id;

  insert into cta_cte_clientes (cliente_id, fecha, tipo, descripcion, debe, presupuesto_id)
  values (v.cliente_id, current_date, 'remito', 'Remito N° ' || v_remito, v_total, p_id);

  return v_remito;
end $$;

-- Anular: si estaba aprobado, devuelve stock y acredita la cta cte
create or replace function anular_presupuesto(p_id bigint, p_motivo text default null) returns void
language plpgsql as $$
declare v presupuestos%rowtype; it record;
begin
  select * into v from presupuestos where id = p_id for update;
  if not found then raise exception 'Presupuesto inexistente'; end if;
  if v.estado = 'anulado' then raise exception 'Ya está anulado'; end if;

  if v.estado = 'aprobado' then
    for it in select * from presupuesto_items where presupuesto_id = p_id and producto_id is not null loop
      update productos set stock_unidades = stock_unidades + it.cantidad where id = it.producto_id;
      insert into stock_movimientos (item_tipo, item_id, cantidad, origen, referencia, observaciones)
      values ('producto', it.producto_id, it.cantidad, 'anulacion', p_id, p_motivo);
    end loop;

    insert into cta_cte_clientes (cliente_id, fecha, tipo, descripcion, haber, presupuesto_id)
    values (v.cliente_id, current_date, 'ajuste',
            'Anulación remito N° ' || v.remito_numero || coalesce(' - ' || p_motivo, ''),
            v.total, p_id);
  end if;

  update presupuestos set estado = 'anulado',
         observaciones = concat_ws(' | ', observaciones, 'ANULADO: ' || coalesce(p_motivo,''))
   where id = p_id;
end $$;

-- ---------------------------------------------------------------------
-- COBROS Y CHEQUES
-- ---------------------------------------------------------------------
-- p_medios: [{"medio":"efectivo","importe":1000},
--            {"medio":"cheque","importe":5000,"cheque":{"banco":"Nación","numero":"123",
--              "librador":"Juan","cuit_librador":"20-..","fecha_emision":"2026-12-01","fecha_pago":"2027-01-10"}}]
create or replace function registrar_cobro(
  p_cliente_id bigint, p_fecha date, p_medios jsonb, p_obs text default null
) returns bigint
language plpgsql as $$
declare
  v_cobro bigint; m jsonb; v_cheque bigint; v_total numeric(14,2) := 0; v_imp numeric(14,2);
begin
  if jsonb_array_length(coalesce(p_medios,'[]')) = 0 then raise exception 'Sin medios de cobro'; end if;

  insert into cobros (cliente_id, fecha, observaciones) values (p_cliente_id, p_fecha, p_obs)
  returning id into v_cobro;

  for m in select * from jsonb_array_elements(p_medios) loop
    v_imp := (m->>'importe')::numeric;
    v_cheque := null;
    if m->>'medio' = 'cheque' then
      insert into cheques (banco, numero, librador, cuit_librador, fecha_emision, fecha_pago, importe, cliente_id)
      values (m->'cheque'->>'banco', m->'cheque'->>'numero', m->'cheque'->>'librador',
              m->'cheque'->>'cuit_librador', nullif(m->'cheque'->>'fecha_emision','')::date,
              (m->'cheque'->>'fecha_pago')::date, v_imp, p_cliente_id)
      returning id into v_cheque;
    end if;
    insert into cobro_medios (cobro_id, medio, importe, cheque_id)
    values (v_cobro, m->>'medio', v_imp, v_cheque);
    v_total := v_total + v_imp;
  end loop;

  update cobros set total = v_total where id = v_cobro;

  insert into cta_cte_clientes (cliente_id, fecha, tipo, descripcion, haber, cobro_id)
  values (p_cliente_id, p_fecha, 'cobro', 'Cobro N° ' || v_cobro, v_total, v_cobro);

  return v_cobro;
end $$;

-- Anular cobro: solo si sus cheques siguen en cartera
create or replace function anular_cobro(p_id bigint) returns void
language plpgsql as $$
declare v cobros%rowtype;
begin
  select * into v from cobros where id = p_id for update;
  if not found or v.anulado then raise exception 'Cobro inexistente o ya anulado'; end if;
  if exists (select 1 from cobro_medios cm join cheques c on c.id = cm.cheque_id
             where cm.cobro_id = p_id and c.estado <> 'en_cartera') then
    raise exception 'No se puede anular: tiene cheques que ya salieron de cartera';
  end if;

  delete from cheques where id in (select cheque_id from cobro_medios where cobro_id = p_id and cheque_id is not null)
    and not exists (select 1 from cta_cte_clientes where cheque_id = cheques.id);
  update cobro_medios set cheque_id = null where cobro_id = p_id;
  update cobros set anulado = true where id = p_id;

  insert into cta_cte_clientes (cliente_id, fecha, tipo, descripcion, debe, cobro_id)
  values (v.cliente_id, current_date, 'ajuste', 'Anulación cobro N° ' || p_id, v.total, p_id);
end $$;

create or replace function depositar_cheque(p_id bigint, p_fecha date default current_date) returns void
language plpgsql as $$
begin
  update cheques set estado = 'depositado', fecha_salida = p_fecha
   where id = p_id and estado = 'en_cartera';
  if not found then raise exception 'El cheque no está en cartera'; end if;
end $$;

-- Rechazo: vuelve a debitar al cliente; si se había endosado, volvemos a deberle al proveedor
create or replace function rechazar_cheque(p_id bigint, p_fecha date default current_date, p_obs text default null)
returns void
language plpgsql as $$
declare c cheques%rowtype;
begin
  select * into c from cheques where id = p_id for update;
  if not found then raise exception 'Cheque inexistente'; end if;
  if c.estado = 'rechazado' then raise exception 'El cheque ya está rechazado'; end if;

  if c.cliente_id is not null then
    insert into cta_cte_clientes (cliente_id, fecha, tipo, descripcion, debe, cheque_id)
    values (c.cliente_id, p_fecha, 'cheque_rechazado',
            'Cheque rechazado ' || c.banco || ' N° ' || c.numero, c.importe, p_id);
  end if;

  if c.estado = 'entregado' and c.proveedor_id is not null then
    insert into cta_cte_proveedores (proveedor_id, fecha, tipo, descripcion, haber, cheque_id)
    values (c.proveedor_id, p_fecha, 'cheque_rechazado',
            'Cheque rechazado ' || c.banco || ' N° ' || c.numero, c.importe, p_id);
  end if;

  update cheques set estado = 'rechazado', fecha_rechazo = p_fecha,
         observaciones = concat_ws(' | ', observaciones, p_obs)
   where id = p_id;
end $$;

-- ---------------------------------------------------------------------
-- COMPRAS (entran al stock con costo promedio ponderado)
-- ---------------------------------------------------------------------
-- p_items: [{"tipo":"material","id":1,"cantidad":2,"unidad":"m3","importe":150000},
--           {"tipo":"envase","id":3,"cantidad":500,"unidad":"unidad","importe":40000}]
create or replace function registrar_compra(
  p_proveedor_id bigint, p_fecha date, p_items jsonb,
  p_comprobante text default null, p_a_cuenta boolean default true, p_obs text default null
) returns bigint
language plpgsql as $$
declare
  v_compra bigint; it jsonb; v_total numeric(14,2) := 0;
  v_cant numeric; v_kg numeric; v_imp numeric; v_dens numeric; v_id bigint;
begin
  if jsonb_array_length(coalesce(p_items,'[]')) = 0 then raise exception 'La compra no tiene ítems'; end if;
  if p_a_cuenta and p_proveedor_id is null then raise exception 'Para cargar a cuenta hace falta proveedor'; end if;

  insert into compras (proveedor_id, fecha, comprobante, a_cuenta, observaciones)
  values (p_proveedor_id, p_fecha, p_comprobante, p_a_cuenta, p_obs)
  returning id into v_compra;

  for it in select * from jsonb_array_elements(p_items) loop
    v_id   := (it->>'id')::bigint;
    v_cant := (it->>'cantidad')::numeric;
    v_imp  := (it->>'importe')::numeric;
    v_kg   := null;

    if it->>'tipo' = 'material' then
      v_kg := case it->>'unidad'
                when 'kg' then v_cant
                when 'tn' then v_cant * 1000
                when 'm3' then v_cant * (select densidad_kg_m3 from materiales where id = v_id)
              end;
      if v_kg is null then raise exception 'Falta la densidad del material para convertir m3 a kg'; end if;

      update materiales
         set costo_promedio_kg = case when greatest(stock_kg,0) + v_kg > 0
               then (greatest(stock_kg,0) * costo_promedio_kg + v_imp) / (greatest(stock_kg,0) + v_kg)
               else costo_promedio_kg end,
             stock_kg = stock_kg + v_kg
       where id = v_id;
      insert into stock_movimientos (item_tipo, item_id, cantidad, origen, referencia)
      values ('material', v_id, v_kg, 'compra', v_compra);

    elsif it->>'tipo' = 'envase' then
      update envases
         set costo_unitario = (greatest(stock,0) * costo_unitario + v_imp) / (greatest(stock,0) + v_cant),
             stock = stock + v_cant
       where id = v_id;
      insert into stock_movimientos (item_tipo, item_id, cantidad, origen, referencia)
      values ('envase', v_id, v_cant, 'compra', v_compra);

    elsif it->>'tipo' = 'producto' then   -- producto ya envasado (reventa)
      update productos
         set costo_unitario = (greatest(stock_unidades,0) * costo_unitario + v_imp) / (greatest(stock_unidades,0) + v_cant),
             stock_unidades = stock_unidades + v_cant
       where id = v_id;
      insert into stock_movimientos (item_tipo, item_id, cantidad, origen, referencia)
      values ('producto', v_id, v_cant, 'compra', v_compra);
    else
      raise exception 'Tipo de ítem inválido: %', it->>'tipo';
    end if;

    insert into compra_items (compra_id, tipo, material_id, envase_id, producto_id, cantidad, unidad, cantidad_kg, importe)
    values (v_compra, it->>'tipo',
            case when it->>'tipo' = 'material' then v_id end,
            case when it->>'tipo' = 'envase'   then v_id end,
            case when it->>'tipo' = 'producto' then v_id end,
            v_cant, it->>'unidad', v_kg, v_imp);

    v_total := v_total + v_imp;
  end loop;

  update compras set total = v_total where id = v_compra;

  if p_a_cuenta then
    insert into cta_cte_proveedores (proveedor_id, fecha, tipo, descripcion, haber, compra_id)
    values (p_proveedor_id, p_fecha, 'compra',
            'Compra' || coalesce(' ' || p_comprobante, ' N° ' || v_compra), v_total, v_compra);
  end if;

  return v_compra;
end $$;

-- ---------------------------------------------------------------------
-- GASTOS (alquiler, flete, etc.)
-- ---------------------------------------------------------------------
create or replace function registrar_gasto(
  p_fecha date, p_concepto_id bigint, p_importe numeric,
  p_proveedor_id bigint default null, p_a_cuenta boolean default false, p_descripcion text default null
) returns bigint
language plpgsql as $$
declare v_id bigint;
begin
  if p_a_cuenta and p_proveedor_id is null then raise exception 'Para cargar a cuenta hace falta proveedor'; end if;

  insert into gastos (fecha, concepto_id, proveedor_id, a_cuenta, importe, descripcion)
  values (p_fecha, p_concepto_id, p_proveedor_id, p_a_cuenta, p_importe, p_descripcion)
  returning id into v_id;

  if p_a_cuenta then
    insert into cta_cte_proveedores (proveedor_id, fecha, tipo, descripcion, haber, gasto_id)
    values (p_proveedor_id, p_fecha, 'gasto',
            (select nombre from conceptos where id = p_concepto_id) || coalesce(' - ' || p_descripcion, ''),
            p_importe, v_id);
  end if;
  return v_id;
end $$;

-- ---------------------------------------------------------------------
-- PAGOS A PROVEEDORES (efectivo, transferencia o cheque de cartera)
-- ---------------------------------------------------------------------
-- p_medios: [{"medio":"efectivo","importe":1000},{"medio":"cheque_tercero","cheque_id":12}]
create or replace function registrar_pago_proveedor(
  p_proveedor_id bigint, p_fecha date, p_medios jsonb, p_obs text default null
) returns bigint
language plpgsql as $$
declare v_pago bigint; m jsonb; v_imp numeric(14,2); v_total numeric(14,2) := 0; c cheques%rowtype;
begin
  if jsonb_array_length(coalesce(p_medios,'[]')) = 0 then raise exception 'Sin medios de pago'; end if;

  insert into pagos_proveedores (proveedor_id, fecha, observaciones)
  values (p_proveedor_id, p_fecha, p_obs) returning id into v_pago;

  for m in select * from jsonb_array_elements(p_medios) loop
    if m->>'medio' = 'cheque_tercero' then
      select * into c from cheques where id = (m->>'cheque_id')::bigint for update;
      if not found or c.estado <> 'en_cartera' then
        raise exception 'El cheque % no está en cartera', m->>'cheque_id';
      end if;
      v_imp := c.importe;
      update cheques set estado = 'entregado', proveedor_id = p_proveedor_id, fecha_salida = p_fecha
       where id = c.id;
      insert into pago_medios (pago_id, medio, importe, cheque_id) values (v_pago, 'cheque_tercero', v_imp, c.id);
    else
      v_imp := (m->>'importe')::numeric;
      insert into pago_medios (pago_id, medio, importe) values (v_pago, m->>'medio', v_imp);
    end if;
    v_total := v_total + v_imp;
  end loop;

  update pagos_proveedores set total = v_total where id = v_pago;

  insert into cta_cte_proveedores (proveedor_id, fecha, tipo, descripcion, debe, pago_id)
  values (p_proveedor_id, p_fecha, 'pago', 'Pago N° ' || v_pago, v_total, v_pago);

  return v_pago;
end $$;

-- ---------------------------------------------------------------------
-- ENVASADO: granel + envase -> producto
-- ---------------------------------------------------------------------
create or replace function registrar_envasado(
  p_producto_id bigint, p_cantidad numeric, p_fecha date default current_date, p_obs text default null
) returns bigint
language plpgsql as $$
declare
  p productos%rowtype; mat materiales%rowtype; v_env_costo numeric := 0;
  v_kg numeric; v_costo_u numeric; v_id bigint;
begin
  select * into p from productos where id = p_producto_id for update;
  if not found then raise exception 'Producto inexistente'; end if;
  if p.material_id is null or coalesce(p.kg_por_unidad,0) <= 0 then
    raise exception 'El producto no tiene material o kg por unidad configurado';
  end if;

  select * into mat from materiales where id = p.material_id for update;
  v_kg := round(p_cantidad * p.kg_por_unidad / (1 - mat.merma_pct/100), 3);

  if mat.stock_kg < v_kg then
    raise exception 'No alcanza el material: hay % kg de %, hacen falta % kg',
      round(mat.stock_kg,1), mat.nombre, round(v_kg,1);
  end if;

  if p.envase_id is not null then
    select costo_unitario into v_env_costo from envases where id = p.envase_id;
    update envases set stock = stock - p_cantidad where id = p.envase_id;
    insert into stock_movimientos (item_tipo, item_id, cantidad, origen, observaciones)
    values ('envase', p.envase_id, -p_cantidad, 'envasado', p.nombre);
  end if;

  v_costo_u := (v_kg * mat.costo_promedio_kg) / p_cantidad + coalesce(v_env_costo,0);

  update materiales set stock_kg = stock_kg - v_kg where id = mat.id;

  update productos
     set costo_unitario = (greatest(stock_unidades,0) * costo_unitario + p_cantidad * v_costo_u)
                          / (greatest(stock_unidades,0) + p_cantidad),
         stock_unidades = stock_unidades + p_cantidad
   where id = p.id;

  insert into envasados (fecha, producto_id, cantidad, kg_consumidos, costo_unitario, observaciones)
  values (p_fecha, p.id, p_cantidad, v_kg, v_costo_u, p_obs) returning id into v_id;

  insert into stock_movimientos (item_tipo, item_id, cantidad, origen, referencia)
  values ('material', mat.id, -v_kg, 'envasado', v_id),
         ('producto', p.id, p_cantidad, 'envasado', v_id);

  return v_id;
end $$;

-- Ajuste manual de stock (conteo físico)
create or replace function ajustar_stock(
  p_tipo text, p_id bigint, p_stock_real numeric, p_obs text default null
) returns void
language plpgsql as $$
declare v_dif numeric;
begin
  if p_tipo = 'material' then
    select p_stock_real - stock_kg into v_dif from materiales where id = p_id;
    update materiales set stock_kg = p_stock_real where id = p_id;
  elsif p_tipo = 'envase' then
    select p_stock_real - stock into v_dif from envases where id = p_id;
    update envases set stock = p_stock_real where id = p_id;
  elsif p_tipo = 'producto' then
    select p_stock_real - stock_unidades into v_dif from productos where id = p_id;
    update productos set stock_unidades = p_stock_real where id = p_id;
  else
    raise exception 'Tipo inválido';
  end if;
  insert into stock_movimientos (item_tipo, item_id, cantidad, origen, observaciones)
  values (p_tipo, p_id, coalesce(v_dif,0), 'ajuste', p_obs);
end $$;

-- =====================================================================
-- VISTAS
-- =====================================================================

create or replace view v_saldos_clientes with (security_invoker = true) as
select c.id, c.nombre, c.telefono, c.lista_id,
       coalesce(sum(m.debe - m.haber),0)::numeric(14,2) as saldo,
       max(m.fecha) as ultimo_movimiento
  from clientes c left join cta_cte_clientes m on m.cliente_id = c.id
 where c.activo
 group by c.id;

-- saldo positivo = le debemos al proveedor
create or replace view v_saldos_proveedores with (security_invoker = true) as
select p.id, p.nombre,
       coalesce(sum(m.haber - m.debe),0)::numeric(14,2) as saldo,
       max(m.fecha) as ultimo_movimiento
  from proveedores p left join cta_cte_proveedores m on m.proveedor_id = p.id
 where p.activo
 group by p.id;

-- Cuántas bolsas se pueden armar con el granel que queda
create or replace view v_capacidad_envasado with (security_invoker = true) as
select p.id as producto_id, p.nombre as producto, p.kg_por_unidad,
       m.id as material_id, m.nombre as material, m.stock_kg, m.stock_minimo_kg,
       floor(greatest(m.stock_kg,0) * (1 - m.merma_pct/100) / p.kg_por_unidad)::int as bolsas_posibles,
       e.nombre as envase, e.stock as envases_disponibles,
       p.stock_unidades as envasadas, p.stock_minimo
  from productos p
  join materiales m on m.id = p.material_id
  left join envases e on e.id = p.envase_id
 where p.activo and p.kg_por_unidad > 0;

create or replace view v_cheques_cartera with (security_invoker = true) as
select ch.*, c.nombre as cliente, (ch.fecha_pago - current_date) as dias_para_cobro
  from cheques ch left join clientes c on c.id = ch.cliente_id
 where ch.estado = 'en_cartera'
 order by ch.fecha_pago;

-- Estado de resultados: filas por mes / rubro / concepto. El front arma el cuadro.
create or replace view v_estado_resultados with (security_invoker = true) as
select date_trunc('month', p.fecha_aprobacion)::date as mes, '1_ventas' as rubro,
       'Ventas' as concepto, sum(p.total)::numeric(14,2) as importe
  from presupuestos p where p.estado = 'aprobado'
 group by 1
union all
select date_trunc('month', p.fecha_aprobacion)::date, '2_costo',
       'Costo de mercadería vendida', sum(i.cantidad * coalesce(i.costo_unitario,0))::numeric(14,2)
  from presupuestos p join presupuesto_items i on i.presupuesto_id = p.id
 where p.estado = 'aprobado'
 group by 1
union all
select date_trunc('month', g.fecha)::date, '3_gastos', c.nombre, sum(g.importe)::numeric(14,2)
  from gastos g join conceptos c on c.id = g.concepto_id
 where not g.anulado
 group by 1, 3;

-- =====================================================================
-- PERMISOS: funciones solo para usuarios logueados
-- =====================================================================
revoke execute on all functions in schema public from public, anon;
grant  execute on all functions in schema public to authenticated;
