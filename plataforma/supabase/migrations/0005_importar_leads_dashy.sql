-- =====================================================================
-- Discadora Life · Preditiva & Manual
-- Migration 0005: importar os leads lidos do Dashy para a discagem.
--
--   Cada pessoa importa os leads da PRÓPRIA leitura do Dashy (dashy_leads)
--   para os próprios leads da Discadora. Eles entram numa base de origem
--   'crm' (fonte "Dashy"), separada das bases de planilha.
--   dashy_importados guarda o que já foi oferecido e importado, para o mesmo
--   lead do Dashy não ser oferecido de novo (nem quando o telefone já existia
--   na campanha).
--
-- Requer a 0004. Como aplicar: Supabase > SQL Editor > New query > cole este
-- arquivo > Run. Pode rodar mais de uma vez.
-- =====================================================================

begin;

-- Lead da Discadora que veio do Dashy: id do lead lá.
alter table public.leads add column if not exists dashy_id text;
create index if not exists leads_dashy on public.leads (dono_id, dashy_id) where dashy_id is not null;

create table if not exists public.dashy_importados (
  usuario_id   uuid not null references public.perfis (id) on delete cascade,
  dashy_id     text not null,
  lead_id      uuid references public.leads (id) on delete set null,
  -- Só para 'importado': apagar a base libera esses leads do Dashy de novo.
  base_id      uuid references public.bases (id) on delete cascade,
  resultado    text not null check (resultado in ('importado', 'duplicado')),
  importado_em timestamptz not null default now(),
  primary key (usuario_id, dashy_id)
);

alter table public.dashy_importados enable row level security;
drop policy if exists dashy_importados_ler on public.dashy_importados;
create policy dashy_importados_ler on public.dashy_importados for select to authenticated
  using (privado.usuario_ativo() and (privado.eh_admin() or usuario_id = (select auth.uid())));

-- ---------------------------------------------------------------------
-- Resumo do que dá para importar (botão "Importar leads" e a tela).
-- Disponível = lido do Dashy, com celular/telefone válido e ainda não
-- importado por esta pessoa.
-- ---------------------------------------------------------------------
create or replace function public.dashy_importacao_resumo()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_eu  uuid := (select auth.uid());
  v_res jsonb;
begin
  if not privado.usuario_ativo() then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;
  with lidos as (
    select d.*,
           case when d.telefone ~ '^\+55[1-9][1-9][0-9]{8,9}$'
                then exists (select 1 from public.janelas_ddd j where j.ddd = substr(d.telefone, 4, 2)::smallint)
                else false end as tel_ok,
           exists (select 1 from public.dashy_importados i where i.usuario_id = v_eu and i.dashy_id = d.dashy_id) as ja
      from public.dashy_leads d
     where d.usuario_id = v_eu
  ), novos as (
    select * from lidos where not ja
  )
  select jsonb_build_object(
           'lidos', (select count(*) from lidos),
           'ja_importados', (select count(*) from lidos where ja),
           'disponiveis', (select count(*) from novos where tel_ok),
           'sem_telefone', (select count(*) from novos where not tel_ok),
           -- Disponíveis por etapa do Dashy e responsável (a tela soma conforme os filtros).
           'grupos', coalesce((
             select jsonb_agg(jsonb_build_object('chave', g.chave, 'pipeline', g.pipeline, 'etapa', g.etapa, 'dono', g.dono, 'n', g.n)
                              order by g.pipeline nulls last, g.etapa nulls last, g.dono)
               from (select coalesce(pipeline_id, '') || '|' || coalesce(etapa_id, '') as chave,
                            max(pipeline) as pipeline, max(etapa) as etapa, coalesce(dono, '') as dono, count(*) as n
                       from novos where tel_ok group by 1, 4) g), '[]'::jsonb),
           'ultima_leitura_em', (select c.ultima_leitura_em from public.dashy_conexoes c where c.usuario_id = v_eu),
           'conectado', exists (select 1 from public.dashy_conexoes c where c.usuario_id = v_eu and c.status = 'conectado'),
           'meu_nome', (select c.dashy_nome from public.dashy_conexoes c where c.usuario_id = v_eu))
    into v_res;
  return v_res;
end
$$;

-- ---------------------------------------------------------------------
-- Importa para a discagem os leads disponíveis da leitura do Dashy.
--   p_campanha  campanha ativa que recebe os leads
--   p_etapas    chaves 'pipeline_id|etapa_id' (null = todas)
--   p_dono      responsável no Dashy (null = todos)
-- Telefone que já é lead na campanha fica de fora (duplicado), como na
-- importação por planilha.
-- ---------------------------------------------------------------------
create or replace function public.importar_leads_dashy(p_campanha uuid, p_etapas text[] default null, p_dono text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_eu        uuid := (select auth.uid());
  v_campanha  public.campanhas;
  v_base      public.bases;
  v_total     integer;
  v_inseridos integer;
begin
  if not privado.usuario_ativo() then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;
  select * into v_campanha from public.campanhas where id = p_campanha and ativa;
  if v_campanha.id is null then
    raise exception 'Campanha inexistente ou inativa.' using errcode = '22023';
  end if;
  -- Uma importação por pessoa de cada vez.
  perform pg_advisory_xact_lock(hashtext('discadora:importar-dashy:' || v_eu::text));

  select count(*) into v_total
    from public.dashy_leads d
   where d.usuario_id = v_eu
     and case when d.telefone ~ '^\+55[1-9][1-9][0-9]{8,9}$'
              then exists (select 1 from public.janelas_ddd j where j.ddd = substr(d.telefone, 4, 2)::smallint)
              else false end
     and not exists (select 1 from public.dashy_importados i where i.usuario_id = v_eu and i.dashy_id = d.dashy_id)
     and (p_etapas is null or coalesce(d.pipeline_id, '') || '|' || coalesce(d.etapa_id, '') = any (p_etapas))
     and (p_dono is null or coalesce(d.dono, '') = p_dono);
  if v_total = 0 then
    return jsonb_build_object('base', null, 'importados', 0, 'duplicados', 0);
  end if;

  insert into public.bases (nome, dono_id, campanha_id, origem, total_linhas, importados, rejeitados, importado_por)
  values (left('Dashy · ' || v_campanha.nome || ' · ' || to_char(now() at time zone 'America/Sao_Paulo', 'DD/MM HH24:MI'), 120),
          v_eu, v_campanha.id, 'crm', v_total, 0, 0, v_eu)
  returning * into v_base;

  with candidatos as (
    select d.*
      from public.dashy_leads d
     where d.usuario_id = v_eu
       and case when d.telefone ~ '^\+55[1-9][1-9][0-9]{8,9}$'
                then exists (select 1 from public.janelas_ddd j where j.ddd = substr(d.telefone, 4, 2)::smallint)
                else false end
       and not exists (select 1 from public.dashy_importados i where i.usuario_id = v_eu and i.dashy_id = d.dashy_id)
       and (p_etapas is null or coalesce(d.pipeline_id, '') || '|' || coalesce(d.etapa_id, '') = any (p_etapas))
       and (p_dono is null or coalesce(d.dono, '') = p_dono)
  ), um_por_telefone as (
    -- Dois leads do Dashy com o mesmo telefone: entra o atualizado por último.
    select distinct on (c.telefone) c.*
      from candidatos c
     order by c.telefone, c.atualizado_em desc nulls last, c.dashy_id
  ), novos as (
    insert into public.leads (base_id, campanha_id, dono_id, nome, telefone, email, origem, observacao, dashy_id)
    select v_base.id, v_campanha.id, v_eu,
           case when length(btrim(u.nome)) >= 2 then left(btrim(u.nome), 120) else 'Lead do Dashy' end,
           u.telefone,
           case when btrim(coalesce(u.email, '')) ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then lower(btrim(u.email)) end,
           left(coalesce(nullif(btrim(u.origem), ''), 'Dashy'), 120),
           left(concat_ws(' · ', 'Dashy: ' || concat_ws(' › ', nullif(u.pipeline, ''), nullif(u.etapa, '')),
                          nullif(btrim(coalesce(u.empresa, '')), ''),
                          case when u.valor is not null then 'R$ ' || translate(to_char(u.valor, 'FM999,999,999,990.00'), ',.', '.,') end), 2000),
           u.dashy_id
      from um_por_telefone u
    on conflict (campanha_id, telefone) do nothing
    returning id, dashy_id
  ), eventos as (
    insert into public.eventos_lead (lead_id, usuario_id, tipo, descricao)
    select n.id, v_eu, 'importado', left('Importado do Dashy na base ' || v_base.nome, 300) from novos n
    returning 1
  ), marcados as (
    insert into public.dashy_importados (usuario_id, dashy_id, lead_id, base_id, resultado)
    select v_eu, c.dashy_id, n.id, case when n.id is not null then v_base.id end,
           case when n.id is not null then 'importado' else 'duplicado' end
      from candidatos c
      left join novos n on n.dashy_id = c.dashy_id
    on conflict (usuario_id, dashy_id) do nothing
    returning 1
  )
  select (select count(*) from novos) into v_inseridos;

  if v_inseridos = 0 then
    -- Todos já eram leads nesta campanha: não deixa uma base vazia.
    delete from public.bases where id = v_base.id;
    return jsonb_build_object('base', null, 'importados', 0, 'duplicados', v_total);
  end if;

  update public.bases
     set importados = v_inseridos, rejeitados = v_total - v_inseridos
   where id = v_base.id
  returning * into v_base;

  return jsonb_build_object('base', to_jsonb(v_base), 'importados', v_inseridos, 'duplicados', v_total - v_inseridos);
end
$$;

-- ---------------------------------------------------------------------
-- Permissões
-- ---------------------------------------------------------------------
revoke all on public.dashy_importados from anon, authenticated;
grant select on public.dashy_importados to authenticated;
grant select, insert, update, delete on public.dashy_importados to service_role;

revoke all on function public.dashy_importacao_resumo(), public.importar_leads_dashy(uuid, text[], text) from public, anon;
grant execute on function public.dashy_importacao_resumo(), public.importar_leads_dashy(uuid, text[], text) to authenticated;

commit;
