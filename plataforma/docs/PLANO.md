# Discadora Life · Preditiva & Manual: plano técnico

Plano curto do projeto: o que é, como as peças se encaixam, o schema do banco e a
ordem de entrega. O MVP navegável (Marco 1) está em `plataforma/public/` e roda
inteiro no navegador, com dados e telefonia simulados.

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
 Navegador (SPA estática, Vercel)                 Vercel Functions (/api)                 Supabase
 ┌───────────────────────────────┐   JWT do      ┌───────────────────────────┐ service  ┌────────────────────┐
 │ UI SDR / Admin                │   Supabase    │ discar · desligar · tabular│ role     │ Postgres + RLS     │
 │ discador (máquina de estados) │──────────────▶│ saude · importar · token   │────────▶│ Auth (convite)     │
 │ webphone (libwebphone)        │               │ webhook Api4Com            │          │ Realtime           │
 │ domínio puro (custos, motor…) │◀── Realtime ──┤ domínio puro (mesmos .js)  │          │ pg_cron (sessões)  │
 └──────────────┬────────────────┘               └─────────────┬─────────────┘          └────────────────────┘
                │ SIP/WebRTC (ramal do próprio usuário)         │ token do usuário (só aqui)
                ▼                                               ▼
           Api4Com (ramal)  ◀───────────────────────────  Api4Com API  ──webhook──▶ /api/api4com/webhook
```

- **Leituras** (leads, chamadas, métricas) vão direto ao Supabase com o JWT do
  usuário; a RLS decide o que cada um vê.
- **Escritas sensíveis** (discar, desligar, tabular, importar, custo, stop-loss)
  passam pelas rotas `/api`, que usam a service role e os **mesmos módulos de
  domínio** do navegador (`js/dominio/*.js` não dependem de DOM).
- **Sessão e pausa** usam funções RPC no Postgres (`iniciar_sessao`, `heartbeat`,
  `pausar`, `retomar`), porque precisam ser atômicas e rápidas.

## 3. Estrutura de pastas

```
plataforma/
├── docs/PLANO.md                      este plano
├── supabase/migrations/0001_schema.sql schema, RLS, RPCs e dados de referência
├── vercel.json                         site estático + cabeçalhos de segurança
└── public/                             MVP navegável (Marco 1)
    ├── index.html · css/app.css · fontes/ · img/
    └── js/
        ├── app.js                      inicialização, rotas (#/…) e casca
        ├── config.js                   constantes de domínio (tabulações, retornos, DDDs…)
        ├── relogio.js                  relógio (real ou simulado, com turno forçado)
        ├── util.js                     formatação, HTML seguro, datas
        ├── discador.js                 máquina de estados do SDR (Play → discar → pop-up → tabular)
        ├── dados/
        │   ├── local.js                banco local (IndexedDB) com "RLS" simulada
        │   ├── repositorio.js          interface única de dados (Marco 2: Supabase)
        │   └── semente.js              30 dias de dados fictícios determinísticos
        ├── dominio/                    regras puras, reaproveitadas no backend
        │   ├── turnos.js               turnos, janelas por DDD e fuso
        │   ├── motor.js                elegibilidade, prioridade e reagendamento
        │   ├── custos.js               tarifação, CAC, ligar × mensagem
        │   ├── stoploss.js             regras de transbordo
        │   ├── importacao.js           padrão rígido de colunas e validação
        │   ├── metricas.js             dashboard, saúde de bina, DDD, fechamento
        │   └── esteira.js              linha do tempo do lead
        ├── telefonia/
        │   ├── api4com.js              mapa de hangupCause/eventos + cliente das rotas /api
        │   ├── simulador.js            Api4Com simulada (mesmo formato de webhook)
        │   └── limite.js               rate limit por rota (janela de 1 minuto)
        ├── sessao/
        │   ├── auth.js                 login e papéis (Marco 2: Supabase Auth)
        │   ├── sessao.js               sessão única, heartbeat e pausa automática
        │   └── saude.js                health check: token, webphone e áudio
        ├── vendor/planilha.js          leitura de .xlsx/.csv sem bibliotecas externas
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

1. **Tokens Api4Com**: cifrados com AES-256-GCM no backend (chave em variável
   de ambiente da Vercel), em `privado.credenciais_api4com`. A validação usa
   `GET /users/me`; um 401 marca `token_status = 'invalido'`.
2. **Ramal do webphone embutido**: a libwebphone roda no navegador e precisa de
   domínio, ramal e senha SIP. A rota `/api/webphone/credenciais` entrega esses
   dados **só ao dono do ramal**, sem cache, e o navegador os guarda apenas em
   memória. O token, que permite ligar em nome do usuário, nunca sai do backend.
3. **Webhook**: uma URL por usuário com segredo aleatório
   (`/api/api4com/webhook/{usuario}/{segredo}`). O hash do segredo fica no
   banco. O webhook responde 200 na hora e processa depois, com idempotência
   por `id + eventType`. Telefone e gravação não vão para logs.
4. **Acesso interno**: convite + lista de acesso + perfil ativo + RLS. Enquanto
   o Marco 2 não chega, publique o MVP só com a *Deployment Protection* da
   Vercel ligada e **sem dados reais**.
5. **Sessão única**: índice único parcial em `sessoes` (1 aberta por usuário).
   O login novo encerra a anterior, e a aba antiga recebe o aviso pelo Realtime.
6. **Heartbeat**: a cada 15 s. Se a conexão cai, o navegador pausa sozinho. Se
   a aba fecha ou o heartbeat para por 45 s, o pg_cron encerra a sessão e
   registra a pausa automática.
7. **CSP** restrita (`script-src 'self'`), `X-Frame-Options: DENY`,
   `Permissions-Policy` liberando só o microfone para o próprio site,
   `noindex`.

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
| **2. Supabase, Auth e RLS** | aplicar a migration; `repositorio.js` com adaptador Supabase; login por convite; RPCs de sessão e pausa; pg_cron do heartbeat; importação via `/api/importar` | SDR só vê os próprios dados; perfil inativo é bloqueado; sessão única funcionando entre dispositivos |
| **3. Api4Com e Webphone** | rotas `/api` (saúde, discar, desligar, tabular, token, webhook); token cifrado; libwebphone embutida com o modo extensão como alternativa; Realtime do webhook | ligação real ponta a ponta; 401/424/429 tratados; nenhum segredo no navegador |
| **4. Motor, custos e analytics** | `reservar_proximo_lead` no servidor; stop-loss no webhook; views de métricas; fechamento automático; leitura de leads do CRM (Dashy) | números do dashboard batem com a Lista de Chamadas da Api4Com |

## 9. Rotas do backend (contratos para os Marcos 2 e 3)

| Rota | Entrada | Faz |
|---|---|---|
| `GET /api/saude` | JWT | `GET /users/me` com o token do usuário e devolve o status do token e do ramal |
| `GET /api/webphone/credenciais` | JWT (dono) | domínio, ramal e senha SIP, `no-store` |
| `POST /api/discar` | `{leadId, modo}` | confere perfil, trava, elegibilidade e cota; faz `POST /calls` com `metadata {gateway, callRef}` e grava a chamada |
| `POST /api/desligar` | `{chamadaId}` | `POST /calls/{id}/hangup` |
| `POST /api/chamadas/tabular` | `{chamadaId, tabulacao, observacao?, agendadoPara?}` | grava a tabulação, atualiza o lead e aplica o stop-loss |
| `POST /api/api4com/webhook/{usuario}/{segredo}` | aviso Api4Com | idempotência; atualiza a chamada; calcula o custo; aplica o stop-loss |
| `PUT /api/usuarios/{id}/token` | `{token}` (admin ou o próprio usuário) | valida, busca o ramal (`GET /integrations`, gateway `sippulse`), configura o webhook (`PATCH /integrations`) e grava cifrado |
| `POST /api/importar` | `{campanhaId, nome, linhas[]}` | valida com `dominio/importacao.js` e grava a base e os leads |
| `GET /api/crm/leads` | filtros | lê os leads do Dashy para importar |

## 10. Riscos e pontos a decidir

- **Razão > 1 (preditiva "de verdade")**: depende de a Api4Com/PABX oferecer
  troncos para o discador. Hoje é 1:1 com zero-wait.
- **Caixa postal atendida**: sem AMD de áudio, ela só é identificada pelo
  `hangupCause` ou pelo SDR. O MVP já deixa o botão "É caixa postal" pronto.
- **Tarifas reais**: os valores por evento, o preço por minuto e a cadência
  (30/6) precisam vir do contrato com a operadora.
- **Agendamentos**: definir se "Agendou" cria uma atividade no Dashy (como faz
  a Discadora atual).
- **Lista Não Me Perturbe**: a importação já aceita a trava `nao_perturbe`;
  falta definir de onde virá a lista.
