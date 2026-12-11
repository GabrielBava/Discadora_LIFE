# Implantação: Supabase, Vercel e Api4Com (passo a passo)

Guia para colocar a Discadora Life · Preditiva & Manual no ar pela primeira vez
e deixá-la pronta para a equipe usar. Siga na ordem: cada etapa usa algo da
anterior.

| Etapa | Onde | Tempo |
|---|---|---|
| [1. Banco e login](#1-supabase-banco-e-login) | Supabase | 20 min |
| [2. Site e rotas /api](#2-vercel-site-e-rotas-api) | Vercel | 15 min |
| [3. Usuários](#3-primeiro-acesso-e-cadastro-dos-usuários) | na própria Discadora | 5 min por pessoa |
| [4. Token e Webphone de cada SDR](#4-api4com-token-e-webphone-de-cada-sdr) | Api4Com + Chrome | 5 min por pessoa |
| [5. Dashy CRM (Integrações)](#5-dashy-crm-integrações) | Supabase + na Discadora | 5 min + 2 min por pessoa |
| [6. Teste de ponta a ponta](#6-teste-de-ponta-a-ponta-checklist) | na Discadora | 20 min |

Se algo der errado, veja os [problemas comuns](#7-problemas-comuns).

**Tenha em mãos:**

- o e-mail da Life para criar a conta do Supabase;
- acesso à conta da Vercel que já publica o site atual;
- acesso de administrador à Api4Com, para conferir usuários e ramais;
- nos computadores dos SDRs: Chrome e headset (fone com microfone). A
  extensão Webphone Api4Com não é mais necessária: o ramal fica online dentro
  da própria Discadora.

**O que não muda:** a extensão v1.9, o Apps Script e o site atual (a raiz do
repositório na Vercel) continuam funcionando como hoje. A plataforma nova é um
**segundo projeto** na Vercel, publicado só a partir da pasta `plataforma/`.

**Nenhuma credencial vai para o código.** As chaves ficam nas variáveis de
ambiente da Vercel. O token da Api4Com de cada pessoa é cadastrado dentro da
plataforma e guardado **cifrado** no banco. Ele nunca chega ao navegador.

---

## 1. Supabase (banco e login)

### 1.1 Criar a conta e o projeto

1. Acesse <https://supabase.com> e crie a conta com o e-mail da Life. Se o site
   pedir, crie uma **organização** (ex.: `Grupo Life`).
2. Clique em **New project** e preencha:
   - **Name:** `discadora-life`
   - **Database Password:** clique em *Generate a password* e guarde num
     gerenciador de senhas. A Discadora não usa essa senha, mas ela é sua
     chave-mestra do banco.
   - **Region:** **South America (São Paulo)**. As rotas da Vercel e a
     Api4Com também ficam no Brasil.
   - **Plano:** o *Free* serve para começar. Para uso diário, prefira o
     **Pro**: tem backup diário e o projeto nunca é pausado. No Free, o
     projeto pausa depois de 7 dias sem uso.
   - Se aparecer **Security options**, mantenha o padrão: *Data API +
     Connection String* e *Use public schema for Data API*. A Discadora usa a
     Data API no schema `public`.
3. Clique em **Create new project** e espere 1 ou 2 minutos.

### 1.2 Ligar o Cron (recomendado)

O Cron encerra a cada minuto as sessões que pararam de dar sinal (aba
fechada, internet caiu). A migration já tenta ligá-lo sozinha.

- Menu **Integrations → Cron → Enable**. Se não achar, use **Database →
  Extensions**, procure `pg_cron` e ligue.

Sem o Cron a Discadora também funciona: quem está online fecha as sessões
paradas. Com ele, o painel fica certo mesmo com todo mundo offline.

### 1.3 Criar as tabelas (migration)

1. Abra o arquivo da migration no GitHub:
   <https://github.com/GabrielBava/Discadora_LIFE/blob/claude/bold-dijkstra-0jqdvn/plataforma/supabase/migrations/0001_schema.sql>
2. Clique no ícone **Copy raw file**, no topo do arquivo, à direita.
   Outra forma: abra **Raw**, depois Ctrl+A e Ctrl+C.
3. No Supabase, abra **SQL Editor → New query**, cole tudo e clique em
   **Run**.
4. Esperado: **Success. No rows returned**. Um aviso sobre `pg_cron` não é
   erro (veja o passo 1.4).

O arquivo roda inteiro numa transação: se der erro, nada fica pela metade.
Corrija e rode de novo. Rodar de novo num banco que já recebeu a migration dá
erro `already exists` e nada muda. Isso é inofensivo.

A migration cria:

- as tabelas, com RLS em todas: o SDR vê só os próprios dados e o admin vê
  tudo;
- as funções do servidor;
- o Realtime de 10 tabelas, para as telas se atualizarem sozinhas;
- a tarefa do Cron;
- os dados de referência: turnos, motivos de pausa, DDDs e a **Campanha
  padrão**;
- as permissões do backend nas tabelas.

> **Já aplicou a 0001 antes de 11/12/2026?** Rode também, nesta ordem e do
> mesmo jeito (copiar, colar e **Run**):
>
> - [`0002_permissoes_backend.sql`](https://github.com/GabrielBava/Discadora_LIFE/blob/claude/bold-dijkstra-0jqdvn/plataforma/supabase/migrations/0002_permissoes_backend.sql):
>   projetos Supabase novos não dão mais ao backend permissão automática nas
>   tabelas, e sem ela o cadastro de usuário dá "Erro inesperado no servidor";
> - [`0003_webphone_embutido.sql`](https://github.com/GabrielBava/Discadora_LIFE/blob/claude/bold-dijkstra-0jqdvn/plataforma/supabase/migrations/0003_webphone_embutido.sql):
>   passa todos para o **webphone da Discadora** (seção 4.3).
>
> As duas podem rodar mais de uma vez.

**Depois, em todos os projetos (novos ou antigos):** rode do mesmo jeito a
[`0004_integracao_dashy.sql`](https://github.com/GabrielBava/Discadora_LIFE/blob/claude/bold-dijkstra-0jqdvn/plataforma/supabase/migrations/0004_integracao_dashy.sql).
Ela cria o módulo **Integrações → Dashy** (seção 5) e pode rodar mais de uma
vez. Em seguida, rode a
[`0005_importar_leads_dashy.sql`](https://github.com/GabrielBava/Discadora_LIFE/blob/claude/bold-dijkstra-0jqdvn/plataforma/supabase/migrations/0005_importar_leads_dashy.sql).
Ela libera o botão **Importar leads** do Dashy (seção 5.5), exige a 0004 e
também pode rodar mais de uma vez.

### 1.4 Conferir

No **SQL Editor**, rode:

```sql
select public.srv_diagnostico();
```

Esperado (os números de usuários aparecem depois do passo 1.6):

```json
{"pg_cron": true, "job_manutencao": true, "realtime_tabelas": 12, "campanhas": 1,
 "permissoes_backend": true, "permissoes_navegador": true, ...}
```

Se `permissoes_backend` vier `false`, rode a `0002_permissoes_backend.sql`
(veja o aviso no passo 1.3).

Se `pg_cron` ou `job_manutencao` vier `false`, ligue o Cron (passo 1.2) e
rode só isto:

```sql
create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('discadora-manutencao', '* * * * *', $$select privado.manutencao()$$);
```

### 1.5 Fechar o cadastro público

A Discadora é **só para uso interno**: ninguém se cadastra sozinho.

1. Abra **Authentication → Sign In / Providers**.
2. Em *User Signups*, **desligue** *Allow new users to sign up* e clique em
   **Save**.
3. Deixe *Allow anonymous sign-ins* **desligado**.
4. **Não desligue** o provedor **Email**: o login é por e-mail e senha.

Com o cadastro público desligado, só o administrador cria usuários, pela tela
**Usuários & acesso** da Discadora (o backend usa a chave secreta).

### 1.6 Criar o primeiro administrador

Faça isso uma vez só. Depois, todo cadastro é feito pela Discadora.

1. No **SQL Editor**, rode o comando abaixo com o **seu** e-mail, em
   minúsculas, e o seu nome:

   ```sql
   insert into public.lista_acesso (email, nome, papel)
   values ('admin@suaempresa.com.br', 'Seu Nome', 'admin');
   ```

2. Abra **Authentication → Users → Add user → Create new user** e preencha:
   - **Email:** o mesmo e-mail do passo 1;
   - **Password:** de 8 a 72 caracteres, com letras e números;
   - marque **Auto Confirm User**;
   - clique em **Create user**.
3. Confira no **SQL Editor**:

   ```sql
   select email, nome, papel, status from public.perfis;
   ```

   Deve aparecer o seu e-mail com `papel = admin` e `status = ativo`.

Se você criou o usuário antes do passo 1, o perfil nasce como SDR inativo.
Para corrigir, rode:

```sql
update public.perfis set papel = 'admin', status = 'ativo' where email = 'admin@suaempresa.com.br';
```

**Dica:** depois, cadastre um **segundo administrador** pela Discadora. Assim a
equipe não fica sem acesso se uma pessoa estiver fora.

### 1.7 Copiar a URL e as chaves

Abra **Project Settings → API Keys**. O botão **Connect**, no topo, mostra os
mesmos dados. Copie:

| O que | Onde aparece | Vai para a variável da Vercel |
|---|---|---|
| **Project URL** (`https://xxxxxxxx.supabase.co`) | botão *Connect* ou **Project Settings → Data API** | `SUPABASE_URL` |
| **Publishable key** (`sb_publishable_...`) | **API Keys** | `SUPABASE_PUBLISHABLE_KEY` |
| **Secret key** (`sb_secret_...`) | **API Keys → Secret keys** (clique para revelar; se não houver, *New secret key* com o nome `vercel`) | `SUPABASE_SECRET_KEY` |

- O projeto mostra só as chaves antigas (*Legacy API Keys*)? Use a `anon` no
  lugar da publishable e a `service_role` no lugar da secret. As duas
  funcionam.
- A **secret key** dá acesso total ao banco. Ela vai **só** na variável da
  Vercel: nunca em arquivo, e-mail, chat ou print. Se a Discadora perceber as
  chaves trocadas, ela não abre e avisa qual variável corrigir.

### 1.8 Opcional: endereço do site

Em **Authentication → URL Configuration → Site URL**, coloque o endereço da
Vercel (passo 2.2) quando ele existir. O login não depende disso, porque a
Discadora não envia e-mails, mas deixa a configuração coerente.

---

## 2. Vercel (site e rotas /api)

### 2.1 Gerar a CHAVE_CRIPTOGRAFIA

Essa chave cifra os tokens da Api4Com e assina a URL de webhook de cada
usuário. Para gerar uma chave aleatória de 64 caracteres, rode no **SQL
Editor** do Supabase:

```sql
select replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '') as chave;
```

Se preferir o terminal, use `openssl rand -hex 32`.

Guarde a chave num gerenciador de senhas. **Não troque essa chave depois.**
Trocar invalida todos os tokens guardados e as URLs de webhook, e cada pessoa
teria de cadastrar o token de novo.

### 2.2 Criar o projeto

1. Na Vercel, clique em **Add New… → Project**.
2. Em *Import Git Repository*, escolha **GabrielBava/Discadora_LIFE**. É o
   mesmo repositório do site atual, e tudo bem: este é um segundo projeto,
   independente do primeiro.
3. Configure:
   - **Project Name:** `discadora-life-plataforma`. O endereço fica
     `https://discadora-life-plataforma.vercel.app`, ou com um sufixo se o
     nome estiver ocupado. Use o endereço que a Vercel mostrar.
   - **Framework Preset:** **Other**.
   - **Root Directory:** clique em **Edit**, escolha **`plataforma`** e depois
     **Continue**. Este é o passo mais importante: sem ele, a Vercel publica o
     site antigo.
   - **Build and Output Settings:** não mexa. O `plataforma/vercel.json` já
     define tudo: sem build, pasta `public`, cabeçalhos de segurança e região
     São Paulo (`gru1`).
4. Abra **Environment Variables** e cadastre as variáveis do passo 2.3.
5. Clique em **Deploy** e espere cerca de 1 minuto.

### 2.3 Variáveis de ambiente

Os nomes são exatos, em maiúsculas. Ao cadastrar, marque **Production** e
**Preview**. Nas duas chaves secretas, ligue a opção **Sensitive**.

| Nome | Valor | De onde vem |
|---|---|---|
| `SUPABASE_URL` | `https://xxxxxxxx.supabase.co` (sem barra no final) | passo 1.7 |
| `SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_...` | passo 1.7 |
| `SUPABASE_SECRET_KEY` | `sb_secret_...` (**Sensitive**) | passo 1.7 |
| `CHAVE_CRIPTOGRAFIA` | os 64 caracteres (**Sensitive**) | passo 2.1 |
| `APP_URL` | `https://discadora-life-plataforma.vercel.app` (sem barra no final) | endereço de produção, passo 2.2 |

- `APP_URL` é o endereço que a Api4Com usa para avisar a Discadora (webhook).
  Sem ela, a Discadora usa o endereço de produção que a Vercel informa. Se não
  souber o endereço antes do primeiro deploy, cadastre depois e faça o
  Redeploy.
- Não crie `API4COM_URL`: o padrão (`https://api.api4com.com/api/v1`) já está
  certo.
- **Quer ver o visual antes de ligar o banco?** Crie `MODO_DEMONSTRACAO` com o
  valor `1` e não cadastre as três variáveis do Supabase. O site abre em
  **modo demonstração**: todas as telas, com dados fictícios no navegador, a
  faixa "Simulação" no topo e os usuários de teste (senha `demo`). Não há
  login real, ligação real nem dado salvo no servidor. Quando as variáveis do
  Supabase entrarem e você fizer o Redeploy, o site passa sozinho para a
  produção. Depois disso, apague `MODO_DEMONSTRACAO`: ela é ignorada com o
  Supabase configurado, mas fica mais claro.
- **Mudou uma variável? Faça o Redeploy:** abra **Deployments**, clique no ⋯ do
  deploy mais recente e escolha **Redeploy**. As variáveis só valem para
  deploys novos.

### 2.4 Branch de produção

O repositório tem uma branch só (`claude/bold-dijkstra-0jqdvn`), e ela é a
padrão. Por isso a Vercel já a usa como **produção**. Para conferir, abra
**Settings → Environments → Production → Branch Tracking**. Em contas mais
antigas, o caminho é **Settings → Git → Production Branch**.

Cada push nessa branch atualiza os dois projetos, cada um com a própria pasta.
O site antigo continua igual porque a pasta dele não muda.

### 2.5 Deployment Protection

Abra **Settings → Deployment Protection → Vercel Authentication** e deixe em
**Standard Protection** (o padrão). Essa opção protege só os endereços de
preview.

**Não use "All Deployments".** Ela exigiria login da Vercel de todo mundo e
**bloquearia os avisos da Api4Com** (webhook). O controle de acesso é o login
da própria Discadora: só entra quem o admin cadastrou e está ativo.

### 2.6 Conferir o diagnóstico

Abra no navegador `https://SEU-ENDERECO.vercel.app/api/config?diagnostico=1`.
Essa página mostra só sim/não e contagens, nada secreto. O esperado:

```json
{
  "pronto": true,
  "pendencias": [],
  "fuso_servidor": "America/Sao_Paulo",
  "webhook": "https://SEU-ENDERECO.vercel.app/api/webhook",
  "supabase": {
    "alcancavel": true, "chave_publica_ok": true, "chave_secreta_ok": true,
    "schema_aplicado": true, "admins_ativos": 1, "realtime_tabelas": 12,
    "pg_cron": true, "job_manutencao": true, "campanhas": 1,
    "leitura_backend_ok": true, "permissoes_backend": true,
    "permissoes_navegador": true, "problemas": [],
    "dashy": {"pg_net": true, "job_dashy": true, "agenda_pronta": true, "conexoes": 0, "fila": 0}
  }
}
```

O bloco `dashy` não impede o uso da Discadora. `agenda_pronta` fica `true`
depois da primeira conexão de alguém ao Dashy (seção 5).

| Se aparecer | Causa | O que fazer |
|---|---|---|
| itens em `pendencias` | variável faltando, trocada ou curta | corrija na Vercel e faça o Redeploy (2.3) |
| `erro_chave_publica` | publishable key errada | copie de novo (1.7) |
| `erro_chave_secreta: 401` | secret key errada ou de outro projeto | copie de novo (1.7) |
| `schema_aplicado: false` com `chave_secreta_ok: true` | a migration não foi aplicada neste projeto | passo 1.3 |
| `leitura_backend_ok: false` ou `permissoes_backend: false` | o backend está sem permissão nas tabelas | rode a `0002_permissoes_backend.sql` (aviso no passo 1.3) |
| `admins_ativos: 0` | falta o primeiro admin | passo 1.6 |
| `pg_cron: false` | Cron desligado | passo 1.4 (opcional, mas recomendado) |
| `webhook: null` | sem `APP_URL` e sem endereço de produção | cadastre `APP_URL` e faça o Redeploy |
| `dashy.aviso` | a 0004 não foi aplicada, ou faltam `pg_net`/`pg_cron` | seção 5.1 |

### 2.7 Abrir a Discadora

Abra `https://SEU-ENDERECO.vercel.app`. Deve aparecer a tela de login da
Discadora Life, **sem** a faixa "Simulação". Entre com o admin do passo 1.6.

- A faixa "Simulação" ou os botões de usuário de demonstração aparecem? A
  Vercel não está servindo as rotas `/api`: confira o **Root Directory**
  (`plataforma`).
- Aparece a tela **"A Discadora ainda não está pronta para uso"**? Ela lista
  as variáveis a corrigir.

---

## 3. Primeiro acesso e cadastro dos usuários

Tudo nesta etapa é feito **dentro da Discadora**, logado como administrador,
no menu **Usuários & acesso**.

### 3.1 Cadastrar uma pessoa

1. Clique em **Novo usuário** e preencha:
   - **Nome** e **E-mail** (o e-mail é o login);
   - **Papel:** *SDR* ou *Administrador*;
   - **BINA** (opcional): o número que aparece para o cliente, no formato
     `(11) 3333-4444`;
   - **Senha provisória:** já vem gerada. *Gerar outra* troca a senha.
2. Clique em **Cadastrar**. A tela mostra o e-mail, a senha provisória e o
   botão **Copiar**, que copia e-mail, senha e endereço do site.
3. Entregue a senha **por um canal privado** (pessoalmente ou mensagem direta),
   nunca em grupo.
4. No primeiro login, a pessoa cria a própria senha: de 8 a 72 caracteres, com
   letras e números. Até lá, a lista mostra o selo *senha provisória*.

### 3.2 O que o admin faz na lista

| Botão | Faz |
|---|---|
| **Editar** | nome, papel, BINA e ramal |
| **Token** | cadastra ou troca o token Api4Com da pessoa (etapa 4) |
| **Senha** | gera uma nova senha provisória. Use quando alguém esquecer: a Discadora não envia e-mail de recuperação |
| **Sessão** | encerra a sessão aberta da pessoa |
| **Bloquear / Reativar** | bloquear encerra a sessão na hora e impede novos logins. O histórico é mantido |

Regras de proteção:

- O admin não consegue tirar o próprio acesso de administrador.
- A Discadora não deixa a equipe ficar sem nenhum administrador ativo.

### 3.3 Campanha e base

- **Campanhas:** a *Campanha padrão* já existe. Ajuste o script, os turnos,
  as tentativas, o intervalo, as tarifas e o stop-loss.
- **Configurações:** custo por hora do SDR, alertas de bina e janelas por DDD.
- **Importar base:** baixe o **Modelo .csv** ou o **Modelo .xlsx**, preencha
  e envie. O admin escolhe para qual SDR vai a base. O SDR importa as
  próprias.

---

## 4. Api4Com (token e Webphone de cada SDR)

Cada SDR liga pela **própria** conta da Api4Com: um usuário, um token e um
ramal por pessoa.

### 4.1 O que cada SDR precisa ter na Api4Com

- um **usuário** na Api4Com com ramal (webphone) e plano para ligações de
  saída. Quem cria é o administrador da conta da Life na Api4Com;
- o **e-mail e a senha** desse usuário, ou um **token de acesso** dele.

### 4.2 Conectar a Api4Com na Discadora

Há dois caminhos:

- **pela própria pessoa (usuário de ligação):** no **primeiro acesso**, logo
  depois de criar a senha, abre sozinha a janela **Conectar minha conta da
  Api4Com**, com o passo a passo:
  1. **Conta da Api4Com:** e-mail e senha da Api4Com (o servidor gera um
     token que não expira) ou **Já tenho o token** para colar um token
     permanente;
  2. **Ramal** (opcional): a Discadora busca sozinha; o digitado (ex.: 1204)
     vale se a busca não achar;
  3. **Webphone:** o ramal fica online na própria Discadora (veja 4.3).

  Quem clicar em **Agora não** vê a janela de novo no próximo acesso, até
  conectar. Ela também abre pela *Verificação do posto*, no botão
  **Cadastrar meu token**;
- **pelo admin:** em **Usuários & acesso**, botão **Token** na linha da pessoa
  (mesma janela, sem a mensagem de boas-vindas).

As duas opções da janela:

- **E-mail e senha da Api4Com** (padrão, mais simples): o servidor entra uma
  vez na Api4Com, cria um token **sem validade** e o guarda cifrado. **A senha
  não fica guardada.**
- **Já tenho o token:** para quem já tem um token de acesso permanente da
  Api4Com daquela pessoa.

Ao salvar, o servidor:

1. testa o token na Api4Com;
2. busca o **ramal** da pessoa (se a busca não achar, fica o digitado; se a
   Api4Com mostrar outro ramal, fica o da Api4Com e a janela avisa);
3. configura o **webhook** dela na Api4Com;
4. guarda o token cifrado.

Na lista de usuários, o token aparece como **Válido**, e o ramal e o nome da
Api4Com aparecem na linha da pessoa. O webhook usa o identificador
`discadora-preditiva`, separado do `discadora-life` da extensão v1.9: os
avisos de uma não caem na outra.

### 4.3 Webphone da Discadora

O áudio das ligações sai **dentro da Discadora**, sem a extensão da Api4Com.
É a "integração com webphone próprio" da Api4Com:

1. Na *Verificação do posto* (no login e a cada Play), a Discadora busca no
   servidor os dados do ramal **da própria pessoa** e conecta o ramal na
   central de voz da Api4Com (`wss://<empresa>.api4com.com:6443`). O navegador
   pede o microfone uma vez: clique em **Permitir**. Use headset.
2. Quando a Discadora disca, a Api4Com liga primeiro para o ramal; o webphone
   **atende sozinho** e a Api4Com liga para o lead.
3. Durante a ligação, abre ao lado do pop-up do lead o **painel do webphone**:
   nome e número, tempo, volume, **Mudo**, **Espera**, **Transferir** (para
   outro ramal ou número), **Teclado** (tons DTMF, para URA) e **Desligar**.
   O botão de seta minimiza o painel numa pílula.
4. No cartão **Webphone** da tela *Operação*: o status do ramal (Online,
   Conectando, Offline, Com problema), os botões **Ficar online** /
   **Ficar offline** e o **teclado** para discar um número (lead existente ou
   número avulso).

Cuidados:

- **Recarregar a página derruba a ligação** em andamento (o ramal vive na
  aba). Use uma aba só: a Discadora já impede duas sessões.
- Não deixe a extensão da Api4Com aberta ao mesmo tempo: o ramal tocaria nos
  dois.
- A rede precisa liberar a porta **6443** (WebSocket seguro) para
  `*.api4com.com`. Se a rede da empresa bloquear, a verificação do posto
  oferece **Usar a extensão Api4Com**; quem preferir também escolhe
  **Extensão Api4Com** no cartão Webphone. Nesse modo, siga o jeito antigo:
  extensão **Webphone Api4Com** do Chrome, logada no usuário do próprio SDR,
  aberta em **uma única janela** e mostrando "Você está online".
- A senha do ramal vem do servidor só para o dono do ramal, é usada para
  conectar e não fica gravada no navegador.

Com o ramal offline, a Api4Com recusa a ligação (erro **424**). A Discadora
pausa e mostra o que fazer.

### 4.4 Limites da Api4Com

Por usuário e por minuto, a Api4Com aceita:

- 15 ligações;
- 30 desligamentos;
- 15 consultas.

A Discadora respeita esses limites e espera quando precisa. Evite usar a
extensão v1.9 e a plataforma nova **ao mesmo tempo** com o mesmo usuário
Api4Com: os limites e o ramal são os mesmos.

---

## 5. Dashy CRM (Integrações)

O menu **Integrações** aparece para todos os usuários. Por enquanto ele tem só
o **Dashy CRM**. Cada pessoa conecta o **próprio** Dashy com o e-mail e a
senha dela. A Discadora passa a:

- **ler** os leads que essa pessoa enxerga no Dashy, só para consulta (aba
  **Painel**). Nada é alterado no Dashy por essa tela;
- **registrar** no lead do Dashy cada tabulação feita na Discadora (manual ou
  preditiva), como uma atividade de **ligação** e a **próxima ação**
  (tarefa), igual à extensão v1.9.

> **Atenção:** o Dashy não tem API pública. A integração usa a mesma API
> interna que o site do Dashy usa. Se o Dashy mudar essa API, a leitura ou o
> envio podem parar. Quando isso acontece, o erro aparece no log e na aba
> **Esteira**, e nada se perde: os registros ficam na fila até voltar.

### 5.1 Preparar o banco (uma vez)

1. Rode a `0004_integracao_dashy.sql` e depois a
   `0005_importar_leads_dashy.sql` no **SQL Editor** (aviso no passo 1.3).
2. Ligue as extensões **pg_cron** e **pg_net** (**Database → Extensions**).
   A migration já tenta ligá-las sozinha. Se precisou ligar à mão, rode a
   0004 de novo.
3. Confira:

   ```sql
   select public.srv_dashy_diagnostico();
   ```

   Esperado: `"pg_net": true, "job_dashy": true`. `agenda_pronta` vira
   `true` depois da primeira conexão de alguém ao Dashy.

Não há variável nova na Vercel: o endereço e a chave pública do Dashy são
descobertos sozinhos no site do Dashy. Só se essa descoberta falhar, cadastre
na Vercel `DASHY_SUPABASE_URL` e `DASHY_SUPABASE_KEY` (a chave **pública**
que o próprio site do Dashy usa) e faça o Redeploy.

### 5.2 Cada pessoa conecta o próprio Dashy

1. Menu **Integrações** → cartão do Dashy → **Conectar com e-mail e senha do
   Dashy**.
2. Informe o e-mail e a senha do Dashy. Deixe **Reconectar sozinho** marcado
   para a Discadora entrar de novo quando a sessão do Dashy vencer.
3. Ao conectar, a primeira leitura começa sozinha. Acompanhe em **Dashy →
   Conexão & leituras**.

A senha só é guardada com **Reconectar sozinho** marcado, e mesmo assim
**cifrada** no servidor (AES-256-GCM), como o token da Api4Com. Ela nunca
volta para o navegador. Sem essa opção, a pessoa precisa conectar de novo
quando a sessão do Dashy terminar. **Trocar conta** e **Desconectar** ficam
na mesma tela. Desconectar apaga a sessão, a senha e a cópia dos leads.

### 5.3 O que roda sozinho

| Quando | O quê |
|---|---|
| a cada 3 h, das 07h às 22h | **leitura** do Dashy de quem está conectado, com ou sem a Discadora aberta |
| das 20h às 22h | **envio da fila**: cada tabulação vira atividade + tarefa no lead do Dashy, uma por vez, no Dashy da própria pessoa |
| a qualquer hora | **Forçar envio** (um registro) ou **Enviar a minha fila agora**, na aba **Esteira** |
| sem leitura há mais de 6 h | o **sino** no topo acende (vermelho se o Dashy pedir para conectar de novo) |

O agendador é o próprio banco: o `pg_cron` chama `/api/dashy` a cada 3
minutos, com uma assinatura derivada da `CHAVE_CRIPTOGRAFIA`. Nada fica
exposto no navegador.

### 5.4 As abas do módulo Dashy

- **Conexão & leituras:** situação da conexão, última leitura e o **log** de
  cada conexão, leitura e envio (guardado por 90 dias).
- **Painel (pipeline):** os leads lidos do Dashy, somente leitura. Filtros por
  nome, telefone, etapa, origem e valor. Ordena por tentativas de contato,
  última ligação e última tabulação (contadas a partir das ligações da
  Discadora).
- **Registros:** as 100 últimas tabulações. O admin extrai um relatório em
  CSV por período, de uma pessoa ou da equipe toda. O SDR só visualiza.
- **Esteira:** a fila de envio ao Dashy, com a situação de cada registro:
  - **Aguardando:** ainda não foi enviado;
  - **Importado:** a atividade entrou no Dashy, mas a conferência ainda não
    a encontrou;
  - **OK:** atividade e tarefa conferidas no Dashy;
  - **Erro:** o motivo aparece na linha. Por exemplo: telefone que não existe
    em nenhum lead do Dashy dessa pessoa, ou atividade registrada com a
    tarefa recusada pelo Dashy.

  O envio automático tenta cada erro até 3 vezes. Depois disso, use **Forçar
  envio** na linha. Reenviar não duplica: cada registro tem um identificador
  fixo no Dashy.

O admin escolhe a pessoa no seletor do topo do módulo, ou **Equipe toda**
para ver a conexão de todos.

Só entram na fila as tabulações feitas **depois** da 0004. As anteriores não
são enviadas.

### 5.5 Importar leads do Dashy para a discagem

Depois de uma leitura do Dashy com leads novos, aparece no menu lateral, logo
abaixo de **Importar base**, o item laranja **Importar leads**, com a
quantidade de leads prontos para importar. Sem leitura, ou com tudo já
importado, o item some.

1. Clique em **Importar leads**. O resumo mostra a última leitura, os leads
   lidos, os **novos para importar**, os que estão sem telefone válido e os
   que já foram importados.
2. Escolha a **campanha** e, se quiser, o **responsável no Dashy** e as
   **etapas** do pipeline. Venha tudo marcado.
3. Clique em **Importar N lead(s) para Meus leads**. A Discadora cria uma
   base `Dashy · campanha · data hora` e abre **Meus leads** já filtrado pela
   fonte **Dashy**.

Regras da importação:

- cada pessoa importa só os leads que **ela** leu no próprio Dashy;
- entra só quem tem celular ou fixo brasileiro válido, de um DDD conhecido;
- telefone já existente na campanha (de planilha ou de outra importação)
  **não** é duplicado e aparece como "já importado";
- importar de novo traz só os leads que chegaram nas leituras seguintes;
- excluir a base do Dashy libera os leads dela para uma nova importação;
- a observação do lead guarda pipeline, etapa, empresa e valor do Dashy.

A importação só existe na versão em produção (no modo simulação o item não
aparece).

### 5.6 Fonte dos leads: Dashy × Bases

Todo lead tem uma **fonte**, que vem da base dele:

| Fonte | De onde vem | Grupo |
|---|---|---|
| **Dashy** (selo laranja) | botão **Importar leads** (seção 5.5) | Dashy |
| **Planilha** (selo azul) | **Importar base** (planilha no padrão rígido) | Bases |
| **Avulsa** (selo azul) | número digitado na discagem manual | Bases |

- **Meus leads:** o filtro **Fonte** (Todas · Dashy · Bases) mostra a
  quantidade de cada grupo. A primeira coluna é **Fonte**, com o selo e o
  nome da base, e a linha tem uma faixa laranja (Dashy) ou azul (Bases). A
  aba **Bases** também mostra a fonte, e a ficha do lead tem a linha
  **Fonte**. O filtro fica no endereço (`#/leads?fonte=dashy`).
- **Operação:** no cartão **Próximos da fila**, o seletor **Fonte** (Bases ·
  Dashy, com os elegíveis de cada uma) escolhe de onde a preditiva tira os
  leads. A preditiva segue igual, um a um, com as mesmas regras (turno,
  janela do DDD, intervalo e teto de tentativas), só que com os leads da
  fonte escolhida. O palco mostra **Fila: Dashy** ou **Fila: Bases**. A
  escolha fica guardada por pessoa neste navegador. O padrão é **Bases**.
  Se a fonte escolhida acabar, a fila avisa e sugere a outra.

### 5.7 Problemas comuns do Dashy

| Sintoma | Causa provável | Solução |
|---|---|---|
| "E-mail ou senha do Dashy incorretos" | login errado | confira entrando no próprio site do Dashy |
| Sino vermelho / "A senha do Dashy mudou" | a senha mudou ou a sessão foi encerrada no Dashy | **Integrações → Conectar** de novo |
| Sino amarelo | sem leitura há mais de 6 h | **Dashy → Atualizar leitura**. Se repetir, veja o log e o `srv_dashy_diagnostico()` |
| Registro com erro "Nenhum lead com o telefone…" | o telefone tabulado não está em nenhum lead do Dashy dessa pessoa | ajuste o telefone no Dashy, **Atualizar leitura** e **Forçar envio** |
| Nada é enviado às 20h | `pg_net` ou `job_dashy` falso, ou `agenda_pronta` falso | passo 5.1. `agenda_pronta` exige `APP_URL` com `https://` |
| Log com "Invalid API key" ou erro do Dashy | o Dashy mudou a API interna | o sistema tenta redescobrir sozinho. Se persistir, veja o aviso no início desta seção |
| O item **Importar leads** não aparece | não há leitura do Dashy, todos os leads lidos já foram importados ou estão sem telefone válido, ou falta a 0005 | **Dashy → Atualizar leitura**. Se a leitura tiver leads novos e o item seguir escondido, rode a `0005_importar_leads_dashy.sql` |
| "Campanha inexistente ou inativa" ao importar | a campanha escolhida foi desativada | ative a campanha ou escolha outra |
| Fila da Operação vazia | a fonte escolhida não tem leads elegíveis agora | troque a **Fonte** no cartão **Próximos da fila** |

---

## 6. Teste de ponta a ponta (checklist)

Faça com você mesmo como SDR de teste: cadastre-se com um segundo e-mail e
ligue para o seu celular. Não use número de cliente no teste.

- [ ] `.../api/config?diagnostico=1` mostra `"pronto": true`.
- [ ] O admin entra e abre as telas (Painel, Fechamento, Usuários & acesso…).
- [ ] O SDR de teste foi cadastrado. Ele entra numa **janela anônima** e
      troca a senha provisória.
- [ ] O token Api4Com do SDR aparece como **Válido**, com o ramal.
- [ ] O cartão **Webphone** (tela Operação) mostra o ramal **Online**.
- [ ] A *Verificação do posto* fica toda verde.
- [ ] Importe uma base pequena (2 ou 3 linhas com celulares da equipe).
- [ ] **Ligação manual** para o seu celular: o painel do webphone abre ao lado
      do pop-up, o seu celular toca, você atende e ouve pelo headset. Teste
      **Mudo**, **Espera** e o **Teclado**. Desligue pelo painel e tabule
      **Conversou**. A duração aparece na esteira do lead.
- [ ] **Preditiva:** dê **Play**. Deixe uma ligação sem atender: ela é tabulada
      sozinha como *Não atendeu*. Atenda a outra: o pop-up abre. Tabule
      **Agendou**, com data.
- [ ] Pausa (*Café*) e volta.
- [ ] O admin vê o SDR **Online** no Painel, e os números do dia mudam.
- [ ] A pílula no topo mostra **Ao vivo** (verde). Se mostrar *Atualizando a
      cada 15 s*, funciona do mesmo jeito, só que as telas se atualizam a
      cada 15 s (veja os problemas comuns).
- [ ] **Sessão única:** abra o SDR em outra aba. A primeira aba é desconectada.
- [ ] **Bloquear** o SDR de teste: a tela dele mostra "Seu acesso foi
      desativado". Depois, **Reativar**.
- [ ] **Dashy:** em **Integrações**, conecte o seu Dashy. A leitura termina e
      o **Painel** mostra os seus leads. As tabulações do teste aparecem em
      **Registros** e na **Esteira** como *Aguardando*. Num lead de teste,
      use **Forçar envio** e confira a atividade e a tarefa no Dashy.
- [ ] **Importar leads (Dashy):** com leads novos na leitura, o item laranja
      **Importar leads** aparece no menu. Importe uma etapa pequena: a
      Discadora abre **Meus leads** filtrado por **Dashy**, com selo e faixa
      laranja. O filtro **Bases** mostra só os leads de planilha.
- [ ] **Operação:** em **Próximos da fila**, troque a **Fonte** para
      **Dashy**. A lista e o palco mudam, e o **Play** liga um lead do Dashy.
      Volte para **Bases**.

---

## 7. Problemas comuns

| Sintoma | Causa provável | Solução |
|---|---|---|
| Tela "A Discadora ainda não está pronta para uso" | variável faltando ou trocada | corrija o que a tela lista (passo 2.3) e faça o **Redeploy** |
| Faixa "Simulação" no site publicado | `MODO_DEMONSTRACAO=1` sem as variáveis do Supabase (é o modo demonstração), ou Root Directory errado | cadastre as variáveis do Supabase e faça o Redeploy. Se o diagnóstico não abrir, confira **Settings → Build and Deployment → Root Directory** = `plataforma` |
| "Não foi possível conectar ao servidor" | `SUPABASE_URL` errada, projeto pausado (Free) ou domínio próprio do Supabase | confira a URL (`https://xxxx.supabase.co`). Se o projeto estiver pausado, clique em *Restore* no Supabase. Um domínio próprio exige ajustar a CSP no `vercel.json` |
| "Erro inesperado no servidor" ao cadastrar, editar ou bloquear usuário | o backend está sem permissão nas tabelas (projeto Supabase novo com a 0001 antiga) | rode a `0002_permissoes_backend.sql` no SQL Editor. O diagnóstico (passo 2.6) mostra `permissoes_backend` e a lista `problemas` |
| "E-mail ou senha incorretos" | usuário não existe no Auth ou senha errada | admin → **Senha** gera uma provisória nova |
| Login: "Seu acesso está inativo" ou "bloqueado" | perfil bloqueado ou criado direto no Supabase, fora da Discadora | admin → **Reativar**. Para o primeiro admin, veja o fim do passo 1.6 |
| Login: "Acesso restrito: este e-mail não está liberado" | o usuário existe no Auth, mas não tem perfil | cadastre a pessoa pela Discadora (**Novo usuário**). Se o e-mail já existir no Auth, apague-o antes em **Authentication → Users** |
| "Muitas tentativas" no login | limite de login do Supabase por IP | espere alguns minutos ou ajuste em **Authentication → Rate Limits** |
| Token: "a Api4Com recusou o token" | token errado, removido ou vencido | gere de novo pela opção **E-mail e senha da Api4Com** |
| Token: "não pôde ser lido" | a `CHAVE_CRIPTOGRAFIA` mudou | cada pessoa cadastra o token de novo |
| Erro **424** ao discar | ramal offline | cartão **Webphone** → **Ficar online** (ou, no modo extensão, abra a extensão em uma janela só, com "Você está online") |
| Webphone: "Não foi possível conectar ao servidor de voz" | a rede bloqueia a porta 6443 | libere `*.api4com.com:6443` (WebSocket seguro) na rede ou use **Extensão Api4Com** |
| Webphone: "O navegador bloqueou o microfone" | permissão negada | clique no cadeado da barra de endereço → Microfone → **Permitir** e recarregue |
| Ligação conecta, mas sem áudio | fone/microfone errado no sistema | troque o dispositivo padrão no Windows/Mac e clique em **Verificar posto** |
| Erro **429** | muitas ligações por minuto no mesmo usuário Api4Com | a Discadora espera sozinha. Se repetir, veja se o mesmo usuário está em uso na extensão v1.9 |
| Atendeu, mas o pop-up demora ou a ligação não fecha | o webhook não chega | confira `APP_URL` e o campo `webhook` do diagnóstico, e a proteção em **Standard** (2.5). Depois, admin → **Token** → salve de novo, o que refaz o webhook. Os erros aparecem em **Vercel → Logs**, filtrando por `/api/webhook` |
| Pílula "Atualizando a cada 15 s" | Realtime indisponível | em **Database → Publications → supabase_realtime**, devem aparecer 12 tabelas (10 antes da 0004). Em **Realtime → Settings**, deixe *Allow public access* ligado. Enquanto isso, a Discadora segue funcionando com atualização a cada 15 s |
| Sessões "online" de quem já saiu | sem Cron e sem ninguém online | ligue o Cron (passo 1.4) |

---

## 8. Segurança: o que já está garantido e o que é com você

**Já garantido pela plataforma:**

- **Token Api4Com:** fica só no servidor, cifrado (AES-256-GCM), numa área do
  banco que a API não expõe. Ele não volta para o navegador nem aparece em
  nenhuma resposta. O teste automatizado confere isso.
- **Webhook:** cada usuário tem uma URL própria, assinada (HMAC). Aviso com
  assinatura falsa é recusado.
- **RLS:** o SDR vê só os próprios dados. O SDR não consegue se promover a
  admin nem ler o perfil de outra pessoa.
- **Cadastro:** não existe cadastro aberto. Bloquear corta o acesso na hora.
- **Sessão:** uma por pessoa. Uma aba nova desconecta a anterior.
- **Navegador:** CSP restrita, sem scripts de terceiros. O site não pode ser
  embutido em outro e não aparece em buscadores.
- **Dashy:** a sessão de cada pessoa (e a senha, só com *Reconectar
  sozinho*) fica cifrada no servidor e nunca volta ao navegador. Cada envio
  usa o Dashy da própria pessoa. O SDR vê só os próprios leads, registros e
  log do Dashy.

**Com você:**

- Guardar a **secret key** e a **CHAVE_CRIPTOGRAFIA** só na Vercel e no
  gerenciador de senhas.
- Ter pelo menos **dois administradores** ativos.
- Bloquear na hora quem sair da equipe.
- Não colocar o schema `privado` em **Project Settings → Data API → Exposed
  schemas**. Deixe só o padrão.
- Se a secret key vazar:
  1. no Supabase, abra **API Keys** e crie uma nova secret key;
  2. troque `SUPABASE_SECRET_KEY` na Vercel e faça o **Redeploy**;
  3. apague a chave antiga no Supabase.

---

## 9. Atualizações futuras

- **Código:** um push na branch de produção publica a versão nova sozinho.
- **Banco:** quando houver mudanças, elas virão em arquivos novos
  (`0002_...sql` … `0005_...sql`…). Aplique pelo **SQL
  Editor**, como no passo 1.3, na ordem dos números. **Não** rode de novo a
  `0001`.

## Anexo: comandos SQL úteis

```sql
-- Usuários, papel, status, ramal e token
select email, nome, papel, status, ramal, token_status from public.perfis order by nome;

-- Quem está com sessão aberta agora
select p.nome, s.iniciada_em, s.ultimo_heartbeat
  from public.sessoes s join public.perfis p on p.id = s.usuario_id
 where s.encerrada_em is null;

-- Diagnóstico da implantação
select public.srv_diagnostico();

-- Dashy: conexões e última leitura
select p.nome, c.status, c.ultima_leitura_em, c.ultima_leitura_status, c.leads_lidos, c.ultimo_erro
  from public.dashy_conexoes c join public.perfis p on p.id = c.usuario_id order by p.nome;

-- Dashy: fila de envio por situação
select status, count(*) from public.dashy_registros group by status;

-- Dashy: agendador
select public.srv_dashy_diagnostico();

-- Leads por fonte (crm = Dashy; arquivo = planilha; manual = avulsa)
select b.origem, count(l.*) from public.leads l join public.bases b on b.id = l.base_id group by b.origem;

-- Importações do Dashy por pessoa
select p.nome, i.resultado, count(*), max(i.importado_em)
  from public.dashy_importados i join public.perfis p on p.id = i.usuario_id group by 1, 2 order by 1, 2;
```
