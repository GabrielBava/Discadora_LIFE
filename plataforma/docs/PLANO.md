# Discadora Life · Preditiva & Manual: plano técnico

Plano curto do projeto: o que é, como as peças se encaixam, o schema do banco e a
ordem de entrega. Os Marcos 1, 2 e 3 e a integração com o Dashy estão prontos:

- o site está em `plataforma/public/` e as rotas da Vercel em `plataforma/api/`;
- com as variáveis do Supabase, a plataforma roda em modo produção;
- sem elas, abre em modo simulação.

Para colocar no ar, siga o [`IMPLANTACAO.md`](IMPLANTACAO.md).

---

## 1. Premissas

- **Uso interno.** Só entra quem estiver na lista de acesso, com perfil `ativo`. O
  cadastro público do Supabase Auth fica desligado (somente convite).
- **Api4Com, um token por usuário.** O token de cada colaborador fica **somente no
  backend**, cifrado. Ele nunca vai para o navegador, para a URL nem para logs. O
  navegador só sabe se o token está `valido`, `invalido` ou `ausente`.
- **Uma ligação por vez por usuário.** A Api4Com liga primeiro para o ramal do
  usuário e depois para o cliente, então cada SDR fala em uma linha de cada vez.
  Na prática, a "preditiva" é um **power dialer 1:1 com zero-wait**: a próxima
  ligação sai automaticamente assim que o SDR tabula a anterior. Ligar para
  vários números por SDR ao mesmo tempo (razão > 1) depende de troncos ou de um
  discador no PABX, e isso a API atual não oferece.
- **Resultado por webhook.** A Api4Com avisa `channel-answer` (o destino atendeu)
  e `channel-hangup` (a ligação terminou, com `hangupCause` e `duration`) no
  webhook de cada usuário. O backend grava o aviso, e o navegador recebe a
  mudança pelo Supabase Realtime.
- **Limites da Api4Com** (janela de 1 minuto):

  | Rota | Limite | Contado por |
  |---|---|---|
  | `POST /calls` | 15 | ramal + usuário |
  | `POST /calls/{id}/hangup` | 30 | usuário |
  | `GET /calls` | 15 | usuário |
  | demais rotas | 60 | IP |

  Ao receber 429, aguardar o tempo de `RateLimit-Reset`.

## 2. Arquitetura

```
 Navegador (SPA estática, Vercel)                Vercel Functions (/api)                   Supabase
 ┌───────────────────────────────┐               ┌──────────────────────────────┐          ┌────────────────────┐
 │ UI SDR / Admin                │   JWT do      │ telefonia: saude · discar    │ secret   │ Postgres + RLS     │
 │ discador (máquina de estados) │──────────────▶│   desligar · tabular         │────────▶ │ Auth (sem cadastro │
 │ espelho em memória + Realtime │   Supabase    │ usuarios: cadastro · token   │ key      │  aberto)           │
 │ domínio puro (custos, motor…) │◀── Realtime ──│ webhook assinado por SDR     │          │ Realtime · pg_cron │
 └──────────────┬────────────────┘               └──────────────┬───────────────┘          └────────────────────┘
                │ áudio: webphone da Discadora (SIP/WSS)        │ token do usuário (só aqui, cifrado no banco)
                ▼                                               ▼
           Api4Com (ramal)  ◀─────────────────────────  Api4Com API  ──webhook──▶ /api/webhook?u=&s=
```

- **Leituras** (leads, chamadas, métricas) vão direto ao Supabase com o JWT do
  usuário; a RLS decide o que cada um vê.
- **Escritas sensíveis** passam pelas rotas `/api`: discar, desligar, tabular,
  custo, stop-loss, cadastro de usuários e token. As rotas usam a chave secreta
  e os **mesmos módulos de domínio** do navegador (`js/dominio/*.js` não
  dependem de DOM).
- **Sessão, pausa e importação** usam funções RPC no Postgres
  (`iniciar_sessao`, `heartbeat`, `pausar`, `retomar`, `importar_base`), porque
  precisam ser atômicas e rápidas.

## 3. Estrutura de pastas

```
plataforma/
├── docs/PLANO.md · docs/IMPLANTACAO.md este plano e o passo a passo de implantação
├── supabase/migrations/0001_schema.sql schema, RLS, RPCs, Realtime, pg_cron e dados de referência
├── supabase/migrations/0002_permissoes_backend.sql permissões do backend nas tabelas (atualização)
├── supabase/migrations/0003_webphone_embutido.sql  webphone da Discadora como padrão (atualização)
├── supabase/migrations/0004_integracao_dashy.sql   Integrações → Dashy: conexão, leituras, registros, fila e agendador
├── supabase/migrations/0005_importar_leads_dashy.sql  importação dos leads lidos do Dashy para a discagem (fonte Dashy)
├── vercel.json                         site estático + rotas /api + cabeçalhos de segurança (região gru1)
├── package.json                        "type": "module", sem dependências
├── api/                                Vercel Functions (Node 22)
│   ├── config.js                       modo do site e diagnóstico
│   ├── usuarios.js                     cadastro, senha, bloqueio, token Api4Com
│   ├── telefonia.js                    saude, discar, desligar, tabular, conferir
│   ├── webhook.js                      avisos da Api4Com (URL assinada por usuário)
│   └── _lib/                           ambiente, Supabase (REST/Auth Admin), Api4Com, cifra, chamadas
└── public/                             site (SPA): produção ou simulação
    ├── index.html · css/app.css · fontes/ · img/
    └── js/
        ├── app.js                      inicialização, detecção do modo, rotas (#/…) e casca
        ├── config.js                   constantes de domínio (tabulações, retornos, DDDs…)
        ├── relogio.js                  relógio (real em produção; simulado com turno forçado)
        ├── util.js                     formatação, HTML seguro, datas
        ├── discador.js                 máquina de estados do SDR (Play → discar → pop-up → tabular)
        ├── dados/
        │   ├── repositorio.js          interface única de dados
        │   ├── local.js · semente.js   simulação: IndexedDB com "RLS" simulada e 30 dias fictícios
        │   ├── nuvem.js · formato.js   produção: cliente Supabase (chave pública) e conversão de linhas
        │   ├── espelho.js              produção: cópia em memória, Realtime e atualização a cada 15 s
        │   └── remoto.js               produção: repositório sobre o espelho, RPCs e /api
        ├── dominio/                    regras puras, reaproveitadas no backend
        │   ├── turnos.js               turnos, janelas por DDD e fuso
        │   ├── motor.js                elegibilidade, prioridade e reagendamento
        │   ├── custos.js               tarifação, CAC, ligar × mensagem
        │   ├── stoploss.js             regras de transbordo
        │   ├── importacao.js           padrão rígido de colunas e validação
        │   ├── metricas.js             dashboard, saúde de bina, DDD, fechamento
        │   └── esteira.js              linha do tempo do lead
        ├── telefonia/
        │   ├── api4com.js              mapa de hangupCause/eventos e erros da Api4Com
        │   ├── servidor.js             produção: telefonia pelas rotas /api + eventos do banco
        │   ├── simulador.js            simulação: Api4Com simulada (mesmo formato de webhook)
        │   └── limite.js               rate limit por rota (janela de 1 minuto)
        ├── sessao/
        │   ├── auth.js · auth_remota.js login e papéis (simulação · Supabase Auth)
        │   ├── sessao.js · pulso.js    sessão única, heartbeat (Web Worker) e pausa automática
        │   └── saude.js                verificação do posto: token, ramal, webhook e áudio
        ├── vendor/                     planilha.js (.xlsx/.csv) e supabase.js (supabase-js, MIT)
        └── ui/                         telas (SDR e Admin), gráficos e componentes
```

O deploy é um **segundo projeto na Vercel** com *Root Directory* = `plataforma`.
A extensão e o painel atuais (raiz do repositório) não mudam.

## 4. Schema do Supabase (resumo)

Arquivo completo: `supabase/migrations/0001_schema.sql`.

| Tabela | Para quê | Colunas principais |
|---|---|---|
| `lista_acesso` | quem pode entrar | email, papel |
| `perfis` | 1 por usuário do Auth | papel (`admin`/`sdr`), status (`ativo`/`inativo`), ramal, bina, modo_webphone, token_status |
| `privado.credenciais_api4com` | segredos (só backend) | token cifrado, senha SIP cifrada, segredo do webhook (hash) |
| `campanhas` | regras e script | script, turnos, max_tentativas, max_por_turno_dia, intervalo, tarifas, stop-loss, custo da mensagem |
| `turnos_horario` | manhã / tarde / fim do dia | início e fim |
| `janelas_ddd` | quando ligar por DDD | UF, fuso, início, fim |
| `bases` | cada importação | dono, campanha, origem (`arquivo`, `crm` ou `manual`, a base "Discagem avulsa" de cada SDR), totais |
| `leads` | quem recebe ligação | telefone E.164, status, travas, tentativas, custo acumulado, último retorno, próxima tentativa, `devolvido_em` |
| `chamadas` | cada tentativa + tabulação | modo, turno, ramal, retorno do PABX, duração, custo, pop-up aberto/tabulado em, tabulação, observação |
| `eventos_lead` | esteira (eventos que não são ligação) | tipo, descrição, autor |
| `motivos_pausa` · `pausas` | Play/Pausa | motivo, automática, início, fim |
| `sessoes` · `operador_estado` | sessão única, heartbeat, estado ao vivo | 1 sessão aberta por usuário (índice único parcial) |
| `transbordo` | fila de mensagens | motivo, detalhe (o texto da regra que disparou), custo no momento, status (`pendente`, `enviado`, `devolvido`) |
| `fechamentos` | fotografia do dia | métricas (jsonb) por usuário e consolidado |
| `configuracoes` | parâmetros gerais | custo/hora do SDR, alerta de bina… |
| `privado.webhook_eventos` | caixa de entrada do webhook | idempotência por `id + eventType` |

**RLS:** todas as tabelas de `public` têm RLS. O SDR ativo lê só o que é dele
(`dono_id` / `usuario_id`); o admin ativo lê tudo; um perfil inativo não lê
nada. O schema `privado` não é exposto pela API do Supabase e não tem grants
para `anon`/`authenticated`.

## 5. Segurança

1. **Tokens Api4Com**:
   - um por usuário, cifrados com AES-256-GCM no backend, em
     `privado.credenciais_api4com`;
   - a chave é derivada de `CHAVE_CRIPTOGRAFIA` (variável da Vercel) com
     scrypt;
   - a validação usa `GET /users/me`, e um 401 marca
     `token_status = 'invalido'`;
   - o token nunca volta ao navegador.
2. **Webphone**: o áudio sai pelo **webphone da Discadora** ("integração com
   webphone próprio" da Api4Com), com JsSIP 3.14 (MIT, em `public/js/vendor`):
   - `POST /api/telefonia {acao:'webphone'}` devolve ramal, domínio e senha SIP
     (metadados da integração `sippulse`) **só ao dono do ramal**, com
     `Cache-Control: no-store`; o navegador usa e descarta (nada em
     localStorage);
   - registro em `wss://<domínio>:6443` (CSP libera só `wss://*.api4com.com:6443`);
   - a ligação pedida por `POST /calls` chega ao ramal com
     `X-Api4comintegratedcall: true` e é atendida sozinha;
   - painel da ligação: mudo, espera (re-INVITE), transferir (REFER),
     teclado (DTMF RFC 2833, ou SIP INFO sem RTP), volume e desligar;
   - a extensão Webphone Api4Com continua como alternativa (`modo_webphone`).
3. **Webhook**:
   - uma URL por usuário, assinada:
     `/api/webhook?u={usuario}&s={HMAC-SHA256}`, com a chave também derivada
     de `CHAVE_CRIPTOGRAFIA`;
   - assinatura inválida recebe 401;
   - idempotência por `id + eventType` (`srv_registrar_aviso`);
   - telefone e gravação ficam fora dos logs.
4. **Acesso interno**:
   - o cadastro público fica desligado no Supabase;
   - o admin cria cada usuário pela rota `/api/usuarios` (Auth Admin API,
     lista de acesso, perfil ativo e senha provisória trocada no primeiro
     login);
   - bloquear = perfil inativo + ban no Auth + sessão encerrada;
   - a RLS vale em todas as tabelas;
   - a Deployment Protection da Vercel fica em *Standard*, porque o webhook
     precisa alcançar a produção.
5. **Sessão única**: índice único parcial em `sessoes` (1 aberta por usuário).
   O login novo encerra a anterior, e a aba antiga recebe o aviso pelo Realtime.
6. **Heartbeat**:
   - a cada 15 s, num Web Worker, para não atrasar em aba de fundo;
   - se a conexão cai, o navegador pausa sozinho;
   - a aba fechada encerra a sessão (`keepalive`);
   - sem sinal por 45 s, o pg_cron (ou quem estiver online) encerra a sessão e
     registra a pausa automática.
7. **CSP** restrita:
   - `script-src 'self'`;
   - conexões só com o próprio site e `*.supabase.co`;
   - `X-Frame-Options: DENY`;
   - `Permissions-Policy` liberando só o microfone para o próprio site;
   - `noindex`.

## 6. Motor de discagem (regras)

Um lead está **elegível** quando todas as condições abaixo valem:

- o status é `novo` ou `em_tentativa`, e a campanha está ativa;
- não tem trava (`nao_ligar`, `nao_perturbe`, `numero_invalido`);
- `tentativas < max_tentativas` da campanha, **ou** o lead voltou do transbordo
  (`devolvido_em`) e ainda não teve tentativa depois disso: a devolução dá uma
  tentativa extra, e o teto volta a valer depois dela;
- `proxima_tentativa_em` já passou (intervalo mínimo entre tentativas);
- o turno atual (manhã / tarde / fim do dia) está habilitado na campanha;
- o lead ainda não atingiu `max_por_turno_dia` neste turno hoje;
- a hora local do DDD está dentro da janela do DDD (considerando o fuso).

A **prioridade** vai primeiro para quem tem menos tentativas, depois para quem
está esperando há mais tempo (`proxima_tentativa_em`) e por fim para o lead
mais antigo.

A **cadência** é zero-wait: depois de tabular, a próxima discagem sai em
`pos_atendimento_seg` (padrão 0). A cota de 15 `POST /calls` por minuto é
respeitada antes de discar.

**Stop-loss**: o lead vai para a fila de **transbordo** (mensagem) quando
qualquer uma destas condições vale:

- o custo acumulado atinge o teto sem contato;
- chegou a N caixas postais seguidas;
- atingiu o teto de tentativas sem contato;
- (opcional) o custo esperado por contato na próxima tentativa supera o custo
  por resposta de uma mensagem.

**Ligar × mensagem (a base da comparação):**

- *Custo por contato na tentativa N* = custo médio da N-ésima tentativa ÷ taxa
  de contato efetivo da N-ésima tentativa (histórico da campanha, mínimo de 15
  discagens naquela tentativa; abaixo disso não há recomendação).
- *Custo por resposta de mensagem* = custo da mensagem ÷ taxa de resposta da
  mensagem (padrão: R$ 0,35 ÷ 10% = R$ 3,50).
- O **ponto de corte** é a primeira tentativa em que o custo por contato passa o
  custo por resposta. A partir dela, o relatório recomenda mensagem. As duas
  taxas são configuráveis por campanha e devem ser ajustadas com os números
  reais do WhatsApp.

A fila de transbordo é tratada pelo SDR dono do lead ou pelo admin: **Enviada**
(a mensagem saiu; o lead sai da discagem) ou **Devolver** (volta para a
discagem com uma tentativa extra).

**AMD no MVP**: o pop-up abre no `channel-answer`. Uma caixa postal
(`NUMBER_CHANGED`) é sinalizada no pop-up e já sugere "Não atendeu". O SDR
também pode marcar "É caixa postal".

**Modo manual**: o SDR escolhe o lead ou digita um número, e o pop-up abre na
hora. A ligação é registrada com `modo = 'manual'`, e todas as métricas separam
Preditiva × Manual. Um número digitado que ainda não existe vira lead da base
"Discagem avulsa" do SDR (`bases.origem = 'manual'`), para que a esteira, o
custo e as travas também valham para ele.

## 7. Métricas (definições)

| Métrica | Definição |
|---|---|
| Discagens | chamadas iniciadas |
| Atendidas | `channel-answer` recebido (humano ou caixa postal atendida) |
| Contato efetivo | atendida e tabulada como Conversou, Agendou ou Descartar |
| Taxa de contato | contatos efetivos ÷ discagens |
| Tempo falado | soma da duração das atendidas |
| TMA | tempo falado dos contatos efetivos ÷ contatos efetivos |
| TMR do pop-up | média de (tabulado em − pop-up aberto em) |
| Pós-atendimento | média de (tabulado em − fim da ligação) |
| Tempo logado / em pausa | soma das sessões / soma das pausas (inclui automáticas) |
| Conversão | agendamentos ÷ contatos efetivos (e ÷ discagens) |
| Custo | tarifa por evento + minutos tarifados (franquia 30 s, incremento 6 s) |
| CAC | (custo de telefonia + horas logadas × custo/hora do SDR) ÷ agendamentos |
| Saúde de Bina | taxa de atendimento humano do ramal no dia × taxa **esperada** para o mesmo mix, calculada nos 7 dias anteriores (ver abaixo) |
| Janelas DDD | taxa de contato por DDD × hora local |

**Saúde de Bina, em detalhe.** Uma queda brusca na taxa de atendimento de um
ramal costuma indicar que o número (BINA) foi marcado como spam. Para não
confundir isso com uma mudança de fila, a comparação é padronizada pelo mix:

1. *Dia avaliado*: hoje, ou o dia mais recente dos últimos 7 com pelo menos a
   amostra mínima (padrão: 20 discagens).
2. *Base*: as chamadas do mesmo ramal nos 7 dias anteriores ao dia avaliado,
   agrupadas por **faixa de tentativa** (1ª, 2ª, 3ª, 4ª ou mais) × **turno**.
3. *Taxa esperada*: para cada chamada do dia, a taxa de atendimento do seu
   grupo na base (grupos com menos de 10 chamadas usam a taxa geral da base);
   a média dessas taxas é o que se esperava para o dia.
4. *Variação* = (taxa do dia − taxa esperada) ÷ taxa esperada. **Atenção** a
   partir de −15%, **crítico** a partir de −30% (configuráveis). Sem amostra
   mínima no dia ou na base, o status é "amostra pequena" e não gera alerta.

Assim, um dia com muitas 4ª tentativas (que atendem menos) não dispara alerta
falso.

## 8. Marcos

| Marco | Entrega | Pronto quando |
|---|---|---|
| **1. MVP visual com simulação** (entregue) | SPA completa com dados e Api4Com simulados; papéis Admin/SDR; Play/Pausa; pop-up; tabulação; esteira; custo e CAC; transbordo; dashboard D/S/M; saúde de bina; fechamento | navegação completa sem erros; regras do motor e do stop-loss testadas |
| **2. Supabase, Auth e RLS** (entregue) | aplicar a migration; repositório remoto (Supabase) com espelho em memória e Realtime; cadastro pelo admin com senha provisória; RPCs de sessão e pausa; pg_cron do heartbeat; importação pela RPC `importar_base` | SDR só vê os próprios dados; perfil inativo é bloqueado; sessão única funcionando entre dispositivos |
| **3. Api4Com e Webphone** (entregue, com o webphone da Discadora) | rotas `/api` (saúde, discar, desligar, tabular, conferir, token, webhook, webphone); token cifrado; webhook assinado por usuário; áudio pelo webphone da Discadora (JsSIP) ou pela extensão Webphone Api4Com; Realtime do webhook | ligação real ponta a ponta; 401/424/429 tratados; nenhum segredo no navegador |
| **Integração Dashy** (entregue) | menu Integrações; conexão por usuário (e-mail e senha do Dashy, sessão cifrada); leitura do pipeline para `dashy_leads` (somente leitura, a cada 3 h); log `dashy_eventos`; fila `dashy_registros` alimentada por gatilho em toda tabulação; envio das 20h às 22h (pg_cron + pg_net → `/api/dashy`) ou forçado; relatório CSV do admin; **importar leads** do Dashy para a discagem (`importar_leads_dashy`, base de origem `crm`, marcas em `dashy_importados`); **fonte** do lead (Dashy × Bases) em Meus leads e na fila da Operação | tabulação vira atividade de ligação + próxima ação no lead do Dashy, sem duplicar; erros apontados na esteira; leads do Dashy entram na preditiva sem duplicar telefones |
| **4. Motor, custos e analytics** | `reservar_proximo_lead` no servidor; stop-loss no webhook; views de métricas; fechamento automático | números do dashboard batem com a Lista de Chamadas da Api4Com |

## 9. Rotas do backend (implementadas)

Todas ficam em `plataforma/api/`, sem dependências. As rotas `usuarios` e
`telefonia` exigem o JWT do Supabase Auth (`Authorization: Bearer`).

| Rota | Entrada | Faz |
|---|---|---|
| `GET /api/config` | nada | modo do site: `producao` (URL e chave **pública** do Supabase), `configuracao_pendente` (503) ou 404 sem backend |
| `GET /api/config?diagnostico=1` | nada | conferência da implantação: só sim/não e contagens |
| `POST /api/usuarios` `criar` · `atualizar` · `redefinir_senha` | admin | cadastro pelo Auth Admin API, edição, bloqueio/reativação (com ban) e senha provisória |
| `POST /api/usuarios` `token` · `remover_token` · `reconfigurar` | admin ou o próprio | valida o token (`GET /users/me`) ou gera um com e-mail e senha da Api4Com; busca o ramal (`GET /integrations`, gateway `sippulse`); configura o webhook (`PATCH /integrations`, gateway `discadora-preditiva`); grava cifrado |
| `POST /api/telefonia` `saude` | SDR | token, ramal e webhook (refaz o webhook se preciso) |
| `POST /api/telefonia` `discar` | `{leadId, modo}` | confere perfil, trava, elegibilidade e cota; grava a chamada; `POST /calls` com `metadata {gateway, callRef}` |
| `POST /api/telefonia` `desligar` | `{chamadaId}` | `POST /calls/{id}/hangup` (404 = já encerrada) |
| `POST /api/telefonia` `tabular` | `{chamadaId, tabulacao, observacao?, agendadoPara?}` | grava a tabulação, atualiza o lead e aplica o stop-loss |
| `POST /api/telefonia` `conferir` | SDR | fecha ligações que ficaram abertas (`GET /calls`) |
| `POST /api/webhook?u=&s=` | aviso Api4Com v1.8 | `channel-answer` e `channel-hangup`: idempotência, atendimento, fim, custo, gravação e stop-loss |
| `POST /api/dashy` `conectar` · `desconectar` | `{email, senha, reconectarSozinho}` | login no Dashy da própria pessoa (API interna do site do Dashy, Supabase Auth); guarda a sessão cifrada e, se pedido, a senha cifrada |
| `POST /api/dashy` `ler` | `{automatico?}` | lê os leads visíveis à pessoa no Dashy em partes (até ~40 s por pedido) e grava em `dashy_leads` |
| `POST /api/dashy` `enviar` · `enviar_fila` | `{registroId?}` | registra no Dashy a atividade (`lead_timeline`, kind `call`) e a próxima ação (`lead_tasks`) com id fixo (sem duplicar) |
| `POST /api/dashy` `agenda` | assinatura `X-Agenda-Dashy` | chamado pelo pg_cron a cada 3 min (07h–22h): leituras com mais de 3 h e, das 20h às 22h, a fila |

Leituras e escritas simples vão direto do navegador ao Supabase, com RLS e
RPCs: sessão, heartbeat, pausa, travas, transbordo, fechamento e importação
(`importar_base`, em lotes). O painel do Dashy, os registros e o relatório
usam as RPCs `dashy_painel` e `dashy_relatorio`. A importação dos leads lidos
do Dashy para a discagem usa `dashy_importacao_resumo` (contagens, etapas e
responsáveis) e `importar_leads_dashy` (cria a base `Dashy · campanha · data`,
de origem `crm`, pula telefones já existentes na campanha e marca cada lead em
`dashy_importados` para não importar de novo). A **fonte** do lead vem da
origem da base (`crm` = Dashy; `arquivo` = Planilha; `manual` = Avulsa). A
fila da Operação filtra a preditiva pela fonte escolhida (Bases ou Dashy),
guardada por pessoa no navegador.

## 10. Riscos e pontos a decidir

- **Razão > 1 (preditiva "de verdade")**: depende de a Api4Com/PABX oferecer
  troncos para o discador. Hoje é 1:1 com zero-wait.
- **Caixa postal atendida**: sem AMD de áudio, ela só é identificada pelo
  `hangupCause` ou pelo SDR. O MVP já deixa o botão "É caixa postal" pronto.
- **Tarifas reais**: os valores por evento, o preço por minuto e a cadência
  (30/6) precisam vir do contrato com a operadora.
- **Dashy sem API pública**: a integração usa a API interna do site do Dashy.
  Se ela mudar, a leitura e o envio param até o ajuste; os registros ficam na
  fila e o erro aparece no log e na esteira.
- **Lista Não Me Perturbe**: a importação já aceita a trava `nao_perturbe`;
  falta definir de onde virá a lista.
