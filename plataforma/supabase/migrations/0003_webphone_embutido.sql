-- =====================================================================
-- Discadora Life · Preditiva & Manual
-- Migration 0003: webphone da Discadora como padrão.
--
-- O áudio das ligações passa a sair pelo webphone interno da plataforma
-- (ramal Api4Com registrado no navegador, sem a extensão do Chrome).
-- Quem preferir a extensão ainda escolhe "Extensão Api4Com" na tela Operação.
--
-- Como aplicar: Supabase > SQL Editor > New query > cole este arquivo > Run.
-- Pode rodar mais de uma vez. A 0001 atual já nasce com este padrão.
-- =====================================================================

begin;

alter table public.perfis alter column modo_webphone set default 'embutido';

-- Todos os usuários passam para o webphone da Discadora (uma vez só: quem
-- voltar para a extensão depois desta migration não é mexido de novo).
do $$
begin
  if not exists (select 1 from pg_catalog.pg_description d
                 join pg_catalog.pg_class c on c.oid = d.objoid
                 where c.relname = 'perfis' and c.relnamespace = 'public'::regnamespace
                   and d.objsubid = 0 and d.description like '%[webphone-embutido]%') then
    update public.perfis set modo_webphone = 'embutido' where modo_webphone <> 'embutido';
    execute format('comment on table public.perfis is %L',
      coalesce(obj_description('public.perfis'::regclass, 'pg_class') || ' ', '') || '[webphone-embutido]');
  end if;
end $$;

commit;
