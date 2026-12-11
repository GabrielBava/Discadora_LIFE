-- =====================================================================
-- Discadora Life · Preditiva & Manual
-- Migration 0001: schema, RLS, RPCs e dados de referência.
--
-- Como aplicar (uma vez, num projeto Supabase novo):
--   Supabase > SQL Editor > New query > cole este arquivo inteiro > Run.
--   Tudo roda numa transação: se der erro, nada fica pela metade.
--   (Quem usa a CLI pode rodar "supabase db push" com o projeto linkado.)
-- (Projetos que aplicaram uma versão anterior desta migration: rodem também a
--  0002_permissoes_backend.sql, que dá ao backend as permissões nas tabelas,
--  e a 0003_webphone_embutido.sql, que liga o webphone da Discadora.)
-- (Todos os projetos: depois desta, rodem a 0004_integracao_dashy.sql, que
--  cria o módulo Integrações > Dashy, e a 0005_importar_leads_dashy.sql, que
--  leva os leads lidos do Dashy para a discagem.)
-- Depois de aplicar (passo a passo completo em plataforma/docs/IMPLANTACAO.md):
--   * Authentication > Sign In / Providers: desligar "Allow new users to sign up".
--   * Primeiro admin: inserir o e-mail em public.lista_acesso com papel 'admin'
--     e criar o usuário em Authentication > Users > Add user.
--
-- Regras gerais:
--   * Toda tabela de public tem RLS. SDR ativo vê só o que é dele; admin ativo
--     vê tudo; perfil inativo não vê nada (além do próprio perfil).
--   * O schema "privado" não é exposto pela API do Supabase e guarda segredos
--     (token Api4Com cifrado pelo backend) e funções internas.
--   * O navegador só lê (RLS) e escreve por RPC. As escritas da telefonia
--     (discar, aviso do webhook, tabular, custo, stop-loss) passam pelas rotas
--     /api da Vercel, que usam as funções srv_* (só a chave secreta executa).
-- =====================================================================

begin;

create schema if not exists privado;
revoke all on schema privado from public;
-- authenticated precisa de USAGE só para as funções auxiliares usadas na RLS.
grant usage on schema privado to authenticated;

-- ---------------------------------------------------------------------
-- Tipos
-- ---------------------------------------------------------------------
create type public.papel_usuario     as enum ('admin', 'sdr');
create type public.status_usuario    as enum ('ativo', 'inativo');
create type public.modo_webphone     as enum ('embutido', 'extensao');
create type public.modo_discagem     as enum ('preditiva', 'manual');
create type public.turno             as enum ('manha', 'tarde', 'fim_dia');
create type public.status_lead       as enum ('novo', 'em_tentativa', 'contatado', 'agendado', 'descartado', 'invalido', 'transbordo');
create type public.retorno_pabx      as enum ('atendida', 'caixa_postal', 'ocupado', 'nao_atende', 'numero_invalido', 'cancelada', 'tempo_expirado', 'falha');
create type public.tabulacao         as enum ('conversou', 'agendou', 'descartar', 'nao_atendeu');
create type public.estado_operador   as enum ('offline', 'pausado', 'disponivel', 'discando', 'em_ligacao', 'pos_atendimento');
create type public.status_transbordo as enum ('pendente', 'enviado', 'devolvido');

-- ---------------------------------------------------------------------
-- Utilitário: atualizado_em
-- ---------------------------------------------------------------------
create or replace function privado.tocar_atualizado_em()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.atualizado_em := now();
  return new;
end
$$;

-- ---------------------------------------------------------------------
-- Acesso e perfis
-- ---------------------------------------------------------------------
create table public.lista_acesso (
  email      text primary key check (email = lower(email) and position('@' in email) > 1),
  nome       text not null,
  papel      public.papel_usuario not null default 'sdr',
  criado_em  timestamptz not null default now(),
  criado_por uuid
);
comment on table public.lista_acesso is 'Whitelist: só estes e-mails ganham perfil ativo ao aceitar o convite.';

create table public.perfis (
  id            uuid primary key references auth.users (id) on delete cascade,
  email         text not null unique,
  nome          text not null,
  papel         public.papel_usuario  not null default 'sdr',
  status        public.status_usuario not null default 'inativo',
  ramal         text check (ramal ~ '^[0-9A-Za-z_.-]{1,32}$'),
  bina          text check (bina ~ '^\+55[1-9][1-9][0-9]{8,9}$'),
  modo_webphone public.modo_webphone not null default 'embutido', -- webphone da Discadora (JsSIP)
  token_status  text not null default 'ausente' check (token_status in ('ausente', 'valido', 'invalido')),
  token_validado_em timestamptz,
  api4com_nome  text,                              -- dono do token na Api4Com (GET /users/me)
  webhook_ok    boolean not null default false,    -- Integração de Usuário (webhook) configurada
  deve_trocar_senha boolean not null default false, -- senha provisória definida pelo admin
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
comment on column public.perfis.ramal is 'username do ramal Api4Com (GET /integrations, gateway sippulse). Não é segredo.';
comment on column public.perfis.token_status is 'Só o status. O token em si nunca sai do backend.';
create trigger perfis_atualizado before update on public.perfis
  for each row execute function privado.tocar_atualizado_em();

create table privado.credenciais_api4com (
  usuario_id           uuid primary key references public.perfis (id) on delete cascade,
  token_cifrado        text not null,    -- AES-256-GCM no backend: "v1.<iv>.<tag>.<dados>" em base64url
  sip_dominio          text,
  sip_ramal            text,
  integracao_id        bigint,           -- id da Integração de Usuário (webhook) na Api4Com
  api4com_uuid         text unique,      -- dono do token (GET /users/me): um usuário Api4Com por perfil
  validado_em          timestamptz,
  atualizado_em        timestamptz not null default now()
);

-- Funções auxiliares da RLS (security definer: leem perfis sem recursão de RLS).
create or replace function privado.usuario_ativo()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.perfis p
     where p.id = (select auth.uid()) and p.status = 'ativo'
  );
$$;

create or replace function privado.eh_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.perfis p
     where p.id = (select auth.uid()) and p.status = 'ativo' and p.papel = 'admin'
  );
$$;

-- Novo usuário no Auth: cria o perfil. Só fica ativo se o e-mail estiver na lista.
create or replace function privado.novo_usuario()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_acesso public.lista_acesso;
begin
  select * into v_acesso from public.lista_acesso where email = lower(new.email);
  insert into public.perfis (id, email, nome, papel, status)
  values (
    new.id,
    lower(new.email),
    coalesce(v_acesso.nome, nullif(trim(new.raw_user_meta_data ->> 'nome'), ''), split_part(new.email, '@', 1)),
    coalesce(v_acesso.papel, 'sdr'),
    case when v_acesso.email is null then 'inativo' else 'ativo' end::public.status_usuario
  );
  return new;
end
$$;

create trigger ao_criar_usuario after insert on auth.users
  for each row execute function privado.novo_usuario();

-- ---------------------------------------------------------------------
-- Referência: turnos, janelas por DDD, motivos de pausa, configurações
-- ---------------------------------------------------------------------
create table public.turnos_horario (
  turno  public.turno primary key,
  rotulo text not null,
  inicio time not null,
  fim    time not null check (fim > inicio)
);

create table public.janelas_ddd (
  ddd             smallint primary key check (ddd between 11 and 99),
  uf              char(2) not null,
  fuso_offset_min smallint not null default -180 check (fuso_offset_min between -300 and -120),
  inicio          time not null default '08:00',
  fim             time not null default '20:00' check (fim > inicio),
  ativo           boolean not null default true
);

create table public.motivos_pausa (
  codigo     text primary key check (codigo ~ '^[a-z_]{2,32}$'),
  rotulo     text not null,
  sistema    boolean not null default false,  -- só o sistema abre (ex.: queda de conexão)
  limite_min smallint,                        -- alerta de pausa longa
  ativo      boolean not null default true,
  ordem      smallint not null default 0
);

create table public.configuracoes (
  chave          text primary key,
  valor          jsonb not null,
  atualizado_em  timestamptz not null default now(),
  atualizado_por uuid references public.perfis (id)
);
create trigger configuracoes_atualizado before update on public.configuracoes
  for each row execute function privado.tocar_atualizado_em();

-- ---------------------------------------------------------------------
-- Campanhas
-- ---------------------------------------------------------------------
create table public.campanhas (
  id                     uuid primary key default gen_random_uuid(),
  nome                   text not null unique,
  ativa                  boolean not null default true,
  script                 text not null default '',  -- chaves: {primeiro_nome} {nome} {sdr} {campanha} {origem}
  -- cadência do motor
  turnos                 public.turno[] not null default '{manha,tarde,fim_dia}',
  max_tentativas         smallint not null default 6  check (max_tentativas between 1 and 30),
  max_por_turno_dia      smallint not null default 1  check (max_por_turno_dia between 1 and 10),
  intervalo_min_minutos  integer  not null default 120 check (intervalo_min_minutos between 0 and 10080),
  toque_seg              smallint not null default 30 check (toque_seg between 10 and 90),
  pos_atendimento_seg    smallint not null default 0  check (pos_atendimento_seg between 0 and 300),
  -- tarifação (R$)
  tarifa_tentativa       numeric(10,4) not null default 0.41,
  tarifa_caixa_postal    numeric(10,4) not null default 0,
  tarifa_atendida        numeric(10,4) not null default 0,
  tarifa_minuto          numeric(10,4) not null default 0.12,
  franquia_seg           smallint not null default 30,
  incremento_seg         smallint not null default 6 check (incremento_seg > 0),
  -- stop-loss e transbordo
  sl_custo_max_sem_contato     numeric(10,2) not null default 2.50,
  sl_max_caixa_postal_seguidas smallint not null default 3,
  sl_usar_recomendacao         boolean not null default false,
  custo_mensagem               numeric(10,4) not null default 0.35,
  taxa_resposta_mensagem       numeric(5,4)  not null default 0.10 check (taxa_resposta_mensagem > 0 and taxa_resposta_mensagem <= 1),
  mensagem_transbordo          text not null default '',
  criado_em              timestamptz not null default now(),
  atualizado_em          timestamptz not null default now()
);
create trigger campanhas_atualizado before update on public.campanhas
  for each row execute function privado.tocar_atualizado_em();

-- ---------------------------------------------------------------------
-- Bases e leads
-- ---------------------------------------------------------------------
create table public.bases (
  id            uuid primary key default gen_random_uuid(),
  nome          text not null,
  dono_id       uuid not null references public.perfis (id),
  campanha_id   uuid not null references public.campanhas (id),
  origem        text not null check (origem in ('arquivo', 'crm', 'manual')),  -- manual = número avulso da discagem manual
  arquivo_nome  text,
  total_linhas  integer not null default 0,
  importados    integer not null default 0,
  rejeitados    integer not null default 0,
  importado_por uuid not null references public.perfis (id),
  criado_em     timestamptz not null default now()
);
create index bases_dono on public.bases (dono_id);
-- Uma base "Discagem avulsa" por SDR e campanha.
create unique index bases_avulsa_unica on public.bases (dono_id, campanha_id) where origem = 'manual';

create table public.leads (
  id                      uuid primary key default gen_random_uuid(),
  base_id                 uuid not null references public.bases (id) on delete cascade,
  campanha_id             uuid not null references public.campanhas (id),
  dono_id                 uuid not null references public.perfis (id),
  nome                    text not null check (length(nome) between 2 and 120),
  telefone                text not null check (telefone ~ '^\+55[1-9][1-9][0-9]{8,9}$'),
  ddd                     smallint generated always as (substr(telefone, 4, 2)::smallint) stored references public.janelas_ddd (ddd),
  email                   text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  origem                  text not null,
  observacao              text,
  status                  public.status_lead not null default 'novo',
  travas                  text[] not null default '{}'
                            check (travas <@ array['nao_ligar', 'nao_perturbe', 'numero_invalido']::text[]),
  tentativas              smallint not null default 0,
  caixas_postais_seguidas smallint not null default 0,
  teve_contato            boolean not null default false,
  custo_acumulado         numeric(12,4) not null default 0,
  ultimo_retorno          public.retorno_pabx,
  ultima_tentativa_em     timestamptz,
  proxima_tentativa_em    timestamptz,
  devolvido_em            timestamptz,  -- devolvido do transbordo: ganha uma nova tentativa além do teto
  agendado_para           timestamptz,
  reservado_por           uuid references public.perfis (id),
  reservado_ate           timestamptz,
  criado_em               timestamptz not null default now(),
  atualizado_em           timestamptz not null default now(),
  unique (campanha_id, telefone)
);
create index leads_fila on public.leads (dono_id, status, tentativas, proxima_tentativa_em);
create index leads_campanha on public.leads (campanha_id, status);
create trigger leads_atualizado before update on public.leads
  for each row execute function privado.tocar_atualizado_em();

-- ---------------------------------------------------------------------
-- Chamadas (tentativas) com tabulação
-- ---------------------------------------------------------------------
create table public.chamadas (
  id              uuid primary key default gen_random_uuid(),
  call_ref        text not null unique check (call_ref ~ '^[A-Za-z0-9_-]{1,60}$'),  -- metadata.callRef
  api4com_id      text unique,                                                       -- id do POST /calls e do webhook
  lead_id         uuid not null references public.leads (id) on delete cascade,
  usuario_id      uuid not null references public.perfis (id),
  campanha_id     uuid not null references public.campanhas (id),
  modo            public.modo_discagem not null,
  turno           public.turno,
  tentativa_n     smallint not null check (tentativa_n >= 1),
  ramal           text,
  bina            text,
  telefone        text not null,
  iniciada_em     timestamptz not null default now(),
  atendida_em     timestamptz,
  encerrada_em    timestamptz,
  duracao_seg     integer check (duracao_seg >= 0),
  retorno         public.retorno_pabx,
  hangup_cause    text,
  caixa_postal    boolean not null default false,
  custo           numeric(10,4) not null default 0,
  gravacao_url    text,
  popup_aberto_em timestamptz,
  tabulacao       public.tabulacao,
  tabulado_por    text check (tabulado_por in ('sdr', 'sistema')),
  observacao      text check (length(observacao) <= 2000),
  agendado_para   timestamptz,
  tabulado_em     timestamptz,
  check (encerrada_em is null or encerrada_em >= iniciada_em),
  check (tabulado_em is null or tabulacao is not null)
);
create index chamadas_usuario_dia on public.chamadas (usuario_id, iniciada_em);
create index chamadas_lead on public.chamadas (lead_id, iniciada_em);
create index chamadas_campanha_dia on public.chamadas (campanha_id, iniciada_em);

-- Esteira: eventos do lead que não são ligação (as ligações vêm de chamadas).
create table public.eventos_lead (
  id         bigint generated always as identity primary key,
  lead_id    uuid not null references public.leads (id) on delete cascade,
  usuario_id uuid references public.perfis (id),
  tipo       text not null check (tipo in ('importado', 'trava', 'destrava', 'transbordo', 'devolvido', 'status', 'nota', 'agendamento')),
  descricao  text not null,
  dados      jsonb,
  criado_em  timestamptz not null default now()
);
create index eventos_lead_lead on public.eventos_lead (lead_id, criado_em);

-- ---------------------------------------------------------------------
-- Sessão única, heartbeat, pausas e estado ao vivo
-- ---------------------------------------------------------------------
create table public.sessoes (
  id               uuid primary key default gen_random_uuid(),
  usuario_id       uuid not null references public.perfis (id) on delete cascade,
  aba              text,
  user_agent       text,
  iniciada_em      timestamptz not null default now(),
  ultimo_heartbeat timestamptz not null default now(),
  encerrada_em     timestamptz,
  motivo_fim       text check (motivo_fim in ('logout', 'nova_sessao', 'aba_fechada', 'sem_heartbeat', 'admin'))
);
-- Sessão única: no máximo uma sessão aberta por usuário.
create unique index sessoes_uma_aberta on public.sessoes (usuario_id) where encerrada_em is null;

create table public.pausas (
  id         uuid primary key default gen_random_uuid(),
  usuario_id uuid not null references public.perfis (id) on delete cascade,
  sessao_id  uuid references public.sessoes (id) on delete set null,
  motivo     text not null references public.motivos_pausa (codigo),
  automatica boolean not null default false,
  inicio     timestamptz not null default now(),
  fim        timestamptz,
  check (fim is null or fim >= inicio)
);
create unique index pausas_uma_aberta on public.pausas (usuario_id) where fim is null;
create index pausas_usuario_dia on public.pausas (usuario_id, inicio);

create table public.operador_estado (
  usuario_id   uuid primary key references public.perfis (id) on delete cascade,
  estado       public.estado_operador not null default 'offline',
  modo         public.modo_discagem not null default 'preditiva',
  sessao_id    uuid references public.sessoes (id) on delete set null,
  chamada_id   uuid references public.chamadas (id) on delete set null,
  motivo_pausa text references public.motivos_pausa (codigo),
  desde        timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Transbordo (fila de mensagens) e fechamentos
-- ---------------------------------------------------------------------
create table public.transbordo (
  id               uuid primary key default gen_random_uuid(),
  lead_id          uuid not null references public.leads (id) on delete cascade,
  campanha_id      uuid not null references public.campanhas (id),
  dono_id          uuid not null references public.perfis (id),
  motivo           text not null check (motivo in ('custo', 'caixa_postal', 'teto_tentativas', 'recomendacao', 'manual')),
  detalhe          text,
  custo_no_momento numeric(12,4) not null default 0,
  tentativas       smallint not null default 0,
  mensagem         text not null default '',
  status           public.status_transbordo not null default 'pendente',
  criado_em        timestamptz not null default now(),
  tratado_em       timestamptz,
  tratado_por      uuid references public.perfis (id)
);
create unique index transbordo_um_pendente on public.transbordo (lead_id) where status = 'pendente';
create index transbordo_dono on public.transbordo (dono_id, status);

create table public.fechamentos (
  id          uuid primary key default gen_random_uuid(),
  dia         date not null,
  usuario_id  uuid references public.perfis (id),  -- null = consolidado
  metricas    jsonb not null,
  fechado_por uuid not null references public.perfis (id),
  fechado_em  timestamptz not null default now(),
  unique nulls not distinct (dia, usuario_id)
);

-- ---------------------------------------------------------------------
-- Interno (backend)
-- ---------------------------------------------------------------------
create table privado.webhook_eventos (
  id            bigint generated always as identity primary key,
  recebido_em   timestamptz not null default now(),
  usuario_id    uuid references public.perfis (id) on delete set null,
  api4com_id    text not null,
  tipo          text not null check (tipo in ('channel-answer', 'channel-hangup')),
  payload       jsonb not null,
  processado_em timestamptz,
  erro          text,
  unique (api4com_id, tipo)  -- o mesmo aviso pode chegar mais de uma vez
);

create table privado.limites_api (
  usuario_id uuid not null,
  rota       text not null,
  janela     timestamptz not null,
  contagem   integer not null default 0,
  primary key (usuario_id, rota, janela)
);

-- =====================================================================
-- Funções de domínio
-- =====================================================================

-- Turno de um instante (horário de Brasília).
create or replace function privado.turno_de(p_momento timestamptz)
returns public.turno
language sql
stable
set search_path = ''
as $$
  select t.turno
    from public.turnos_horario t
   where (p_momento at time zone 'America/Sao_Paulo')::time >= t.inicio
     and (p_momento at time zone 'America/Sao_Paulo')::time <  t.fim
   order by t.inicio
   limit 1;
$$;

-- Rate limit do backend (janela fixa de 1 minuto, como a Api4Com).
-- Devolve 0 se liberou ou os segundos que faltam para a janela reabrir.
create or replace function privado.consumir_limite(p_usuario uuid, p_rota text, p_limite integer)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_janela   timestamptz := date_trunc('minute', now());
  v_contagem integer;
begin
  insert into privado.limites_api as l (usuario_id, rota, janela, contagem)
  values (p_usuario, p_rota, v_janela, 1)
  on conflict (usuario_id, rota, janela) do update set contagem = l.contagem + 1
  returning contagem into v_contagem;

  if v_contagem > p_limite then
    return greatest(1, ceil(extract(epoch from (v_janela + interval '1 minute' - now())))::integer);
  end if;
  return 0;
end
$$;

-- Sessão única: abre uma sessão nova e encerra a anterior (a outra aba é avisada pelo Realtime).
create or replace function public.iniciar_sessao(p_aba text, p_user_agent text default null)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_agora timestamptz := now();
  v_id    uuid;
begin
  if not privado.usuario_ativo() then
    raise exception 'acesso negado' using errcode = '42501';
  end if;

  update public.pausas   set fim = v_agora where usuario_id = v_uid and fim is null;
  update public.sessoes  set encerrada_em = v_agora, motivo_fim = 'nova_sessao'
   where usuario_id = v_uid and encerrada_em is null;

  insert into public.sessoes (usuario_id, aba, user_agent, iniciada_em, ultimo_heartbeat)
  values (v_uid, left(p_aba, 64), left(p_user_agent, 300), v_agora, v_agora)
  returning id into v_id;

  -- Todo login começa pausado até o SDR dar Play.
  insert into public.pausas (usuario_id, sessao_id, motivo, automatica, inicio)
  values (v_uid, v_id, 'aguardando_play', true, v_agora);

  insert into public.operador_estado (usuario_id, estado, modo, sessao_id, chamada_id, motivo_pausa, desde)
  values (v_uid, 'pausado', 'preditiva', v_id, null, 'aguardando_play', v_agora)
  on conflict (usuario_id) do update
    set estado = excluded.estado, modo = excluded.modo, sessao_id = excluded.sessao_id,
        chamada_id = null, motivo_pausa = excluded.motivo_pausa, desde = excluded.desde;

  return v_id;
end
$$;

-- Heartbeat: {"ativa": true} ou {"ativa": false, "motivo": ...} se a sessão já foi
-- encerrada (outra aba, admin, falta de sinal) ou se o acesso foi bloqueado.
create or replace function public.heartbeat(p_sessao uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ok     boolean;
  v_motivo text;
begin
  if not privado.usuario_ativo() then
    return jsonb_build_object('ativa', false, 'motivo', 'inativo');
  end if;
  -- Quem está online fecha as sessões que pararam de dar sinal (vale mesmo sem pg_cron).
  perform privado.fechar_sessoes_sem_heartbeat();
  update public.sessoes set ultimo_heartbeat = now()
   where id = p_sessao and usuario_id = (select auth.uid()) and encerrada_em is null
  returning true into v_ok;
  if v_ok then
    return jsonb_build_object('ativa', true);
  end if;
  select motivo_fim into v_motivo from public.sessoes where id = p_sessao and usuario_id = (select auth.uid());
  return jsonb_build_object('ativa', false, 'motivo', coalesce(v_motivo, 'encerrada'));
end
$$;

-- Encerra a sessão: a própria (logout, aba fechada) ou, se admin, a de outra pessoa (motivo 'admin').
create or replace function public.encerrar_sessao(p_sessao uuid, p_motivo text default 'logout')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_agora timestamptz := now();
  v_dono  uuid;
begin
  if p_motivo not in ('logout', 'aba_fechada', 'admin') then
    raise exception 'motivo inválido' using errcode = '22023';
  end if;

  select usuario_id into v_dono from public.sessoes where id = p_sessao and encerrada_em is null;
  if v_dono is null then
    return;
  end if;
  if v_dono <> v_uid then
    if not privado.eh_admin() then
      raise exception 'só o administrador encerra a sessão de outra pessoa' using errcode = '42501';
    end if;
    p_motivo := 'admin';
  elsif p_motivo = 'admin' then
    p_motivo := 'logout';
  end if;

  update public.sessoes set encerrada_em = v_agora, motivo_fim = p_motivo
   where id = p_sessao and encerrada_em is null;
  update public.pausas set fim = v_agora where usuario_id = v_dono and fim is null;
  update public.operador_estado set estado = 'offline', chamada_id = null, motivo_pausa = null, desde = v_agora
   where usuario_id = v_dono;
end
$$;

-- Pausa (manual ou automática). Motivos de sistema só com p_automatica = true.
create or replace function public.pausar(p_motivo text, p_automatica boolean default false)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_agora  timestamptz := now();
  v_sessao uuid;
  v_motivo public.motivos_pausa;
  v_id     uuid;
begin
  if not privado.usuario_ativo() then
    raise exception 'acesso negado' using errcode = '42501';
  end if;

  select * into v_motivo from public.motivos_pausa where codigo = p_motivo and ativo;
  if v_motivo.codigo is null or (v_motivo.sistema and not p_automatica) then
    raise exception 'motivo de pausa inválido' using errcode = '22023';
  end if;

  select id into v_sessao from public.sessoes where usuario_id = v_uid and encerrada_em is null;
  if v_sessao is null then
    raise exception 'sem sessão aberta' using errcode = 'P0002';
  end if;

  update public.pausas set fim = v_agora where usuario_id = v_uid and fim is null;
  insert into public.pausas (usuario_id, sessao_id, motivo, automatica, inicio)
  values (v_uid, v_sessao, p_motivo, p_automatica, v_agora)
  returning id into v_id;

  update public.operador_estado set estado = 'pausado', chamada_id = null, motivo_pausa = p_motivo, desde = v_agora
   where usuario_id = v_uid;
  return v_id;
end
$$;

-- Play: fecha a pausa aberta e deixa o operador disponível.
create or replace function public.retomar(p_modo public.modo_discagem default 'preditiva')
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_agora timestamptz := now();
begin
  if not privado.usuario_ativo() then
    raise exception 'acesso negado' using errcode = '42501';
  end if;
  if not exists (select 1 from public.sessoes where usuario_id = v_uid and encerrada_em is null) then
    raise exception 'sem sessão aberta' using errcode = 'P0002';
  end if;

  update public.pausas set fim = v_agora where usuario_id = v_uid and fim is null;
  update public.operador_estado set estado = 'disponivel', modo = p_modo, motivo_pausa = null, desde = v_agora
   where usuario_id = v_uid;
end
$$;

-- Preferência do próprio usuário: webphone embutido ou extensão Api4Com.
create or replace function public.definir_modo_webphone(p_modo public.modo_webphone)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.perfis set modo_webphone = p_modo
   where id = (select auth.uid()) and status = 'ativo';
$$;

-- Trava "Não ligar" (pedido do cliente) no lead do próprio SDR (ou de qualquer lead, se admin).
create or replace function public.alternar_trava(p_lead uuid, p_trava text, p_ligada boolean)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_travas text[];
begin
  if p_trava not in ('nao_ligar', 'nao_perturbe') then
    raise exception 'trava inválida' using errcode = '22023';
  end if;

  update public.leads l
     set travas = case
                    when p_ligada then array(select distinct unnest(l.travas || p_trava))
                    else array_remove(l.travas, p_trava)
                  end
   where l.id = p_lead
     and privado.usuario_ativo()
     and (l.dono_id = v_uid or privado.eh_admin())
  returning l.travas into v_travas;

  if v_travas is null then
    raise exception 'lead não encontrado' using errcode = 'P0002';
  end if;

  insert into public.eventos_lead (lead_id, usuario_id, tipo, descricao)
  values (p_lead, v_uid, case when p_ligada then 'trava' else 'destrava' end,
          case when p_ligada then 'Trava adicionada: ' else 'Trava removida: ' end || p_trava);
  return v_travas;
end
$$;

-- Transbordo: marcar a mensagem como enviada ou devolver o lead para a discagem.
create or replace function public.tratar_transbordo(p_id uuid, p_acao text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_item public.transbordo;
begin
  if p_acao not in ('enviado', 'devolvido') then
    raise exception 'ação inválida' using errcode = '22023';
  end if;

  update public.transbordo t
     set status = p_acao::public.status_transbordo, tratado_em = now(), tratado_por = v_uid
   where t.id = p_id and t.status = 'pendente'
     and privado.usuario_ativo()
     and (t.dono_id = v_uid or privado.eh_admin())
  returning * into v_item;

  if v_item.id is null then
    raise exception 'item não encontrado' using errcode = 'P0002';
  end if;

  if p_acao = 'devolvido' then
    update public.leads
       set status = 'em_tentativa', caixas_postais_seguidas = 0, proxima_tentativa_em = now(), devolvido_em = now()
     where id = v_item.lead_id;
    insert into public.eventos_lead (lead_id, usuario_id, tipo, descricao)
    values (v_item.lead_id, v_uid, 'devolvido', 'Devolvido do transbordo para a discagem');
  end if;
end
$$;

-- Primeiro acesso: o usuário trocou a senha provisória (supabase.auth.updateUser).
create or replace function public.senha_trocada()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.perfis set deve_trocar_senha = false where id = (select auth.uid());
$$;

-- Estado ao vivo do próprio operador (disponível, em ligação...). Pausa e
-- offline só por pausar() e encerrar_sessao(); a pausa só sai por retomar().
create or replace function public.definir_estado(p_estado public.estado_operador, p_modo public.modo_discagem default null)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
begin
  if not privado.usuario_ativo() then
    raise exception 'acesso negado' using errcode = '42501';
  end if;
  if p_estado in ('offline', 'pausado') then
    raise exception 'use pausar() ou encerrar_sessao()' using errcode = '22023';
  end if;
  if not exists (select 1 from public.sessoes where usuario_id = v_uid and encerrada_em is null) then
    raise exception 'sem sessão aberta' using errcode = 'P0002';
  end if;
  update public.operador_estado
     set modo         = coalesce(p_modo, modo),
         chamada_id   = case when p_estado = 'disponivel' then null else chamada_id end,
         desde        = case when estado = p_estado then desde else now() end,
         estado       = p_estado
   where usuario_id = v_uid and estado not in ('pausado', 'offline');
end
$$;

-- Importação de base (planilha ou CRM) em lotes de até 1000 linhas. A primeira
-- chamada cria a base; as seguintes (mesmo id de base) acrescentam leads a ela.
-- Telefone repetido na campanha é ignorado e contado como duplicado.

create or replace function public.importar_base(p_base jsonb, p_leads jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid       uuid := (select auth.uid());
  v_base      public.bases;
  v_id        uuid := nullif(p_base ->> 'id', '')::uuid;
  v_dono      uuid := nullif(p_base ->> 'dono_id', '')::uuid;
  v_campanha  uuid := nullif(p_base ->> 'campanha_id', '')::uuid;
  v_total     integer := coalesce(jsonb_array_length(p_leads), 0);
  v_inseridos integer;
begin
  if not privado.usuario_ativo() then
    raise exception 'acesso negado' using errcode = '42501';
  end if;
  if v_total > 1000 then
    raise exception 'no máximo 1000 leads por lote' using errcode = '22023';
  end if;
  if v_dono is null or (v_dono <> v_uid and not privado.eh_admin()) then
    raise exception 'você só pode importar bases para você mesmo' using errcode = '42501';
  end if;
  if not exists (select 1 from public.perfis where id = v_dono and status = 'ativo') then
    raise exception 'o dono da base está inativo' using errcode = '22023';
  end if;
  if not exists (select 1 from public.campanhas where id = v_campanha and ativa) then
    raise exception 'campanha inexistente ou inativa' using errcode = '22023';
  end if;

  select * into v_base from public.bases where id = v_id for update;
  if v_base.id is null then
    insert into public.bases (id, nome, dono_id, campanha_id, origem, arquivo_nome, total_linhas, importados, rejeitados, importado_por)
    values (coalesce(v_id, gen_random_uuid()),
            left(coalesce(nullif(trim(p_base ->> 'nome'), ''), 'Base importada'), 120),
            v_dono, v_campanha,
            case when p_base ->> 'origem' = 'crm' then 'crm' else 'arquivo' end,
            left(p_base ->> 'arquivo_nome', 200),
            greatest(0, coalesce((p_base ->> 'total_linhas')::integer, 0)),
            0,
            greatest(0, coalesce((p_base ->> 'rejeitados')::integer, 0)),
            v_uid)
    returning * into v_base;
  elsif v_base.dono_id <> v_dono or v_base.campanha_id <> v_campanha or v_base.origem = 'manual'
        or (v_base.importado_por <> v_uid and not privado.eh_admin()) then
    raise exception 'esta base pertence a outra importação' using errcode = '42501';
  end if;

  with novos as (
    insert into public.leads (base_id, campanha_id, dono_id, nome, telefone, email, origem, observacao)
    select v_base.id, v_campanha, v_dono,
           left(trim(x ->> 'nome'), 120),
           x ->> 'telefone',
           nullif(lower(trim(x ->> 'email')), ''),
           left(coalesce(nullif(trim(x ->> 'origem'), ''), 'Importação'), 120),
           nullif(left(trim(x ->> 'observacao'), 2000), '')
      from jsonb_array_elements(coalesce(p_leads, '[]'::jsonb)) x
    on conflict (campanha_id, telefone) do nothing
    returning id
  ), eventos as (
    insert into public.eventos_lead (lead_id, usuario_id, tipo, descricao)
    select n.id, v_uid, 'importado', left('Importado na base ' || v_base.nome, 300) from novos n
    returning 1
  )
  select count(*) into v_inseridos from novos;

  update public.bases
     set importados = importados + v_inseridos,
         rejeitados = rejeitados + (v_total - v_inseridos)
   where id = v_base.id
  returning * into v_base;

  return jsonb_build_object('base', to_jsonb(v_base), 'importados', v_inseridos, 'duplicados', v_total - v_inseridos);
end
$$;

-- Número digitado na discagem manual que ainda não é lead: entra na base
-- "Discagem avulsa" do próprio usuário (uma por campanha).
create or replace function public.criar_lead_avulso(p_nome text, p_telefone text, p_campanha uuid)
returns public.leads
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_base public.bases;
  v_lead public.leads;
begin
  if not privado.usuario_ativo() then
    raise exception 'acesso negado' using errcode = '42501';
  end if;
  if not exists (select 1 from public.campanhas where id = p_campanha and ativa) then
    raise exception 'campanha inexistente ou inativa' using errcode = '22023';
  end if;

  select * into v_lead from public.leads where campanha_id = p_campanha and telefone = p_telefone;
  if v_lead.id is not null then
    if v_lead.dono_id = v_uid or privado.eh_admin() then
      return v_lead;
    end if;
    raise exception 'este número já é lead de outro SDR nesta campanha' using errcode = '23505';
  end if;

  insert into public.bases (nome, dono_id, campanha_id, origem, importado_por)
  values ('Discagem avulsa', v_uid, p_campanha, 'manual', v_uid)
  on conflict (dono_id, campanha_id) where origem = 'manual' do nothing;
  select * into v_base from public.bases where dono_id = v_uid and campanha_id = p_campanha and origem = 'manual';

  insert into public.leads (base_id, campanha_id, dono_id, nome, telefone, origem)
  values (v_base.id, p_campanha, v_uid, left(coalesce(nullif(trim(p_nome), ''), 'Contato avulso'), 120), p_telefone, 'Discagem manual')
  returning * into v_lead;
  update public.bases set total_linhas = total_linhas + 1, importados = importados + 1 where id = v_base.id;
  insert into public.eventos_lead (lead_id, usuario_id, tipo, descricao)
  values (v_lead.id, v_uid, 'importado', 'Criado na discagem manual (número avulso)');
  return v_lead;
end
$$;

-- "Enviar para mensagem" pelo SDR (ou admin): tira o lead da discagem.
create or replace function public.enviar_transbordo(p_lead uuid, p_detalhe text, p_mensagem text)
returns public.transbordo
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := (select auth.uid());
  v_lead public.leads;
  v_item public.transbordo;
begin
  if not privado.usuario_ativo() then
    raise exception 'acesso negado' using errcode = '42501';
  end if;
  select * into v_lead from public.leads where id = p_lead for update;
  if v_lead.id is null or not (v_lead.dono_id = v_uid or privado.eh_admin()) then
    raise exception 'lead não encontrado' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.transbordo where lead_id = p_lead and status = 'pendente') then
    raise exception 'o lead já está na fila de mensagens' using errcode = '23505';
  end if;

  insert into public.transbordo (lead_id, campanha_id, dono_id, motivo, detalhe, custo_no_momento, tentativas, mensagem)
  values (v_lead.id, v_lead.campanha_id, v_lead.dono_id, 'manual', left(p_detalhe, 500),
          v_lead.custo_acumulado, v_lead.tentativas, left(coalesce(p_mensagem, ''), 2000))
  returning * into v_item;
  update public.leads set status = 'transbordo', proxima_tentativa_em = null where id = v_lead.id;
  insert into public.eventos_lead (lead_id, usuario_id, tipo, descricao)
  values (v_lead.id, v_uid, 'transbordo', left('Enviado para mensagem: ' || coalesce(nullif(p_detalhe, ''), 'pelo SDR'), 300));
  return v_item;
end
$$;

-- Fechamento do dia (fotografia por SDR ou consolidada): só admin.
create or replace function public.salvar_fechamento(p_dia date, p_usuario uuid, p_metricas jsonb)
returns public.fechamentos
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_f public.fechamentos;
begin
  if not privado.eh_admin() then
    raise exception 'só o administrador fecha o dia' using errcode = '42501';
  end if;
  insert into public.fechamentos (dia, usuario_id, metricas, fechado_por, fechado_em)
  values (p_dia, p_usuario, coalesce(p_metricas, '{}'::jsonb), (select auth.uid()), now())
  on conflict (dia, usuario_id) do update
    set metricas = excluded.metricas, fechado_por = excluded.fechado_por, fechado_em = excluded.fechado_em
  returning * into v_f;
  return v_f;
end
$$;

-- Motor (Marco 4): reserva o próximo lead elegível do SDR, sem disputa entre abas/servidores.
create or replace function public.reservar_proximo_lead(p_campanha uuid default null)
returns public.leads
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid        uuid := (select auth.uid());
  v_agora      timestamptz := now();
  v_turno      public.turno := privado.turno_de(now());
  v_inicio_dia timestamptz := date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo';
  v_lead       public.leads;
begin
  if not privado.usuario_ativo() then
    raise exception 'acesso negado' using errcode = '42501';
  end if;
  if v_turno is null then
    return null;  -- fora dos turnos de discagem
  end if;

  select l.* into v_lead
    from public.leads l
    join public.campanhas c   on c.id = l.campanha_id
    join public.janelas_ddd j on j.ddd = l.ddd
   where l.dono_id = v_uid
     and (p_campanha is null or l.campanha_id = p_campanha)
     and c.ativa
     and v_turno = any (c.turnos)
     and l.status in ('novo', 'em_tentativa')
     and cardinality(l.travas) = 0
     and (l.tentativas < c.max_tentativas
          or (l.devolvido_em is not null and (l.ultima_tentativa_em is null or l.ultima_tentativa_em < l.devolvido_em)))
     and (l.proxima_tentativa_em is null or l.proxima_tentativa_em <= v_agora)
     and (l.reservado_ate is null or l.reservado_ate < v_agora or l.reservado_por = v_uid)
     and j.ativo
     and ((v_agora at time zone 'UTC') + make_interval(mins => j.fuso_offset_min))::time between j.inicio and j.fim
     and (select count(*) from public.chamadas ch
           where ch.lead_id = l.id and ch.turno = v_turno and ch.iniciada_em >= v_inicio_dia) < c.max_por_turno_dia
   order by l.tentativas, l.proxima_tentativa_em nulls first, l.criado_em
   limit 1
   for update of l skip locked;

  if v_lead.id is null then
    return null;
  end if;

  update public.leads
     set reservado_por = v_uid, reservado_ate = v_agora + interval '2 minutes'
   where id = v_lead.id
  returning * into v_lead;
  return v_lead;
end
$$;

-- pg_cron (a cada minuto): encerra sessões sem heartbeat. A aba fechada ou a
-- conexão perdida viram pausa automática (fim da sessão no último sinal).
create or replace function privado.fechar_sessoes_sem_heartbeat(p_limite interval default interval '45 seconds')
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total integer;
begin
  with vencidas as (
    update public.sessoes s
       set encerrada_em = s.ultimo_heartbeat, motivo_fim = 'sem_heartbeat'
     where s.encerrada_em is null and s.ultimo_heartbeat < now() - p_limite
    returning s.usuario_id, s.ultimo_heartbeat
  ), pausas_fechadas as (
    update public.pausas p
       set fim = greatest(p.inicio, v.ultimo_heartbeat)
      from vencidas v
     where p.usuario_id = v.usuario_id and p.fim is null
    returning p.id
  ), estados as (
    update public.operador_estado o
       set estado = 'offline', chamada_id = null, motivo_pausa = null, desde = v.ultimo_heartbeat
      from vencidas v
     where o.usuario_id = v.usuario_id
    returning o.usuario_id
  )
  select count(*) into v_total from vencidas;
  return v_total;
end
$$;

-- Manutenção (pg_cron, a cada minuto): sessões sem sinal e limpeza de tabelas internas.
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
end
$$;

-- =====================================================================
-- Funções do backend (rotas /api da Vercel)
-- Só a chave secreta (papel service_role) executa: veja os grants no fim.
-- Erros de negócio voltam como {"erro": código, "status": http, "mensagem"}.
-- =====================================================================

-- Credenciais Api4Com do usuário (token cifrado pelo backend com AES-256-GCM).
create or replace function public.srv_salvar_credenciais(
  p_usuario uuid, p_token_cifrado text, p_ramal text, p_sip_dominio text,
  p_integracao_id bigint, p_api4com_nome text, p_api4com_uuid text default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_outro text;
begin
  -- O webhook é um por usuário da Api4Com: o mesmo token em dois perfis faria
  -- os avisos de um irem para o outro.
  if p_api4com_uuid is not null then
    select p.nome into v_outro
      from privado.credenciais_api4com c join public.perfis p on p.id = c.usuario_id
     where c.api4com_uuid = p_api4com_uuid and c.usuario_id <> p_usuario;
    if v_outro is not null then
      return jsonb_build_object('erro', 'duplicado', 'status', 409,
        'mensagem', format('Este token é do usuário Api4Com já vinculado a %s. Cada pessoa usa o próprio token.', v_outro));
    end if;
  end if;
  insert into privado.credenciais_api4com (usuario_id, token_cifrado, sip_dominio, sip_ramal, integracao_id, api4com_uuid, validado_em, atualizado_em)
  values (p_usuario, p_token_cifrado, p_sip_dominio, p_ramal, p_integracao_id, p_api4com_uuid, now(), now())
  on conflict (usuario_id) do update
    set token_cifrado = excluded.token_cifrado, sip_dominio = excluded.sip_dominio, sip_ramal = excluded.sip_ramal,
        integracao_id = excluded.integracao_id, api4com_uuid = excluded.api4com_uuid,
        validado_em = excluded.validado_em, atualizado_em = now();
  update public.perfis
     set token_status = 'valido', token_validado_em = now(), api4com_nome = left(p_api4com_nome, 120),
         ramal = p_ramal, webhook_ok = p_integracao_id is not null
   where id = p_usuario;
  return jsonb_build_object('ok', true);
end
$$;

-- Ramal e webhook atualizados sem trocar o token.
create or replace function public.srv_atualizar_integracao(p_usuario uuid, p_ramal text, p_sip_dominio text, p_integracao_id bigint)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update privado.credenciais_api4com
     set sip_ramal = p_ramal, sip_dominio = p_sip_dominio, integracao_id = p_integracao_id, atualizado_em = now()
   where usuario_id = p_usuario;
  update public.perfis set ramal = p_ramal, webhook_ok = p_integracao_id is not null where id = p_usuario;
end
$$;

create or replace function public.srv_credenciais(p_usuario uuid)
returns table (token_cifrado text, ramal text, sip_dominio text, integracao_id bigint, validado_em timestamptz)
language sql
stable
security definer
set search_path = ''
as $$
  select c.token_cifrado, coalesce(c.sip_ramal, p.ramal), c.sip_dominio, c.integracao_id, c.validado_em
    from privado.credenciais_api4com c
    join public.perfis p on p.id = c.usuario_id
   where c.usuario_id = p_usuario;
$$;

create or replace function public.srv_remover_credenciais(p_usuario uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from privado.credenciais_api4com where usuario_id = p_usuario;
  update public.perfis
     set token_status = 'ausente', token_validado_em = null, api4com_nome = null, webhook_ok = false
   where id = p_usuario;
end
$$;

-- A Api4Com respondeu 401: o token deixou de valer (removido, vencido ou senha trocada).
create or replace function public.srv_token_invalido(p_usuario uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update privado.credenciais_api4com set validado_em = null where usuario_id = p_usuario;
  update public.perfis set token_status = 'invalido' where id = p_usuario and token_status <> 'ausente';
end
$$;

create or replace function public.srv_token_validado(p_usuario uuid, p_api4com_nome text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update privado.credenciais_api4com set validado_em = now() where usuario_id = p_usuario;
  update public.perfis
     set token_status = 'valido', token_validado_em = now(), api4com_nome = coalesce(left(p_api4com_nome, 120), api4com_nome)
   where id = p_usuario and exists (select 1 from privado.credenciais_api4com c where c.usuario_id = p_usuario);
end
$$;

create or replace function public.srv_consumir_limite(p_usuario uuid, p_rota text, p_limite integer)
returns integer
language sql
security definer
set search_path = ''
as $$
  select privado.consumir_limite(p_usuario, p_rota, p_limite);
$$;

-- Discar, parte 1 (antes do POST /calls): confere tudo numa transação, cria a
-- chamada, conta a tentativa no lead e põe o operador em "discando".
create or replace function public.srv_iniciar_chamada(
  p_usuario uuid, p_chamada uuid, p_lead uuid, p_modo public.modo_discagem, p_call_ref text, p_limite integer default 15)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_agora  timestamptz := now();
  v_perfil public.perfis;
  v_lead   public.leads;
  v_camp   public.campanhas;
  v_estado public.estado_operador;
  v_ch     public.chamadas;
  v_espera integer;
begin
  select * into v_perfil from public.perfis where id = p_usuario;
  if v_perfil.id is null or v_perfil.status <> 'ativo' then
    return jsonb_build_object('erro', 'acesso', 'status', 403, 'mensagem', 'Acesso inativo.');
  end if;
  if v_perfil.token_status <> 'valido' then
    return jsonb_build_object('erro', 'token', 'status', 401, 'mensagem', 'Sem token Api4Com válido. Cadastre o token antes de discar.');
  end if;
  if v_perfil.ramal is null then
    return jsonb_build_object('erro', 'ramal', 'status', 404, 'mensagem', 'Usuário sem ramal Api4Com. Busque o ramal de novo no cadastro.');
  end if;
  if not exists (select 1 from public.sessoes where usuario_id = p_usuario and encerrada_em is null) then
    return jsonb_build_object('erro', 'sessao', 'status', 409, 'mensagem', 'Sem sessão aberta. Entre de novo.');
  end if;
  select estado into v_estado from public.operador_estado where usuario_id = p_usuario;
  if v_estado is distinct from 'disponivel' then
    return jsonb_build_object('erro', 'estado', 'status', 409,
      'mensagem', case when v_estado = 'pausado' then 'Você está em pausa. Dê Play para ligar.' else 'O operador não está disponível para discar.' end);
  end if;
  if exists (select 1 from public.chamadas
              where usuario_id = p_usuario and encerrada_em is null and iniciada_em > v_agora - interval '3 hours') then
    return jsonb_build_object('erro', 'em_ligacao', 'status', 409, 'mensagem', 'Já existe uma ligação em andamento. Termine-a antes de discar outra.');
  end if;

  select * into v_lead from public.leads where id = p_lead for update;
  if v_lead.id is null or not (v_lead.dono_id = p_usuario or v_perfil.papel = 'admin') then
    return jsonb_build_object('erro', 'lead', 'status', 404, 'mensagem', 'Lead não encontrado.');
  end if;
  if cardinality(v_lead.travas) > 0 then
    return jsonb_build_object('erro', 'trava', 'status', 409, 'mensagem', 'Este lead tem trava de discagem (não ligar, Não Me Perturbe ou número inválido).');
  end if;
  select * into v_camp from public.campanhas where id = v_lead.campanha_id;
  if p_modo = 'preditiva' and (not v_camp.ativa or v_lead.status not in ('novo', 'em_tentativa')) then
    return jsonb_build_object('erro', 'elegivel', 'status', 409, 'mensagem', 'O lead não está mais na fila da preditiva.');
  end if;

  v_espera := privado.consumir_limite(p_usuario, 'POST /calls', p_limite);
  if v_espera > 0 then
    return jsonb_build_object('erro', 'limite', 'status', 429, 'reset_seg', v_espera,
      'mensagem', 'Limite de ligações por minuto do ramal atingido.');
  end if;

  insert into public.chamadas (id, call_ref, lead_id, usuario_id, campanha_id, modo, turno, tentativa_n,
                               ramal, bina, telefone, iniciada_em, popup_aberto_em)
  values (coalesce(p_chamada, gen_random_uuid()), p_call_ref, v_lead.id, p_usuario, v_lead.campanha_id, p_modo,
          privado.turno_de(v_agora), v_lead.tentativas + 1, v_perfil.ramal, v_perfil.bina, v_lead.telefone, v_agora,
          case when p_modo = 'manual' then v_agora end)
  returning * into v_ch;

  update public.leads
     set tentativas = tentativas + 1,
         status = case when status = 'novo' then 'em_tentativa'::public.status_lead else status end,
         ultima_tentativa_em = v_agora, reservado_por = null, reservado_ate = null
   where id = v_lead.id;

  update public.operador_estado
     set estado = 'discando', modo = p_modo, chamada_id = v_ch.id, motivo_pausa = null, desde = v_agora
   where usuario_id = p_usuario;

  return jsonb_build_object(
    'chamada', to_jsonb(v_ch),
    'lead_antes', jsonb_build_object('tentativas', v_lead.tentativas, 'status', v_lead.status,
                                     'ultima_tentativa_em', v_lead.ultima_tentativa_em));
end
$$;

-- Discar, parte 2a: a Api4Com aceitou (200 com o id da chamada).
create or replace function public.srv_chamada_iniciada(p_chamada uuid, p_api4com_id text)
returns public.chamadas
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ch public.chamadas;
begin
  update public.chamadas set api4com_id = coalesce(api4com_id, p_api4com_id)
   where id = p_chamada
  returning * into v_ch;
  return v_ch;
end
$$;

-- Discar, parte 2b: a ligação não saiu. A chamada some e a tentativa não conta
-- (exceto se o webhook já mostrou que ela aconteceu). 422 marca número inválido.
create or replace function public.srv_desfazer_chamada(p_chamada uuid, p_lead_antes jsonb, p_invalido boolean default false)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ch public.chamadas;
begin
  select * into v_ch from public.chamadas where id = p_chamada for update;
  if v_ch.id is null or v_ch.encerrada_em is not null or v_ch.atendida_em is not null then
    return;
  end if;
  delete from public.chamadas where id = p_chamada;
  update public.leads
     set tentativas = coalesce((p_lead_antes ->> 'tentativas')::smallint, greatest(0, tentativas - 1)),
         status = coalesce((p_lead_antes ->> 'status')::public.status_lead, status),
         ultima_tentativa_em = case when p_lead_antes ? 'ultima_tentativa_em'
                                    then (p_lead_antes ->> 'ultima_tentativa_em')::timestamptz
                                    else ultima_tentativa_em end
   where id = v_ch.lead_id;
  if p_invalido then
    update public.leads
       set status = 'invalido', proxima_tentativa_em = null,
           travas = array(select distinct unnest(travas || 'numero_invalido'::text))
     where id = v_ch.lead_id;
    insert into public.eventos_lead (lead_id, usuario_id, tipo, descricao)
    values (v_ch.lead_id, v_ch.usuario_id, 'status', 'A Api4Com recusou o número (422): marcado como número inválido');
  end if;
  update public.operador_estado set estado = 'disponivel', chamada_id = null, desde = now()
   where usuario_id = v_ch.usuario_id and estado = 'discando';
end
$$;

-- Webhook: registra o aviso (o mesmo aviso pode chegar duas vezes). Devolve false se
-- repetido e já processado; true se for novo ou se o processamento anterior falhou.
create or replace function public.srv_registrar_aviso(p_usuario uuid, p_api4com_id text, p_tipo text, p_payload jsonb)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_novo boolean;
begin
  insert into privado.webhook_eventos (usuario_id, api4com_id, tipo, payload)
  values (p_usuario, p_api4com_id, p_tipo, coalesce(p_payload, '{}'::jsonb))
  on conflict (api4com_id, tipo) do update
     set recebido_em = now(), payload = excluded.payload, erro = null
   where privado.webhook_eventos.erro is not null   -- a tentativa anterior falhou: processa de novo
  returning true into v_novo;
  return coalesce(v_novo, false);
end
$$;

create or replace function public.srv_aviso_processado(p_api4com_id text, p_tipo text, p_erro text default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update privado.webhook_eventos set processado_em = now(), erro = left(p_erro, 500)
   where api4com_id = p_api4com_id and tipo = p_tipo;
$$;

-- channel-answer: o destino atendeu. Abre o pop-up (preditiva) e põe "em ligação".
create or replace function public.srv_aplicar_atendimento(p_usuario uuid, p_call_ref text, p_atendida_em timestamptz)
returns public.chamadas
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ch public.chamadas;
begin
  update public.chamadas
     set atendida_em = coalesce(atendida_em, least(greatest(coalesce(p_atendida_em, now()), iniciada_em), now())),
         popup_aberto_em = coalesce(popup_aberto_em, now())
   where call_ref = p_call_ref and usuario_id = p_usuario and encerrada_em is null
  returning * into v_ch;
  if v_ch.id is not null then
    update public.operador_estado set estado = 'em_ligacao', chamada_id = v_ch.id, desde = now()
     where usuario_id = p_usuario and estado not in ('offline', 'pausado');
  end if;
  return v_ch;
end
$$;

-- channel-hangup (ou conferência pelo GET /calls): fim da chamada, com retorno e custo
-- calculados no backend pelas mesmas funções do navegador (dominio/custos.js).
-- A chamada é achada pelo callRef (metadata): o id do aviso não é o do POST /calls.
create or replace function public.srv_aplicar_fim(p_usuario uuid, p_call_ref text, p_dados jsonb)
returns public.chamadas
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ch public.chamadas;
begin
  select * into v_ch from public.chamadas where call_ref = p_call_ref and usuario_id = p_usuario for update;
  if v_ch.id is null or v_ch.encerrada_em is not null then
    return v_ch;
  end if;
  update public.chamadas
     set atendida_em  = coalesce(atendida_em, (p_dados ->> 'atendida_em')::timestamptz),
         encerrada_em = greatest(iniciada_em, coalesce((p_dados ->> 'encerrada_em')::timestamptz, now())),
         duracao_seg  = greatest(0, coalesce((p_dados ->> 'duracao_seg')::integer, 0)),
         retorno      = coalesce((p_dados ->> 'retorno')::public.retorno_pabx, 'falha'),
         hangup_cause = left(p_dados ->> 'hangup_cause', 60),
         caixa_postal = coalesce((p_dados ->> 'caixa_postal')::boolean, false),
         custo        = greatest(0, coalesce((p_dados ->> 'custo')::numeric, 0)),
         gravacao_url = coalesce(left(nullif(p_dados ->> 'gravacao_url', ''), 500), gravacao_url)
   where id = v_ch.id
  returning * into v_ch;
  if v_ch.atendida_em is not null or v_ch.modo = 'manual' then
    update public.operador_estado set estado = 'pos_atendimento', chamada_id = v_ch.id, desde = now()
     where usuario_id = p_usuario and chamada_id = v_ch.id and estado not in ('offline', 'pausado');
  end if;
  return v_ch;
end
$$;

-- Tabulação: grava a chamada, o novo estado do lead (motor), eventos e, se o
-- stop-loss disparou, o item de transbordo. Idempotente: tabular de novo devolve o atual.
create or replace function public.srv_tabular(p_usuario uuid, p_chamada uuid, p_dados jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ch   public.chamadas;
  v_lead public.leads;
  v_tr   public.transbordo;
  v_c    jsonb := coalesce(p_dados -> 'chamada', '{}'::jsonb);
  v_l    jsonb := coalesce(p_dados -> 'lead', '{}'::jsonb);
  v_t    jsonb := p_dados -> 'transbordo';
  v_ev   jsonb;
begin
  select * into v_ch from public.chamadas where id = p_chamada for update;
  if v_ch.id is null or v_ch.usuario_id <> p_usuario then
    return jsonb_build_object('erro', 'nao_encontrada', 'status', 404, 'mensagem', 'Chamada não encontrada.');
  end if;
  if v_ch.tabulado_em is not null then
    select * into v_lead from public.leads where id = v_ch.lead_id;
    return jsonb_build_object('chamada', to_jsonb(v_ch), 'lead', to_jsonb(v_lead), 'transbordo', null, 'ja_tabulada', true);
  end if;
  if v_ch.encerrada_em is null then
    return jsonb_build_object('erro', 'em_andamento', 'status', 409, 'mensagem', 'A ligação ainda não terminou.');
  end if;

  update public.chamadas
     set tabulacao     = (v_c ->> 'tabulacao')::public.tabulacao,
         observacao    = nullif(left(v_c ->> 'observacao', 2000), ''),
         agendado_para = (v_c ->> 'agendado_para')::timestamptz,
         tabulado_por  = coalesce(v_c ->> 'tabulado_por', 'sdr'),
         tabulado_em   = greatest(now(), encerrada_em),
         retorno       = coalesce((v_c ->> 'retorno')::public.retorno_pabx, retorno),
         caixa_postal  = coalesce((v_c ->> 'caixa_postal')::boolean, caixa_postal),
         custo         = coalesce((v_c ->> 'custo')::numeric, custo)
   where id = v_ch.id
  returning * into v_ch;

  update public.leads l
     set status                  = coalesce((v_l ->> 'status')::public.status_lead, l.status),
         travas                  = case when v_l ? 'travas' then array(select jsonb_array_elements_text(v_l -> 'travas')) else l.travas end,
         caixas_postais_seguidas = coalesce((v_l ->> 'caixas_postais_seguidas')::smallint, l.caixas_postais_seguidas),
         teve_contato            = coalesce((v_l ->> 'teve_contato')::boolean, l.teve_contato),
         custo_acumulado         = coalesce((v_l ->> 'custo_acumulado')::numeric, l.custo_acumulado),
         ultimo_retorno          = coalesce((v_l ->> 'ultimo_retorno')::public.retorno_pabx, l.ultimo_retorno),
         ultima_tentativa_em     = coalesce((v_l ->> 'ultima_tentativa_em')::timestamptz, l.ultima_tentativa_em),
         proxima_tentativa_em    = case when v_l ? 'proxima_tentativa_em' then (v_l ->> 'proxima_tentativa_em')::timestamptz else l.proxima_tentativa_em end,
         agendado_para           = case when v_l ? 'agendado_para' then (v_l ->> 'agendado_para')::timestamptz else l.agendado_para end
   where l.id = v_ch.lead_id
  returning * into v_lead;

  for v_ev in select * from jsonb_array_elements(coalesce(p_dados -> 'eventos', '[]'::jsonb)) loop
    insert into public.eventos_lead (lead_id, usuario_id, tipo, descricao)
    values (v_ch.lead_id,
            case when v_ev ? 'usuario_id' and v_ev -> 'usuario_id' = 'null'::jsonb then null else p_usuario end,
            v_ev ->> 'tipo', left(v_ev ->> 'descricao', 300));
  end loop;

  if v_t is not null and jsonb_typeof(v_t) = 'object'
     and not exists (select 1 from public.transbordo where lead_id = v_ch.lead_id and status = 'pendente') then
    insert into public.transbordo (lead_id, campanha_id, dono_id, motivo, detalhe, custo_no_momento, tentativas, mensagem)
    values (v_lead.id, v_lead.campanha_id, v_lead.dono_id, v_t ->> 'motivo', left(v_t ->> 'detalhe', 500),
            coalesce((v_t ->> 'custo_no_momento')::numeric, v_lead.custo_acumulado),
            coalesce((v_t ->> 'tentativas')::smallint, v_lead.tentativas),
            left(coalesce(v_t ->> 'mensagem', ''), 2000))
    returning * into v_tr;
    update public.leads set status = 'transbordo', proxima_tentativa_em = null where id = v_lead.id
    returning * into v_lead;
  end if;

  update public.operador_estado set estado = 'disponivel', chamada_id = null, desde = now()
   where usuario_id = p_usuario and estado not in ('offline', 'pausado');

  return jsonb_build_object('chamada', to_jsonb(v_ch), 'lead', to_jsonb(v_lead),
                            'transbordo', case when v_tr.id is null then null else to_jsonb(v_tr) end);
end
$$;

-- Diagnóstico da implantação (rota /api/config?diagnostico=1): só contagens e sim/não.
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

-- =====================================================================
-- Views (security_invoker: respeitam a RLS de quem consulta)
-- =====================================================================
create view public.v_esteira with (security_invoker = true) as
  select ch.lead_id,
         ch.iniciada_em        as momento,
         'ligacao'::text       as tipo,
         ch.usuario_id,
         ch.modo,
         ch.turno,
         ch.retorno,
         ch.hangup_cause,
         ch.duracao_seg,
         ch.custo,
         ch.tabulacao,
         ch.observacao,
         ch.id                 as chamada_id,
         null::text            as descricao
    from public.chamadas ch
  union all
  select e.lead_id,
         e.criado_em,
         e.tipo,
         e.usuario_id,
         null::public.modo_discagem,
         null::public.turno,
         null::public.retorno_pabx,
         null::text,
         null::integer,
         null::numeric,
         null::public.tabulacao,
         null::text,
         null::uuid,
         e.descricao
    from public.eventos_lead e;

create view public.v_metricas_dia with (security_invoker = true) as
  select (ch.iniciada_em at time zone 'America/Sao_Paulo')::date as dia,
         ch.usuario_id,
         ch.modo,
         count(*)                                                     as discagens,
         count(*) filter (where ch.atendida_em is not null)            as atendidas,
         count(*) filter (where ch.atendida_em is not null
                            and ch.tabulacao in ('conversou', 'agendou', 'descartar')) as contatos,
         count(*) filter (where ch.tabulacao = 'agendou')              as agendamentos,
         count(*) filter (where ch.retorno = 'caixa_postal')           as caixas_postais,
         coalesce(sum(ch.duracao_seg) filter (where ch.atendida_em is not null), 0) as tempo_falado_seg,
         coalesce(sum(ch.custo), 0)                                    as custo,
         avg(extract(epoch from (ch.tabulado_em - ch.popup_aberto_em)))
           filter (where ch.popup_aberto_em is not null and ch.tabulado_em is not null) as tmr_popup_seg
    from public.chamadas ch
   group by 1, 2, 3;

-- =====================================================================
-- RLS
-- =====================================================================
alter table public.lista_acesso    enable row level security;
alter table public.perfis          enable row level security;
alter table public.turnos_horario  enable row level security;
alter table public.janelas_ddd     enable row level security;
alter table public.motivos_pausa   enable row level security;
alter table public.configuracoes   enable row level security;
alter table public.campanhas       enable row level security;
alter table public.bases           enable row level security;
alter table public.leads           enable row level security;
alter table public.chamadas        enable row level security;
alter table public.eventos_lead    enable row level security;
alter table public.sessoes         enable row level security;
alter table public.pausas          enable row level security;
alter table public.operador_estado enable row level security;
alter table public.transbordo      enable row level security;
alter table public.fechamentos     enable row level security;

-- Lista de acesso: só admin.
create policy lista_acesso_admin on public.lista_acesso
  for all to authenticated using (privado.eh_admin()) with check (privado.eh_admin());

-- Perfis: cada um lê o próprio (mesmo inativo, para ver o aviso); admin lê e edita todos.
create policy perfis_ler on public.perfis
  for select to authenticated using (id = (select auth.uid()) or privado.eh_admin());
create policy perfis_admin_editar on public.perfis
  for update to authenticated using (privado.eh_admin()) with check (privado.eh_admin());

-- Referência e campanhas: qualquer ativo lê; admin escreve.
create policy turnos_ler on public.turnos_horario for select to authenticated using (privado.usuario_ativo());
create policy turnos_admin on public.turnos_horario for all to authenticated using (privado.eh_admin()) with check (privado.eh_admin());
create policy janelas_ler on public.janelas_ddd for select to authenticated using (privado.usuario_ativo());
create policy janelas_admin on public.janelas_ddd for all to authenticated using (privado.eh_admin()) with check (privado.eh_admin());
create policy motivos_ler on public.motivos_pausa for select to authenticated using (privado.usuario_ativo());
create policy motivos_admin on public.motivos_pausa for all to authenticated using (privado.eh_admin()) with check (privado.eh_admin());
create policy config_ler on public.configuracoes for select to authenticated using (privado.usuario_ativo());
create policy config_admin on public.configuracoes for all to authenticated using (privado.eh_admin()) with check (privado.eh_admin());
create policy campanhas_ler on public.campanhas for select to authenticated using (privado.usuario_ativo());
create policy campanhas_admin on public.campanhas for all to authenticated using (privado.eh_admin()) with check (privado.eh_admin());

-- Dados operacionais: SDR ativo vê o que é dele; admin vê tudo.
create policy bases_ler on public.bases for select to authenticated
  using (privado.eh_admin() or (dono_id = (select auth.uid()) and privado.usuario_ativo()));
create policy leads_ler on public.leads for select to authenticated
  using (privado.eh_admin() or (dono_id = (select auth.uid()) and privado.usuario_ativo()));
create policy chamadas_ler on public.chamadas for select to authenticated
  using (privado.eh_admin() or (usuario_id = (select auth.uid()) and privado.usuario_ativo()));
create policy eventos_ler on public.eventos_lead for select to authenticated
  using (privado.eh_admin() or (privado.usuario_ativo() and exists (
    select 1 from public.leads l where l.id = eventos_lead.lead_id and l.dono_id = (select auth.uid()))));
create policy sessoes_ler on public.sessoes for select to authenticated
  using (privado.eh_admin() or usuario_id = (select auth.uid()));
create policy pausas_ler on public.pausas for select to authenticated
  using (privado.eh_admin() or (usuario_id = (select auth.uid()) and privado.usuario_ativo()));
create policy estado_ler on public.operador_estado for select to authenticated
  using (privado.eh_admin() or (usuario_id = (select auth.uid()) and privado.usuario_ativo()));
create policy transbordo_ler on public.transbordo for select to authenticated
  using (privado.eh_admin() or (dono_id = (select auth.uid()) and privado.usuario_ativo()));
create policy fechamentos_ler on public.fechamentos for select to authenticated
  using (privado.eh_admin() or (usuario_id = (select auth.uid()) and privado.usuario_ativo()));
create policy fechamentos_admin on public.fechamentos for insert to authenticated
  with check (privado.eh_admin() and fechado_por = (select auth.uid()));

-- =====================================================================
-- Grants (anon não acessa nada; o navegador lê pela RLS e escreve por RPC;
-- as funções srv_* só rodam com a chave secreta do backend)
-- =====================================================================
revoke all on all tables    in schema public  from anon, authenticated;
revoke all on all functions in schema public  from public, anon, authenticated;
revoke all on all tables    in schema privado from public, anon, authenticated;
revoke all on all functions in schema privado from public, anon, authenticated;

grant select on public.perfis, public.turnos_horario, public.janelas_ddd, public.motivos_pausa,
                public.configuracoes, public.campanhas, public.bases, public.leads, public.chamadas,
                public.eventos_lead, public.sessoes, public.pausas, public.operador_estado,
                public.transbordo, public.fechamentos, public.v_esteira, public.v_metricas_dia
  to authenticated;
grant select, insert, update, delete on public.lista_acesso to authenticated;
grant update (nome, papel, status, ramal, bina, modo_webphone) on public.perfis to authenticated;
grant insert, update, delete on public.turnos_horario, public.janelas_ddd, public.motivos_pausa,
                                public.configuracoes, public.campanhas to authenticated;

grant execute on function privado.usuario_ativo(), privado.eh_admin() to authenticated;
grant execute on function public.iniciar_sessao(text, text), public.heartbeat(uuid),
                          public.encerrar_sessao(uuid, text), public.pausar(text, boolean),
                          public.retomar(public.modo_discagem), public.definir_modo_webphone(public.modo_webphone),
                          public.alternar_trava(uuid, text, boolean), public.tratar_transbordo(uuid, text),
                          public.reservar_proximo_lead(uuid), public.senha_trocada(),
                          public.definir_estado(public.estado_operador, public.modo_discagem),
                          public.importar_base(jsonb, jsonb), public.criar_lead_avulso(text, text, uuid),
                          public.enviar_transbordo(uuid, text, text), public.salvar_fechamento(date, uuid, jsonb)
  to authenticated;

grant usage on schema privado to service_role;
grant all on all tables in schema privado to service_role;
grant execute on all functions in schema privado to service_role;
grant execute on function public.srv_salvar_credenciais(uuid, text, text, text, bigint, text, text),
                          public.srv_atualizar_integracao(uuid, text, text, bigint),
                          public.srv_credenciais(uuid), public.srv_remover_credenciais(uuid),
                          public.srv_token_invalido(uuid), public.srv_token_validado(uuid, text),
                          public.srv_consumir_limite(uuid, text, integer),
                          public.srv_iniciar_chamada(uuid, uuid, uuid, public.modo_discagem, text, integer),
                          public.srv_chamada_iniciada(uuid, text), public.srv_desfazer_chamada(uuid, jsonb, boolean),
                          public.srv_registrar_aviso(uuid, text, text, jsonb), public.srv_aviso_processado(text, text, text),
                          public.srv_aplicar_atendimento(uuid, text, timestamptz),
                          public.srv_aplicar_fim(uuid, text, jsonb), public.srv_tabular(uuid, uuid, jsonb),
                          public.srv_diagnostico()
  to service_role;

-- O backend (chave secreta = papel service_role) lê e grava as tabelas pela API.
-- Projetos Supabase novos não dão mais essas permissões sozinhos: ficam explícitas aqui.
grant select, insert, update, delete on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;
alter default privileges for role postgres in schema public
  grant select, insert, update, delete on tables to service_role;
alter default privileges for role postgres in schema public
  grant usage, select on sequences to service_role;

-- =====================================================================
-- Realtime (as telas se atualizam sozinhas) e pg_cron (sessões sem sinal)
-- =====================================================================
do $do$
declare
  v_tabela text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime' and not puballtables) then
    foreach v_tabela in array array['chamadas', 'sessoes', 'operador_estado', 'pausas', 'leads', 'transbordo',
                                    'perfis', 'bases', 'campanhas', 'configuracoes'] loop
      if not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = v_tabela) then
        execute format('alter publication supabase_realtime add table public.%I', v_tabela);
      end if;
    end loop;
  end if;

  begin
    create extension if not exists pg_cron with schema pg_catalog;
  exception when others then
    raise notice 'pg_cron indisponível (%). Habilite em Integrations > Cron e rode de novo só o agendamento.', sqlerrm;
  end;
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('discadora-manutencao', '* * * * *', $cron$select privado.manutencao()$cron$);
  end if;
end
$do$;

-- =====================================================================
-- Dados de referência
-- =====================================================================
insert into public.turnos_horario (turno, rotulo, inicio, fim) values
  ('manha',   'Manhã',      '08:00', '12:00'),
  ('tarde',   'Tarde',      '12:00', '17:00'),
  ('fim_dia', 'Fim do dia', '17:00', '20:00');

insert into public.motivos_pausa (codigo, rotulo, sistema, limite_min, ordem) values
  ('cafe',             'Café',                false, 15,   1),
  ('banheiro',         'Banheiro',            false, 10,   2),
  ('almoco',           'Almoço',              false, 60,   3),
  ('feedback',         'Feedback / reunião',  false, 30,   4),
  ('treinamento',      'Treinamento',         false, 60,   5),
  ('problema_tecnico', 'Problema técnico',    false, null, 6),
  ('aguardando_play',  'Aguardando Play',     true,  null, 90),
  ('queda_conexao',    'Queda de conexão',    true,  null, 91),
  ('erro_telefonia',   'Erro de telefonia',   true,  null, 92);

insert into public.janelas_ddd (ddd, uf, fuso_offset_min) values
  (11,'SP',-180),(12,'SP',-180),(13,'SP',-180),(14,'SP',-180),(15,'SP',-180),(16,'SP',-180),(17,'SP',-180),(18,'SP',-180),(19,'SP',-180),
  (21,'RJ',-180),(22,'RJ',-180),(24,'RJ',-180),(27,'ES',-180),(28,'ES',-180),
  (31,'MG',-180),(32,'MG',-180),(33,'MG',-180),(34,'MG',-180),(35,'MG',-180),(37,'MG',-180),(38,'MG',-180),
  (41,'PR',-180),(42,'PR',-180),(43,'PR',-180),(44,'PR',-180),(45,'PR',-180),(46,'PR',-180),
  (47,'SC',-180),(48,'SC',-180),(49,'SC',-180),
  (51,'RS',-180),(53,'RS',-180),(54,'RS',-180),(55,'RS',-180),
  (61,'DF',-180),(62,'GO',-180),(63,'TO',-180),(64,'GO',-180),(65,'MT',-240),(66,'MT',-240),(67,'MS',-240),(68,'AC',-300),(69,'RO',-240),
  (71,'BA',-180),(73,'BA',-180),(74,'BA',-180),(75,'BA',-180),(77,'BA',-180),(79,'SE',-180),
  (81,'PE',-180),(82,'AL',-180),(83,'PB',-180),(84,'RN',-180),(85,'CE',-180),(86,'PI',-180),(87,'PE',-180),(88,'CE',-180),(89,'PI',-180),
  (91,'PA',-180),(92,'AM',-240),(93,'PA',-180),(94,'PA',-180),(95,'RR',-240),(96,'AP',-180),(97,'AM',-240),(98,'MA',-180),(99,'MA',-180);

insert into public.configuracoes (chave, valor) values
  ('custo_hora_sdr',    '20'::jsonb),
  ('bina_alerta',       '{"atencao": 0.15, "critico": 0.30, "amostra_minima": 20}'::jsonb),
  ('heartbeat',         '{"intervalo_seg": 15, "limite_seg": 45}'::jsonb),
  ('limites_api4com',   '{"post_calls": 15, "hangup": 30, "get_calls": 15}'::jsonb),
  ('janelas_ddd',       '{"inicio": "08:00", "fim": "20:00", "excecoes": {}}'::jsonb);

-- Campanha inicial (o admin ajusta script, turnos, tarifas e stop-loss na tela Campanhas).
insert into public.campanhas (nome, script, mensagem_transbordo) values
  ('Campanha padrão',
   'Oi, {primeiro_nome}! Aqui é {sdr}, do Grupo Life. Vi que você chegou até a gente por {origem}. Tem dois minutinhos?',
   'Oi, {primeiro_nome}! Tentei falar com você por telefone sobre {campanha}. Posso te explicar por aqui mesmo?');

commit;
