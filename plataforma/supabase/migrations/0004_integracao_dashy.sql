-- =====================================================================
-- Discadora Life · Preditiva & Manual
-- Migration 0004: Integrações > Dashy CRM.
--
--   Conexão     cada usuário entra com o próprio e-mail e senha do Dashy (tela
--               Integrações). O backend guarda só a sessão do Dashy cifrada e,
--               se o usuário deixar, a senha cifrada para reconectar sozinho.
--   Leituras    os leads que o usuário enxerga no Dashy são copiados para
--               dashy_leads (somente leitura) pelo backend: na hora (botão
--               "Atualizar leitura") e em segundo plano (agendador do banco).
--   Registros   toda tabulação da Discadora (manual e preditiva) entra na fila
--               dashy_registros e é registrada como atividade de ligação no
--               lead do Dashy, uma a uma, das 20h às 22h (ou na hora, em
--               "Forçar envio").
--   Log         dashy_eventos guarda cada conexão, leitura e envio.
--
-- Como aplicar: Supabase > SQL Editor > New query > cole este arquivo > Run.
-- Pode rodar mais de uma vez.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- Credenciais e configuração (schema privado: o navegador não enxerga)
-- ---------------------------------------------------------------------
create table if not exists privado.credenciais_dashy (
  usuario_id       uuid primary key references public.perfis (id) on delete cascade,
  email            text not null,
  senha_cifrada    text,          -- só com "Reconectar sozinho"; AES-256-GCM no backend
  refresh_cifrado  text,          -- sessão do Dashy (Supabase Auth do Dashy)
  access_cifrado   text,
  access_expira_em timestamptz,
  atualizado_em    timestamptz not null default now()
);

-- Endereço e chave PÚBLICA do Dashy (descobertos no site dele) e o endereço
-- que o agendador do banco chama na Vercel, com a assinatura do backend.
create table if not exists privado.dashy_config (
  id             smallint primary key default 1 check (id = 1),
  url            text,
  chave          text,
  descoberto_em  timestamptz,
  agenda_url     text,
  agenda_segredo text,
  atualizado_em  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Conexão de cada usuário (status, última leitura, trava do job)
-- ---------------------------------------------------------------------
create table if not exists public.dashy_conexoes (
  usuario_id            uuid primary key references public.perfis (id) on delete cascade,
  status                text not null default 'desconectado'
                          check (status in ('conectado', 'reconectar', 'desconectado')),
  email                 text,
  dashy_usuario_id      text,
  dashy_nome            text,
  dashy_papel           text,
  guarda_senha          boolean not null default false,
  conectado_em          timestamptz,
  ultima_leitura_em     timestamptz,   -- última leitura concluída com sucesso
  ultima_leitura_status text check (ultima_leitura_status in ('ok', 'erro', 'em_andamento')),
  leads_lidos           integer not null default 0,
  leitura_iniciada_em   timestamptz,   -- leitura em andamento (feita em partes)
  leitura_cursor        text,
  leitura_parcial       integer not null default 0,
  ultimo_erro           text,
  ultimo_envio_em       timestamptz,
  trava_ate             timestamptz,   -- uma operação por vez por usuário
  atualizado_em         timestamptz not null default now()
);
drop trigger if exists dashy_conexoes_atualizado on public.dashy_conexoes;
create trigger dashy_conexoes_atualizado before update on public.dashy_conexoes
  for each row execute function privado.tocar_atualizado_em();

-- Log de conexões, leituras e envios.
create table if not exists public.dashy_eventos (
  id          bigint generated always as identity primary key,
  usuario_id  uuid not null references public.perfis (id) on delete cascade,
  tipo        text not null check (tipo in ('conexao', 'desconexao', 'leitura', 'envio', 'sessao')),
  status      text not null check (status in ('ok', 'erro', 'info')),
  origem      text not null default 'usuario' check (origem in ('usuario', 'automatico')),
  mensagem    text not null check (length(mensagem) <= 500),
  quantidade  integer,
  duracao_ms  integer,
  criado_em   timestamptz not null default now()
);
create index if not exists dashy_eventos_usuario on public.dashy_eventos (usuario_id, criado_em desc);

-- Leads do Dashy (cópia somente leitura do que o usuário enxerga lá).
create table if not exists public.dashy_leads (
  usuario_id     uuid not null references public.perfis (id) on delete cascade,
  dashy_id       text not null,
  nome           text not null default '',
  empresa        text,
  telefone       text,          -- +55DDDNÚMERO quando dá para normalizar
  telefone_bruto text,
  email          text,
  origem         text,
  etapa_id       text,
  etapa          text,
  pipeline_id    text,
  pipeline       text,
  valor          numeric(14,2),
  dono           text,
  criado_em      timestamptz,
  atualizado_em  timestamptz,
  lido_em        timestamptz not null default now(),
  primary key (usuario_id, dashy_id)
);
create index if not exists dashy_leads_telefone on public.dashy_leads (usuario_id, telefone);
create index if not exists dashy_leads_lido on public.dashy_leads (usuario_id, lido_em);

-- Ligações da Discadora por telefone (painel: tentativas e última ligação).
create index if not exists chamadas_telefone on public.chamadas (telefone, iniciada_em desc);

-- Fila de registros: uma linha por tabulação.
create table if not exists public.dashy_registros (
  id                  uuid primary key default gen_random_uuid(),
  chamada_id          uuid not null unique references public.chamadas (id) on delete cascade,
  usuario_id          uuid not null references public.perfis (id) on delete cascade,
  lead_id             uuid,
  lead_nome           text,
  telefone            text not null,
  tabulacao           public.tabulacao not null,
  tabulado_por        text,
  modo                public.modo_discagem not null,
  observacao          text,
  agendado_para       timestamptz,
  proxima_tentativa_em timestamptz,
  duracao_seg         integer,
  ligada_em           timestamptz,
  tabulado_em         timestamptz not null,
  status              text not null default 'aguardando'
                        check (status in ('aguardando', 'enviando', 'importado', 'ok', 'erro')),
  erro_codigo         text,
  ultimo_erro         text check (length(ultimo_erro) <= 500),
  tentativas          smallint not null default 0,
  dashy_lead_id       text,
  dashy_lead_nome     text,
  dashy_atividade_id  uuid,
  dashy_tarefa_id     uuid,
  enviado_em          timestamptz,
  origem_envio        text check (origem_envio in ('automatico', 'forcado')),
  criado_em           timestamptz not null default now(),
  atualizado_em       timestamptz not null default now()
);
create index if not exists dashy_registros_usuario on public.dashy_registros (usuario_id, tabulado_em desc);
create index if not exists dashy_registros_fila on public.dashy_registros (usuario_id, status, tabulado_em)
  where status in ('aguardando', 'enviando', 'erro');
create index if not exists dashy_registros_dia on public.dashy_registros (tabulado_em);
drop trigger if exists dashy_registros_atualizado on public.dashy_registros;
create trigger dashy_registros_atualizado before update on public.dashy_registros
  for each row execute function privado.tocar_atualizado_em();

-- Toda tabulação (do SDR ou do sistema, manual ou preditiva) entra na fila.
create or replace function privado.enfileirar_registro_dashy()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_lead public.leads;
begin
  if new.tabulado_em is null or new.tabulacao is null
     or (tg_op = 'UPDATE' and old.tabulado_em is not null) then
    return new;
  end if;
  select * into v_lead from public.leads where id = new.lead_id;
  insert into public.dashy_registros (chamada_id, usuario_id, lead_id, lead_nome, telefone, tabulacao, tabulado_por,
                                      modo, observacao, agendado_para, proxima_tentativa_em, duracao_seg, ligada_em, tabulado_em)
  values (new.id, new.usuario_id, new.lead_id, v_lead.nome, new.telefone, new.tabulacao, new.tabulado_por,
          new.modo, new.observacao, new.agendado_para, v_lead.proxima_tentativa_em, new.duracao_seg, new.iniciada_em, new.tabulado_em)
  on conflict (chamada_id) do nothing;
  return new;
exception when others then
  -- A fila do Dashy nunca impede a tabulação.
  raise warning 'fila do Dashy: %', sqlerrm;
  return new;
end
$$;
drop trigger if exists chamadas_fila_dashy on public.chamadas;
create trigger chamadas_fila_dashy after insert or update of tabulado_em on public.chamadas
  for each row execute function privado.enfileirar_registro_dashy();

-- ---------------------------------------------------------------------
-- RLS: cada um vê o seu; o administrador vê todos. Só o backend grava.
-- ---------------------------------------------------------------------
alter table public.dashy_conexoes  enable row level security;
alter table public.dashy_eventos   enable row level security;
alter table public.dashy_leads     enable row level security;
alter table public.dashy_registros enable row level security;

drop policy if exists dashy_conexoes_ler on public.dashy_conexoes;
create policy dashy_conexoes_ler on public.dashy_conexoes for select to authenticated
  using (privado.eh_admin() or (usuario_id = (select auth.uid()) and privado.usuario_ativo()));
drop policy if exists dashy_eventos_ler on public.dashy_eventos;
create policy dashy_eventos_ler on public.dashy_eventos for select to authenticated
  using (privado.eh_admin() or (usuario_id = (select auth.uid()) and privado.usuario_ativo()));
drop policy if exists dashy_leads_ler on public.dashy_leads;
create policy dashy_leads_ler on public.dashy_leads for select to authenticated
  using (privado.eh_admin() or (usuario_id = (select auth.uid()) and privado.usuario_ativo()));
drop policy if exists dashy_registros_ler on public.dashy_registros;
create policy dashy_registros_ler on public.dashy_registros for select to authenticated
  using (privado.eh_admin() or (usuario_id = (select auth.uid()) and privado.usuario_ativo()));

-- ---------------------------------------------------------------------
-- Painel Dashy (somente leitura): filtros, ordenação e paginação no banco.
-- Tentativas, última ligação e última tabulação vêm das ligações da
-- Discadora para o mesmo telefone (de toda a equipe).
-- ---------------------------------------------------------------------
create or replace function public.dashy_painel(
  p_usuario  uuid default null,
  p_nome     text default null,
  p_telefone text default null,
  p_etapa    text default null,
  p_origem   text default null,
  p_valor_min numeric default null,
  p_valor_max numeric default null,
  p_ordem    text default 'atualizado',
  p_limite   integer default 50,
  p_offset   integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_eu      uuid := (select auth.uid());
  v_usuario uuid := coalesce(p_usuario, v_eu);
  v_digitos text := nullif(regexp_replace(coalesce(p_telefone, ''), '\D', '', 'g'), '');
  v_nome    text := nullif(btrim(coalesce(p_nome, '')), '');
  v_res     jsonb;
begin
  if not privado.usuario_ativo() then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;
  if v_usuario <> v_eu and not privado.eh_admin() then
    raise exception 'Só o administrador vê o painel de outro usuário.' using errcode = '42501';
  end if;
  p_limite := least(greatest(coalesce(p_limite, 50), 1), 200);
  p_offset := greatest(coalesce(p_offset, 0), 0);

  with base as (
    select l.* from public.dashy_leads l
     where l.usuario_id = v_usuario
       and (v_nome is null or l.nome ilike '%' || v_nome || '%' or l.empresa ilike '%' || v_nome || '%')
       and (v_digitos is null or regexp_replace(coalesce(l.telefone, l.telefone_bruto, ''), '\D', '', 'g') like '%' || v_digitos || '%')
       and (nullif(p_etapa, '') is null or l.etapa = p_etapa)
       and (nullif(p_origem, '') is null or l.origem = p_origem)
       and (p_valor_min is null or l.valor >= p_valor_min)
       and (p_valor_max is null or l.valor <= p_valor_max)
  ),
  lig as (
    select c.telefone,
           count(*)::integer as tentativas,
           max(c.iniciada_em) as ultima_ligacao,
           (array_agg(c.tabulacao order by c.tabulado_em desc) filter (where c.tabulacao is not null))[1] as ultima_tabulacao,
           max(c.tabulado_em) as ultima_tabulacao_em
      from public.chamadas c
     where c.telefone in (select b.telefone from base b where b.telefone is not null)
     group by c.telefone
  ),
  juntos as (
    select b.*, coalesce(g.tentativas, 0) as tentativas, g.ultima_ligacao, g.ultima_tabulacao, g.ultima_tabulacao_em
      from base b left join lig g on g.telefone = b.telefone
  ),
  pagina as (
    select * from juntos j
     order by
       case when p_ordem = 'tentativas' then j.tentativas end desc nulls last,
       case when p_ordem = 'tentativas_asc' then j.tentativas end asc nulls last,
       case when p_ordem = 'ultima_ligacao' then j.ultima_ligacao end desc nulls last,
       case when p_ordem = 'ultima_tabulacao' then j.ultima_tabulacao_em end desc nulls last,
       case when p_ordem = 'valor' then j.valor end desc nulls last,
       case when p_ordem = 'nome' then j.nome end asc,
       j.atualizado_em desc nulls last, j.dashy_id
     limit p_limite offset p_offset
  )
  select jsonb_build_object(
    'total', (select count(*) from base),
    'linhas', coalesce((select jsonb_agg(jsonb_build_object(
        'dashy_id', p.dashy_id, 'nome', p.nome, 'empresa', p.empresa, 'telefone', p.telefone,
        'telefone_bruto', p.telefone_bruto, 'email', p.email, 'origem', p.origem, 'etapa', p.etapa,
        'pipeline', p.pipeline, 'valor', p.valor, 'dono', p.dono, 'atualizado_em', p.atualizado_em,
        'tentativas', p.tentativas, 'ultima_ligacao', p.ultima_ligacao,
        'ultima_tabulacao', p.ultima_tabulacao, 'ultima_tabulacao_em', p.ultima_tabulacao_em)) from pagina p), '[]'::jsonb),
    'etapas', coalesce((select jsonb_agg(e order by e) from (select distinct etapa as e from public.dashy_leads
                         where usuario_id = v_usuario and etapa is not null) x), '[]'::jsonb),
    'origens', coalesce((select jsonb_agg(o order by o) from (select distinct origem as o from public.dashy_leads
                          where usuario_id = v_usuario and origem is not null and origem <> '') y), '[]'::jsonb))
  into v_res;
  return v_res;
end
$$;

-- Relatório de registros (administrador): um usuário ou a equipe, num período.
create or replace function public.dashy_relatorio(p_inicio date, p_fim date, p_usuario uuid default null)
returns table (
  tabulado_em timestamptz, usuario text, lead_nome text, telefone text, tabulacao public.tabulacao,
  modo public.modo_discagem, tabulado_por text, observacao text, agendado_para timestamptz, duracao_seg integer,
  status text, ultimo_erro text, dashy_lead_nome text, enviado_em timestamptz, tentativas smallint)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not privado.eh_admin() then
    raise exception 'Só o administrador extrai o relatório.' using errcode = '42501';
  end if;
  if p_inicio is null or p_fim is null or p_fim < p_inicio or p_fim - p_inicio > 366 then
    raise exception 'Período inválido (até 1 ano).' using errcode = '22023';
  end if;
  return query
    select r.tabulado_em, p.nome, r.lead_nome, r.telefone, r.tabulacao, r.modo, r.tabulado_por, r.observacao,
           r.agendado_para, r.duracao_seg, r.status, r.ultimo_erro, r.dashy_lead_nome, r.enviado_em, r.tentativas
      from public.dashy_registros r
      join public.perfis p on p.id = r.usuario_id
     where r.tabulado_em >= (p_inicio::timestamp at time zone 'America/Sao_Paulo')
       and r.tabulado_em <  ((p_fim + 1)::timestamp at time zone 'America/Sao_Paulo')
       and (p_usuario is null or r.usuario_id = p_usuario)
     order by r.tabulado_em desc
     limit 50000;
end
$$;

-- ---------------------------------------------------------------------
-- Funções do backend (service_role)
-- ---------------------------------------------------------------------
create or replace function public.srv_dashy_credenciais(p_usuario uuid)
returns setof privado.credenciais_dashy
language sql
stable
security definer
set search_path = ''
as $$
  select * from privado.credenciais_dashy where usuario_id = p_usuario;
$$;

-- p_dados: só as chaves presentes mudam (email, senha_cifrada, refresh_cifrado,
-- access_cifrado, access_expira_em). Valor null apaga.
create or replace function public.srv_dashy_salvar_credenciais(p_usuario uuid, p_dados jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into privado.credenciais_dashy (usuario_id, email, senha_cifrada, refresh_cifrado, access_cifrado, access_expira_em)
  values (p_usuario, coalesce(p_dados ->> 'email', ''), p_dados ->> 'senha_cifrada', p_dados ->> 'refresh_cifrado',
          p_dados ->> 'access_cifrado', (p_dados ->> 'access_expira_em')::timestamptz)
  on conflict (usuario_id) do update set
    email            = case when p_dados ? 'email' then excluded.email else privado.credenciais_dashy.email end,
    senha_cifrada    = case when p_dados ? 'senha_cifrada' then excluded.senha_cifrada else privado.credenciais_dashy.senha_cifrada end,
    refresh_cifrado  = case when p_dados ? 'refresh_cifrado' then excluded.refresh_cifrado else privado.credenciais_dashy.refresh_cifrado end,
    access_cifrado   = case when p_dados ? 'access_cifrado' then excluded.access_cifrado else privado.credenciais_dashy.access_cifrado end,
    access_expira_em = case when p_dados ? 'access_expira_em' then excluded.access_expira_em else privado.credenciais_dashy.access_expira_em end,
    atualizado_em    = now();
end
$$;

create or replace function public.srv_dashy_remover_credenciais(p_usuario uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from privado.credenciais_dashy where usuario_id = p_usuario;
$$;

create or replace function public.srv_dashy_config()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select jsonb_build_object('url', url, 'chave', chave, 'descoberto_em', descoberto_em,
                                              'agenda_url', agenda_url, 'agenda_ok', agenda_segredo is not null)
                     from privado.dashy_config where id = 1), '{}'::jsonb);
$$;

create or replace function public.srv_dashy_salvar_config(p_url text, p_chave text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into privado.dashy_config (id, url, chave, descoberto_em) values (1, p_url, p_chave, now())
  on conflict (id) do update set url = excluded.url, chave = excluded.chave, descoberto_em = now(), atualizado_em = now();
$$;

-- Endereço que o agendador do banco chama (a assinatura vem do backend).
create or replace function public.srv_dashy_preparar_agenda(p_url text, p_segredo text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into privado.dashy_config (id, agenda_url, agenda_segredo) values (1, p_url, p_segredo)
  on conflict (id) do update set agenda_url = excluded.agenda_url, agenda_segredo = excluded.agenda_segredo, atualizado_em = now()
   where privado.dashy_config.agenda_url is distinct from excluded.agenda_url
      or privado.dashy_config.agenda_segredo is distinct from excluded.agenda_segredo;
$$;

-- Uma operação por vez por usuário (leitura, envio, renovação da sessão).
create or replace function public.srv_dashy_travar(p_usuario uuid, p_segundos integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ok boolean;
begin
  update public.dashy_conexoes
     set trava_ate = now() + make_interval(secs => least(greatest(p_segundos, 5), 300))
   where usuario_id = p_usuario and (trava_ate is null or trava_ate < now())
  returning true into v_ok;
  return coalesce(v_ok, false);
end
$$;

create or replace function public.srv_dashy_destravar(p_usuario uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.dashy_conexoes set trava_ate = null where usuario_id = p_usuario;
$$;

-- Diagnóstico da integração (rota /api/config?diagnostico=1).
create or replace function public.srv_dashy_diagnostico()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_job boolean := false;
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    execute 'select exists (select 1 from cron.job where jobname = ''discadora-dashy'')' into v_job;
  end if;
  return jsonb_build_object(
    'pg_net', exists (select 1 from pg_extension where extname = 'pg_net'),
    'job_dashy', v_job,
    'agenda_pronta', exists (select 1 from privado.dashy_config where agenda_url is not null and agenda_segredo is not null),
    'conexoes', (select count(*) from public.dashy_conexoes where status = 'conectado'),
    'fila', (select count(*) from public.dashy_registros where status in ('aguardando', 'erro')));
end
$$;

-- ---------------------------------------------------------------------
-- Agendador: chama a Vercel a cada 3 minutos (07h-22h de Brasília). O
-- backend decide o que fazer: leituras atrasadas e, das 20h às 22h, a fila.
-- ---------------------------------------------------------------------
create or replace function privado.dashy_disparar_agenda()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cfg privado.dashy_config;
begin
  select * into v_cfg from privado.dashy_config where id = 1;
  if v_cfg.agenda_url is null or v_cfg.agenda_segredo is null
     or not exists (select 1 from pg_extension where extname = 'pg_net') then
    return;
  end if;
  if not exists (select 1 from public.dashy_conexoes where status = 'conectado') then
    return;
  end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 59000)'
    using v_cfg.agenda_url, '{"acao":"agenda"}'::jsonb,
          jsonb_build_object('Content-Type', 'application/json', 'X-Agenda-Dashy', v_cfg.agenda_segredo);
end
$$;

-- Limpeza: log do Dashy por 90 dias e registros enviados por 1 ano.
create or replace function privado.manutencao()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform privado.fechar_sessoes_sem_heartbeat();
  delete from privado.limites_api where janela < now() - interval '10 minutes';
  delete from privado.webhook_eventos where recebido_em < now() - interval '30 days';
  delete from public.dashy_eventos where criado_em < now() - interval '90 days';
  delete from public.dashy_registros where status = 'ok' and tabulado_em < now() - interval '1 year';
  -- Envio que travou no meio (função interrompida): volta para a fila.
  update public.dashy_registros set status = 'aguardando'
   where status = 'enviando' and atualizado_em < now() - interval '10 minutes';
end
$$;

-- ---------------------------------------------------------------------
-- Permissões
-- ---------------------------------------------------------------------
revoke all on public.dashy_conexoes, public.dashy_eventos, public.dashy_leads, public.dashy_registros from anon, authenticated;
grant select on public.dashy_conexoes, public.dashy_eventos, public.dashy_leads, public.dashy_registros to authenticated;
grant select, insert, update, delete on public.dashy_conexoes, public.dashy_eventos, public.dashy_leads, public.dashy_registros to service_role;
grant usage, select on all sequences in schema public to service_role;
grant all on privado.credenciais_dashy, privado.dashy_config to service_role;
revoke all on privado.credenciais_dashy, privado.dashy_config from public, anon, authenticated;

revoke all on function public.dashy_painel(uuid, text, text, text, text, numeric, numeric, text, integer, integer),
                       public.dashy_relatorio(date, date, uuid),
                       public.srv_dashy_credenciais(uuid), public.srv_dashy_salvar_credenciais(uuid, jsonb),
                       public.srv_dashy_remover_credenciais(uuid), public.srv_dashy_config(),
                       public.srv_dashy_salvar_config(text, text), public.srv_dashy_preparar_agenda(text, text),
                       public.srv_dashy_travar(uuid, integer), public.srv_dashy_destravar(uuid),
                       public.srv_dashy_diagnostico(),
                       privado.enfileirar_registro_dashy(), privado.dashy_disparar_agenda()
  from public, anon, authenticated;
grant execute on function public.dashy_painel(uuid, text, text, text, text, numeric, numeric, text, integer, integer),
                          public.dashy_relatorio(date, date, uuid)
  to authenticated;
grant execute on function public.srv_dashy_credenciais(uuid), public.srv_dashy_salvar_credenciais(uuid, jsonb),
                          public.srv_dashy_remover_credenciais(uuid), public.srv_dashy_config(),
                          public.srv_dashy_salvar_config(text, text), public.srv_dashy_preparar_agenda(text, text),
                          public.srv_dashy_travar(uuid, integer), public.srv_dashy_destravar(uuid),
                          public.srv_dashy_diagnostico(), privado.dashy_disparar_agenda()
  to service_role;

-- ---------------------------------------------------------------------
-- Realtime (status da conexão e fila mudam na tela) e agendador
-- ---------------------------------------------------------------------
do $do$
declare
  v_tabela text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime' and not puballtables) then
    foreach v_tabela in array array['dashy_conexoes', 'dashy_registros'] loop
      if not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_tabela) then
        execute format('alter publication supabase_realtime add table public.%I', v_tabela);
      end if;
    end loop;
  end if;

  begin
    create extension if not exists pg_net;
  exception when others then
    raise notice 'pg_net indisponível (%). Habilite em Database > Extensions > pg_net e rode de novo.', sqlerrm;
  end;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('discadora-dashy', '*/3 10-23,0 * * *', $cron$select privado.dashy_disparar_agenda()$cron$);
  end if;
end
$do$;

commit;
