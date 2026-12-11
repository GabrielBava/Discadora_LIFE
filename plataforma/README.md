# Discadora Life · Preditiva & Manual (plataforma interna)

Discadora interna da equipe de SDRs: discagem **preditiva** (1:1 com zero-wait) e
**manual** pela Api4Com, com pop-up do lead, tabulação, esteira, custos, CAC,
transbordo para mensagem e painéis de gestão.

Esta pasta é independente da Discadora atual (extensão, Apps Script e site na
raiz do repositório). Nada daqui altera aquelas versões.

> **Situação: Marcos 1, 2 e 3 prontos.** Publicada na Vercel com as variáveis
> do Supabase, a plataforma roda em **modo produção**: login real (Supabase
> Auth), dados no Supabase com RLS, ligações reais pela Api4Com com o token de
> cada usuário guardado cifrado no backend. Sem essas variáveis (por exemplo,
> abrindo `public/` no computador), ela abre em **modo simulação**, com dados
> de demonstração.
>
> - **Colocar no ar (Supabase, Vercel e Api4Com):** [`docs/IMPLANTACAO.md`](docs/IMPLANTACAO.md)
> - **Plano técnico** (schema, segurança, motor, métricas e marcos): [`docs/PLANO.md`](docs/PLANO.md)

## Os dois modos

Ao abrir, o site chama `GET /api/config`:

| Resposta | Modo |
|---|---|
| 200 com `modo: producao` | **produção**: Supabase Auth, dados no Supabase, telefonia pelas rotas `/api` |
| 503 com `modo: configuracao_pendente` | tela "ainda não está pronta", com as variáveis que faltam |
| 200 com `modo: simulacao` | **demonstração**: `MODO_DEMONSTRACAO=1` na Vercel e nenhuma variável do Supabase. Mostra o visual publicado com dados fictícios |
| 404 (sem backend, como num servidor estático) | **simulação**: IndexedDB do navegador e Api4Com simulada |

## Abrir no computador (modo simulação)

O site é HTML, CSS e JavaScript puros, sem build. Ele precisa ser servido por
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

## O que já funciona

**SDR:** verificação do posto no login e a cada Play (token, webphone e áudio);
Play/Pausa com motivos; discagem preditiva com zero-wait depois da tabulação;
discagem manual (lead da lista ou número digitado); pop-up do lead com script
da campanha, travas, contador de tentativas e último retorno do PABX; tabulação
(Conversou, Agendou, Descartar, Não atendeu); esteira cronológica; importação de
base no padrão rígido de colunas ou leitura do CRM (Dashy, simulada); fila de
transbordo; "Meu desempenho". Cada lead tem uma **fonte** (Dashy, Planilha ou
Avulsa): **Meus leads** filtra por Dashy × Bases e mostra a coluna Fonte, e na
**Operação** o seletor **Fonte** escolhe de onde a preditiva tira os leads,
um a um, com as mesmas regras.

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

**Só no modo produção:**

- login pelo Supabase Auth, sem cadastro aberto;
- o admin cadastra pessoas com senha provisória, que é trocada no primeiro
  acesso. O admin também redefine senhas, bloqueia, reativa e encerra sessões;
- token Api4Com por usuário: colado ou gerado com o e-mail e a senha da
  Api4Com. O servidor testa o token, acha o ramal, configura o webhook e
  guarda tudo cifrado;
- ligações reais (`POST /calls`) pelo **webphone da Discadora**: o ramal fica
  online no navegador (SIP sobre WebSocket com a central da Api4Com), atende
  sozinho a ligação pedida pela Discadora e abre um painel ao lado do pop-up
  com mudo, espera, transferir, teclado (DTMF), volume e desligar. O
  atendimento e o fim da ligação chegam pelo webhook, com duração, gravação e
  motivo. A extensão Webphone Api4Com continua como alternativa;
- telas atualizadas pelo Realtime (pílula "Ao vivo"), com atualização a cada
  15 s quando o Realtime não está disponível;
- a aba fechada encerra a sessão;
- a importação de base aceita só o padrão rígido de colunas. A leitura do CRM
  na importação continua só na simulação;
- **Integrações → Dashy CRM** (todos os usuários): cada pessoa conecta o
  próprio Dashy com e-mail e senha. A Discadora lê o pipeline dela (somente
  leitura, a cada 3 h e no botão **Atualizar leitura**), guarda o log de
  conexões, leituras e envios e acende um sino quando a leitura passa de 6 h.
  Toda tabulação entra numa fila (*Aguardando → Importado → OK*, ou *Erro*
  com o motivo) e vira atividade de ligação + próxima ação no lead do Dashy,
  uma por vez, das 20h às 22h, ou na hora com **Forçar envio**. O admin
  extrai relatório CSV por pessoa ou equipe. O Dashy não tem API pública: a
  integração usa a API interna do site e pode precisar de ajuste se o Dashy
  mudar;
- **Importar leads** (item laranja no menu, só quando a leitura do Dashy tem
  leads novos): leva os leads lidos do Dashy para uma base de discagem (fonte
  Dashy), por campanha, responsável e etapa, sem duplicar telefones, e abre
  **Meus leads** filtrado por Dashy.

## Publicar na Vercel

Passo a passo completo em [`docs/IMPLANTACAO.md`](docs/IMPLANTACAO.md). Em
resumo: um **segundo projeto** na Vercel, apontando para este repositório, com:

- **Root Directory:** `plataforma`;
- **Framework Preset:** Other. O `vercel.json` desta pasta já define a pasta
  `public`, a região São Paulo e os cabeçalhos de segurança;
- as variáveis `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`,
  `SUPABASE_SECRET_KEY`, `CHAVE_CRIPTOGRAFIA` e `APP_URL`.

Deixe a Deployment Protection em **Standard**. A opção "All Deployments"
bloquearia o webhook da Api4Com. Quem controla o acesso é o login da própria
plataforma. O projeto atual (raiz, extensão e painel) continua como está.

O `vercel.json` aplica:

- CSP restrita (`script-src 'self'`, sem scripts de terceiros, conexões só
  com o próprio site e `*.supabase.co`);
- `X-Frame-Options: DENY` e `noindex`;
- microfone liberado só para o próprio site.

## Segurança

- **Nenhum segredo no navegador.** O token da Api4Com de cada usuário fica só
  no backend, cifrado (AES-256-GCM), no schema `privado`, que a API do
  Supabase não expõe. A chave secreta do Supabase fica só nas variáveis da
  Vercel.
- **Acesso interno.** Não há cadastro aberto: o admin cadastra cada pessoa,
  e bloquear encerra a sessão na hora. A RLS limita o SDR aos próprios dados.
- **Webhook.** Cada usuário tem uma URL própria, assinada com HMAC. Avisos sem
  assinatura válida são recusados.
- **Dashy.** A sessão do Dashy de cada pessoa (e a senha, só se ela marcar
  *Reconectar sozinho*) fica cifrada no schema `privado`. As chamadas ao
  Dashy saem só do backend; o agendador do banco chama `/api/dashy` com
  assinatura própria.
- **Simulação.** Não coloque dados reais de clientes no modo simulação: ele
  não tem login real.
- Detalhes em [`docs/PLANO.md`, seção 5](docs/PLANO.md#5-segurança).

## Estrutura

```
plataforma/
├── docs/IMPLANTACAO.md                   passo a passo: Supabase, Vercel, usuários e Api4Com
├── docs/PLANO.md                         plano técnico (schema, segurança, motor, métricas, marcos)
├── supabase/migrations/0001_schema.sql   schema, RLS, RPCs, Realtime e Cron
├── supabase/migrations/0002_permissoes_backend.sql  permissões do backend (projetos com a 0001 antiga)
├── supabase/migrations/0003_webphone_embutido.sql   webphone da Discadora como padrão
├── supabase/migrations/0004_integracao_dashy.sql    Integrações → Dashy: conexão, leituras, registros, fila e agendador
├── supabase/migrations/0005_importar_leads_dashy.sql  Importar leads do Dashy para a discagem (fonte Dashy)
├── vercel.json                           site estático + rotas /api + cabeçalhos de segurança
├── package.json                          só "type": "module" (sem dependências)
├── api/                                  rotas da Vercel (Node, sem dependências)
│   ├── config.js        modo do site e diagnóstico da implantação
│   ├── usuarios.js      cadastro, senha, bloqueio e token Api4Com (cifrado)
│   ├── telefonia.js     saúde do posto, discar, desligar, tabular e conferir
│   ├── webhook.js       avisos da Api4Com (atendeu / desligou), por usuário
│   ├── dashy.js         Dashy: conectar, ler leads, enviar a fila e o agendador
│   └── _lib/            Supabase, Api4Com, Dashy, cifra, regras das chamadas
└── public/                               site (SPA)
    ├── index.html · css/ · fontes/ · img/
    └── js/
        ├── dominio/      regras puras (motor, custos, stop-loss, métricas…), usadas também no backend
        ├── dados/        repositório: IndexedDB (simulação) ou Supabase (produção)
        ├── telefonia/    rotas /api (produção), webphone da Discadora (JsSIP), Api4Com simulada e limites
        ├── vendor/       bibliotecas de terceiros empacotadas (JsSIP, licenças em LICENCAS.md)
        ├── sessao/       login, sessão única, heartbeat e verificação do posto
        └── ui/           telas do SDR e do admin, gráficos e componentes
```

## Próximos marcos

1. ~~MVP visual com simulação~~
2. ~~Supabase, Auth e RLS~~: login real, cadastro pelo admin, sessão única e
   heartbeat no banco, Realtime.
3. ~~Api4Com~~: rotas `/api` com o token de cada usuário, webhook por usuário
   e áudio pelo **webphone da Discadora** (ramal no navegador, JsSIP), com a
   extensão Webphone Api4Com como alternativa.
4. ~~Integração Dashy~~: conexão por usuário, painel do pipeline (somente
   leitura), registros e esteira de envio das tabulações, importação dos
   leads lidos para a discagem e fonte da fila (Dashy × Bases).
5. **Motor, custos e analytics no servidor:** reserva do próximo lead e
   fechamento automático.
