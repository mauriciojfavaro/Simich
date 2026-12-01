# simich

Sistema de gestión simple para venta de arenas, piedras sanitarias y pellets para mascotas.
Stack: Supabase (base de datos + login) y GitHub Pages (front en HTML/JS).

## Módulos
- Productos, listas de precios (varias) y aumento masivo por %.
- Clientes, presupuestos (proforma precargada) → remito → cuenta corriente.
- Cobros: efectivo, transferencia y cheques (cartera / depositado / entregado a proveedor / rechazado).
- Proveedores con cuenta corriente, compras, gastos por concepto y pagos (incluye endoso de cheques).
- Stock en 3 niveles: material a granel (kg) → envases → producto envasado, con capacidad de envasado.
- Estado de resultados mensual.

## Instalación de la base
En Supabase → SQL Editor, correr en orden:
1. `sql/01_schema.sql`
2. `sql/02_funciones.sql`
3. `sql/03_permisos.sql`

Después crear los usuarios en Authentication → Users → Add user.
