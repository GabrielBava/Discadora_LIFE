-- =====================================================================
-- Discadora Life · Preditiva & Manual
-- Migration 0002: permissões do backend nas tabelas + diagnóstico.
--
-- Por quê: projetos Supabase novos não dão mais SELECT/INSERT/UPDATE/DELETE
-- automáticos ao papel service_role (a chave secreta usada pelas rotas /api
-- da Vercel) nas tabelas criadas pelo SQL Editor. Sem isso, cadastrar
-- usuário, editar, bloquear, encerrar sessão e discar dão "Erro inesperado
-- no servidor". As funções srv_* já tinham permissão explícita.
--
-- Como aplicar: Supabase > SQL Editor > New query > cole este arquivo > Run.
-- Pode rodar mais de uma vez (não apaga nem altera dados).
-- A 0001 atual já inclui estas permissões: projeto novo não precisa da 0002.
-- =====================================================================

begin;

-- O backend (chave secreta = papel service_role) lê e grava as tabelas pela API.
-- Projetos Supabase novos não dão mais essas permissões sozinhos: ficam explícitas aqui.
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
alter default privileges for role postgres in schema public
  grant select, insert, update, delete on tables to service_role;
alter default privileges for role postgres in schema public
  grant usage, select on sequences to service_role;

create or replace function public.srv_diagnostico()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cron boolean := exists (select 1 from pg_extension where extname = 'pg_cron');
  v_job  boolean := false;
  v_sem_backend   text[];
  v_sem_navegador text[];
begin
  if v_cron then
    execute 'select exists (select 1 from cron.job where jobname = ''discadora-manutencao'')' into v_job;
  end if;
  -- Permissões nas tabelas: o backend (service_role) lê e grava; o navegador (authenticated) lê pela RLS.
  select coalesce(array_agg(c.relname::text order by c.relname), '{}') into v_sem_backend
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'v')
     and not (pg_catalog.has_table_privilege('service_role', c.oid, 'select')
              and (c.relkind = 'v' or (pg_catalog.has_table_privilege('service_role', c.oid, 'insert')
                                       and pg_catalog.has_table_privilege('service_role', c.oid, 'update')
                                       and pg_catalog.has_table_privilege('service_role', c.oid, 'delete'))));
  select coalesce(array_agg(c.relname::text order by c.relname), '{}') into v_sem_navegador
    from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r', 'v')
     and not pg_catalog.has_table_privilege('authenticated', c.oid, 'select');
  return jsonb_build_object(
    'pg_cron', v_cron,
    'job_manutencao', v_job,
    'realtime_tabelas', (select count(*) from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'),
    'admins_ativos', (select count(*) from public.perfis where papel = 'admin' and status = 'ativo'),
    'usuarios', (select count(*) from public.perfis),
    'na_lista_de_acesso', (select count(*) from public.lista_acesso),
    'campanhas', (select count(*) from public.campanhas),
    'permissoes_backend', cardinality(v_sem_backend) = 0,
    'tabelas_sem_permissao_backend', to_jsonb(v_sem_backend),
    'permissoes_navegador', cardinality(v_sem_navegador) = 0,
    'tabelas_sem_leitura_navegador', to_jsonb(v_sem_navegador));
end
$$;

revoke all on function public.srv_diagnostico() from public, anon, authenticated;
grant execute on function public.srv_diagnostico() to service_role;

commit;
