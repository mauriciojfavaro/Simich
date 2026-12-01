-- =====================================================================
-- SIMICH - 04_limpiar_datos_prueba.sql
-- Correr UNA vez antes de entregar el sistema. NO SE PUEDE DESHACER.
--
-- PARTE 1 (siempre): borra todos los movimientos de prueba
--   presupuestos, remitos, cobros, cheques, cuentas corrientes, compras,
--   gastos, pagos, envasados y movimientos de stock. Deja el stock en 0 y
--   reinicia la numeración (el primer presupuesto real será el N° 1).
-- PARTE 2 (opcional): borra también clientes, productos, proveedores y
--   precios. Sacale los "--" del principio de cada línea si querés usarla.
-- =====================================================================

-- PARTE 1 --------------------------------------------------------------
truncate table
  cta_cte_clientes, cobro_medios, cobros,
  pago_medios, cta_cte_proveedores, pagos_proveedores,
  cheques, presupuesto_items, presupuestos,
  compra_items, compras, gastos, envasados, stock_movimientos,
  precio_historial
restart identity cascade;

alter sequence presupuesto_numero_seq restart with 1;
alter sequence remito_numero_seq restart with 1;

update materiales set stock_kg = 0, costo_promedio_kg = 0;
update envases    set stock = 0, costo_unitario = 0;
update productos  set stock_unidades = 0, costo_unitario = 0;

-- PARTE 2 (opcional) ---------------------------------------------------
-- truncate table producto_precios, productos, envases, materiales, clientes, proveedores restart identity cascade;
