-- =====================================================================
-- SIMICH - 03_permisos.sql
-- Los proyectos nuevos de Supabase no dan permisos automáticos sobre las
-- tablas: hay que otorgarlos a los usuarios logueados (authenticated).
-- Las políticas RLS siguen protegiendo todo: sin login no se ve nada.
-- =====================================================================
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on all functions in schema public to authenticated;

-- Para tablas / funciones que se agreguen en el futuro
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant usage, select on sequences to authenticated;
alter default privileges in schema public grant execute on functions to authenticated;
