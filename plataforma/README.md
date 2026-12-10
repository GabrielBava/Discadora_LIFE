# Discadora Life · Preditiva & Manual (plataforma interna)

Discadora interna da equipe de SDRs: discagem **preditiva** (1:1 com zero-wait) e
**manual** pela Api4Com, com pop-up do lead, tabulação, esteira, custos, CAC,
transbordo para mensagem e painéis de gestão.

Esta pasta é independente da Discadora atual (extensão, Apps Script e site na
raiz do repositório). Nada daqui altera aquelas versões.

> **Situação: Marco 1 (MVP navegável com simulação).** Tudo roda no navegador,
> com dados de demonstração e Api4Com simulada. Não há ligação real, login real
> nem dado de cliente. O plano completo (schema, segurança, motor, métricas e
> marcos) está em [`docs/PLANO.md`](docs/PLANO.md).

## Abrir no computador

O MVP é HTML, CSS e JavaScript puros, sem build. Ele precisa ser servido por
HTTP (módulos JavaScript não abrem com dois cliques no arquivo):

```bash
cd plataforma/public
python3 -m http.server 8080
```

Depois abra <http://localhost:8080>. No `localhost` o navegador libera o
microfone para a verificação do posto.

### Usuários de demonstração

Senha de todos: `demo`. A tela de login também tem botões de acesso rápido.

| E-mail | Papel | Observação |
|---|---|---|
| `admin@life.demo` | Admin | painel, fechamento, custos, bina, cadastros |
| `ana@life.demo`, `bruno@life.demo`, `carla@life.demo`, `diego@life.demo` | SDR | cada um vê só os próprios leads |
| `elisa@life.demo` | SDR inativa | o login é recusado (teste da lista de acesso) |

Os dados (30 dias de ligações fictícias) ficam no IndexedDB do navegador e são
recriados a cada novo dia.

### Simulação

O botão **Simulação** na faixa escura do topo abre as ferramentas de teste:

- **Relógio:** velocidade 1x / 5x / 20x e "levar para o início de um turno",
  para discar fora do horário comercial.
- **Api4Com simulada:** escolher o resultado da próxima ligação (atende, caixa
  postal, ocupado, não atende, número inexistente) e forçar falhas (token 401,
  webphone 424, limite 429, sem resposta).
- **Sessão e conexão:** simular queda de conexão e parar o heartbeat.
- **Áudio:** usar o microfone real ou simular OK/falha na verificação do posto.
- **Dados:** recriar a base de demonstração.

Para testar a **sessão única**, abra outra aba e entre com o mesmo usuário: a
primeira aba é desconectada.

## O que já funciona no MVP

**SDR:** verificação do posto no login e a cada Play (token, webphone e áudio);
Play/Pausa com motivos; discagem preditiva com zero-wait depois da tabulação;
discagem manual (lead da lista ou número digitado); pop-up do lead com script
da campanha, travas, contador de tentativas e último retorno do PABX; tabulação
(Conversou, Agendou, Descartar, Não atendeu); esteira cronológica; importação de
base no padrão rígido de colunas ou leitura do CRM (Dashy, simulada); fila de
transbordo; "Meu desempenho".

**Admin:** painel com a equipe em tempo real e indicadores diário/semanal/mensal
(consolidado, por SDR e Preditiva × Manual); fechamento do dia; custo por
número, CAC e relatório "continuar ligando × migrar para mensagem"; saúde de
bina e melhores horários por DDD; leads e bases de todos; campanhas (script,
turnos, tentativas, intervalo, tarifas, stop-loss); usuários e acesso (lista de
acesso, ramal, BINA, status do token); configurações (custo/hora, alertas de
bina, janelas por DDD).

**Regras:** sessão única por usuário; heartbeat a cada 15 s com pausa
automática na queda; limites de chamadas da Api4Com por minuto; turnos, janela
por DDD, intervalo e teto de tentativas; stop-loss para o transbordo.

## Publicar na Vercel (opcional, só para demonstração)

Crie um **segundo projeto** na Vercel apontando para este repositório, com:

- **Root Directory:** `plataforma`
- **Framework Preset:** Other (sem build; o `vercel.json` desta pasta já define
  a pasta `public` e os cabeçalhos de segurança)

Ligue a **Deployment Protection** do projeto. O projeto atual (raiz, extensão
e painel) continua como está.

O `vercel.json` aplica CSP restrita (`script-src 'self'`, sem scripts de
terceiros), `X-Frame-Options: DENY`, `noindex` e libera o microfone só para o
próprio site. Nos Marcos 2 e 3, a CSP precisa incluir o endereço do Supabase
(`connect-src https://<projeto>.supabase.co wss://<projeto>.supabase.co`) e o
WebSocket SIP da Api4Com usado pelo webphone.

## Segurança

- Nenhum segredo no navegador. Os tokens da Api4Com (um por usuário) ficarão
  só no backend, cifrados; a tela de usuários do MVP nem guarda o valor
  digitado, só o status (válido, inválido, ausente).
- Não coloque dados reais de clientes no MVP: ele não tem login real.
- Detalhes em [`docs/PLANO.md`, seção 5](docs/PLANO.md#5-segurança).

## Estrutura

```
plataforma/
├── docs/PLANO.md                         plano técnico (schema, segurança, motor, métricas, marcos)
├── supabase/migrations/0001_schema.sql   schema, RLS e RPCs do Marco 2
├── vercel.json                           site estático + cabeçalhos de segurança
└── public/                               MVP navegável
    ├── index.html · css/ · fontes/ · img/
    └── js/
        ├── dominio/      regras puras (motor, custos, stop-loss, métricas…), reaproveitadas no backend
        ├── dados/        repositório de dados (hoje IndexedDB; no Marco 2, Supabase)
        ├── telefonia/    cliente das rotas /api, Api4Com simulada e limites por minuto
        ├── sessao/       login, sessão única, heartbeat e verificação do posto
        └── ui/           telas do SDR e do admin, gráficos e componentes
```

## Próximos marcos

1. ~~MVP visual com simulação~~ (este)
2. **Supabase, Auth e RLS:** aplicar a migration, login por convite, sessão
   única e heartbeat no banco, `repositorio.js` lendo do Supabase.
3. **Api4Com e Webphone:** rotas `/api` com o token de cada usuário, webhook,
   webphone embutido com a extensão como alternativa.
4. **Motor, custos e analytics no servidor:** reserva do próximo lead,
   stop-loss no webhook, fechamento automático, leitura de leads do CRM.
