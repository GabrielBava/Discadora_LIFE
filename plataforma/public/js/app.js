// Discadora Life · Preditiva & Manual.
// Liga as peças em um de dois modos, escolhidos pela rota /api/config:
// - Produção (Vercel com as variáveis configuradas): login no Supabase Auth,
//   dados do Supabase (RLS + Realtime) e ligações reais pela rota /api/telefonia,
//   com o token Api4Com de cada usuário guardado cifrado no servidor.
// - Simulação (sem backend, ex.: servidor estático local): banco no navegador,
//   lista de acesso de demonstração e Api4Com simulada.

import { VERSAO } from './config.js';
import { html, montar, inicioDoDia, esperar, duracao, hora, data, diaSemana, uuid, primeiroNome } from './util.js';
import { agora, simulado, velocidade, aoMudar as aoMudarRelogio, fixarRelogioReal } from './relogio.js';
import { abrirBanco, TABELAS } from './dados/local.js';
import { criarRepositorio } from './dados/repositorio.js';
import { gerarSemente, VERSAO_SEMENTE } from './dados/semente.js';
import { criarAuth } from './sessao/auth.js';
import { criarSessao, rotinaDeSistema, aoFecharOutraAba } from './sessao/sessao.js';
import { criarSimulador } from './telefonia/simulador.js';
import { criarLimitador } from './telefonia/limite.js';
import { criarDiscador } from './discador.js';
import { turnoDe } from './dominio/turnos.js';
import { icone, coracao } from './ui/icones.js';
import { toast, instalarInteracoes, avatar, confirmar, pilulaEstado } from './ui/componentes.js';
import { telaLogin, telaTrocarSenha } from './ui/login.js';
import { abrirSaude } from './ui/saude.js';
import { abrirTokenApi4com } from './ui/token_api4com.js';
import { criarPopup } from './ui/popup.js';
import { montarPainelWebphone } from './ui/webphone.js';
import { abrirLead } from './ui/lead.js';
import { abrirSimulacao } from './ui/simulacao.js';
import operacao from './ui/operacao.js';
import leads from './ui/leads.js';
import importar from './ui/importar.js';
import transbordo from './ui/transbordo.js';
import painel, { desempenho } from './ui/painel.js';
import fechamento from './ui/fechamento.js';
import custos from './ui/custos.js';
import bina from './ui/bina.js';
import campanhas from './ui/campanhas.js';
import usuarios from './ui/usuarios.js';
import usuariosProducao from './ui/usuarios_prod.js';
import configuracoes from './ui/configuracoes.js';
import { integracoes, moduloDashy, montarAlertaDashy } from './ui/dashy.js';
import { importarDashy, montarItemImportarDashy } from './ui/importar_dashy.js';

// Integrações (todos os usuários): por enquanto, o Dashy CRM.
const ROTAS_INTEGRACOES = [
  { grupo: 'Integrações' },
  { rota: 'integracoes', titulo: 'Integrações', sub: 'Conecte a Discadora aos seus sistemas', icone: 'integracao', tela: integracoes },
  { rota: 'dashy', titulo: 'Dashy', sub: 'Conexão e leituras, painel do pipeline, registros e esteira de envio', icone: 'dashy', tela: moduloDashy },
];

const ROTAS_SDR = [
  { grupo: 'Operação' },
  { rota: 'operacao', titulo: 'Operação', sub: 'Discagem preditiva (1:1 com zero-wait) e manual', icone: 'fone', tela: operacao },
  { rota: 'leads', titulo: 'Meus leads', sub: 'Leads, esteira e travas', icone: 'lista', tela: leads },
  { rota: 'importar', titulo: 'Importar base', sub: 'Planilha no padrão rígido ou leitura do CRM', icone: 'upload', tela: importar },
  { rota: 'transbordo', titulo: 'Transbordo', sub: 'Leads que saíram da discagem para mensagem', icone: 'mensagem', tela: transbordo, contador: 'transbordo' },
  { grupo: 'Resultados' },
  { rota: 'desempenho', titulo: 'Meu desempenho', sub: 'Diário, semanal e mensal · preditiva × manual', icone: 'grafico', tela: desempenho },
  ...ROTAS_INTEGRACOES,
];

const ROTAS_ADMIN = [
  { grupo: 'Gestão' },
  { rota: 'painel', titulo: 'Painel', sub: 'Equipe em tempo real e indicadores do período', icone: 'painel', tela: painel },
  { rota: 'fechamento', titulo: 'Fechamento', sub: 'Fotografia do dia por SDR e consolidada', icone: 'fechamento', tela: fechamento },
  { rota: 'custos', titulo: 'Custos & CAC', sub: 'Custo por número, CAC e ligar × mensagem', icone: 'moeda', tela: custos },
  { rota: 'bina', titulo: 'Saúde de Bina & DDD', sub: 'Queda de atendimento por ramal e melhores horários por DDD', icone: 'sinal', tela: bina },
  { grupo: 'Operação' },
  { rota: 'leads', titulo: 'Leads & bases', sub: 'Todas as bases da equipe', icone: 'camadas', tela: leads },
  { rota: 'importar', titulo: 'Importar base', sub: 'Importar para um SDR', icone: 'upload', tela: importar },
  { rota: 'transbordo', titulo: 'Transbordo', sub: 'Fila de mensagens da equipe', icone: 'mensagem', tela: transbordo, contador: 'transbordo' },
  { grupo: 'Cadastros' },
  { rota: 'campanhas', titulo: 'Campanhas', sub: 'Script, turnos, tentativas, tarifas e stop-loss', icone: 'megafone', tela: campanhas },
  { rota: 'usuarios', titulo: 'Usuários & acesso', sub: 'Lista de acesso, ramais e tokens', icone: 'usuarios', tela: usuarios },
  { rota: 'config', titulo: 'Configurações', sub: 'CAC, alertas de bina e janelas por DDD', icone: 'engrenagem', tela: configuracoes },
  ...ROTAS_INTEGRACOES,
];

// Produção: cadastro real de usuários (Supabase Auth), importação por planilha e
// "Importar leads" do Dashy (item laranja que aparece quando a leitura do Dashy
// trouxe leads novos).
const ROTA_IMPORTAR_DASHY = { rota: 'importar-dashy', titulo: 'Importar leads', sub: 'Leads lidos do Dashy para a discagem (fonte Dashy)', icone: 'dashy', tela: importarDashy, contador: 'importar-dashy', oculto: true };
const ROTAS_SDR_PRODUCAO = ROTAS_SDR.flatMap((r) => (r.rota === 'importar' ? [{ ...r, sub: 'Planilha no padrão rígido (fonte Bases)' }, ROTA_IMPORTAR_DASHY] : [r]));
const ROTAS_ADMIN_PRODUCAO = ROTAS_ADMIN.map((r) => (r.rota === 'usuarios' ? { ...r, tela: usuariosProducao, sub: 'Cadastro, acesso, senhas e tokens Api4Com' } : r));

const raiz = document.getElementById('app');
let producao = false;
let nuvem = null; // produção: { sb, api, cfg }
let banco = null; // simulação: banco local · produção: espelho do Supabase
let repo = null;
let auth = null;
let usuarioAba = null;
let ctx = null;
let telaAtual = null;
let rotaAtual = null;
let saindo = false;

// ---------------- Inicialização ----------------

function carregando(texto) {
  montar(raiz, html`<div class="carregando"><div class="coracao-girando">${coracao('clipCarregando')}</div><strong>${texto}</strong><span class="fraco pequeno">Discadora Life · ${producao ? '' : 'MVP '}${VERSAO}</span></div>`);
}

// Cartão de aviso em tela cheia (configuração pendente, erro, sessão encerrada).
function telaCartao({ etiqueta, classe = 'critico', simbolo = 'critico', titulo, texto, extra = '', botoes = [] }) {
  document.querySelectorAll('.veu, .veu-gaveta, .gaveta').forEach((x) => x.remove());
  montar(raiz, html`<div class="carregando">
    <div class="cartao" style="max-width:560px;padding:28px;display:grid;gap:14px;text-align:center;justify-items:center">
      <span class="pilula ${classe}">${icone(simbolo, 'p')} ${etiqueta}</span>
      <h2>${titulo}</h2>
      <p class="mudo">${texto}</p>
      ${extra}
      ${botoes.length ? html`<div class="grupo-botoes">${botoes.map((b, i) => html`<button type="button" class="btn ${b.primario ? 'primario' : ''}" data-botao="${i}">${b.rotulo}</button>`)}</div>` : ''}
    </div></div>`);
  botoes.forEach((b, i) => raiz.querySelector(`[data-botao="${i}"]`).addEventListener('click', b.acao));
}

const recarregar = () => location.reload();

async function sairDoLogin() {
  saindo = true;
  await Promise.resolve(auth?.sair()).catch(() => {});
  history.replaceState(null, '', location.pathname);
  location.reload();
}

// /api/config decide o modo. Sem a rota (404, servidor estático): simulação.
async function detectarModo() {
  let resposta;
  try {
    resposta = await fetch('api/config', { cache: 'no-store', headers: { Accept: 'application/json' } });
  } catch {
    return { modo: 'erro', erro: 'Sem conexão com o servidor. Confira a internet e tente de novo.' };
  }
  if (resposta.status === 404) return { modo: 'simulacao' };
  const tipo = resposta.headers.get('Content-Type') || '';
  const dados = tipo.includes('json') ? await resposta.json().catch(() => null) : null;
  if (resposta.ok && dados?.modo === 'producao' && dados.supabaseUrl && dados.supabaseKey) return dados;
  // MODO_DEMONSTRACAO=1 na Vercel, sem banco ainda: só o visual, com dados fictícios.
  if (resposta.ok && dados?.modo === 'simulacao') return { modo: 'simulacao' };
  if (resposta.status === 503 && dados?.modo === 'configuracao_pendente') return dados;
  // Hospedagem estática que devolve a página para qualquer endereço: não há backend.
  if (resposta.ok && !dados) return { modo: 'simulacao' };
  return { modo: 'erro', erro: dados?.erro || `O servidor respondeu com erro ${resposta.status}.` };
}

async function iniciar() {
  instalarInteracoes();
  carregando('Conectando…');
  const modo = await detectarModo();
  if (modo.modo === 'producao') return iniciarProducao(modo);
  if (modo.modo === 'configuracao_pendente') return telaConfiguracaoPendente(modo);
  if (modo.modo === 'erro') {
    return telaCartao({ etiqueta: 'Sem conexão', simbolo: 'semRede', titulo: 'Não foi possível abrir a Discadora', texto: modo.erro, botoes: [{ rotulo: 'Tentar de novo', primario: true, acao: recarregar }] });
  }
  return iniciarSimulacao();
}

function telaConfiguracaoPendente({ pendencias = [] }) {
  document.title = 'Configuração pendente · Discadora Life';
  telaCartao({
    etiqueta: 'Configuração pendente',
    classe: 'atencao',
    simbolo: 'engrenagem',
    titulo: 'A Discadora ainda não está pronta para uso',
    texto: 'Faltam variáveis de ambiente no projeto da Vercel (Settings → Environment Variables). Depois de salvar, faça um novo deploy (Deployments → Redeploy).',
    extra: html`<ul style="text-align:left;margin:0;padding-left:20px;display:grid;gap:4px">${pendencias.map((p) => html`<li><code>${p}</code></li>`)}</ul>
      <p class="fraco pequeno">Só quer ver o visual antes de ligar o banco? Crie a variável <code>MODO_DEMONSTRACAO</code> com o valor <code>1</code> e faça o Redeploy: o site abre com dados de demonstração.</p>
      <p class="fraco pequeno">O passo a passo está em plataforma/docs/IMPLANTACAO.md.</p>`,
    botoes: [{ rotulo: 'Tentar de novo', primario: true, acao: recarregar }],
  });
}

// ---------------- Simulação ----------------

async function recriarDados(texto) {
  carregando(texto || 'Preparando 30 dias de dados de demonstração…');
  await esperar(40); // deixa a tela de espera aparecer
  await banco.substituirTudo(gerarSemente(agora()));
}

async function iniciarSimulacao() {
  carregando('Abrindo o banco local…');
  try {
    banco = await abrirBanco();
  } catch (e) {
    montar(raiz, html`<div class="carregando"><strong>Não foi possível abrir o banco local do navegador.</strong><span>${e.message}</span><span class="fraco">O MVP precisa do IndexedDB (desative a navegação anônima restrita).</span></div>`);
    return;
  }
  const meta = banco.obter('meta', 'semente');
  if (!meta || meta.versao !== VERSAO_SEMENTE) await recriarDados();
  else if (meta.dia !== inicioDoDia(agora())) await recriarDados('Novo dia: recriando os dados de demonstração para hoje…');

  repo = criarRepositorio(banco, { usuarioAtual: () => usuarioAba });
  auth = criarAuth(repo);
  await rotinaDeSistema(repo);
  // "pg_cron": fecha sessões de abas fechadas e sem heartbeat.
  setInterval(() => { rotinaDeSistema(repo).catch((e) => console.error(e)); }, 15000);
  aoFecharOutraAba(() => { rotinaDeSistema(repo).catch((e) => console.error(e)); });
  banco.aoReset(() => location.reload());
  setInterval(tique, 1000);

  const salvo = auth.salvo();
  if (salvo) await entrar(salvo);
  else mostrarLogin();
}

function mostrarLogin(erroInicial = null) {
  usuarioAba = null;
  document.title = 'Entrar · Discadora Life';
  telaLogin(raiz, {
    usuarios: repo.sistema.usuarios(),
    erroInicial,
    entrar: async (email, senha) => {
      const usuario = auth.entrar(email, senha);
      await entrar(usuario, { novoLogin: true });
    },
    abrirSimulacao: () => abrirSimulacao(null, opcoesSimulacao()),
  });
}

// ---------------- Produção ----------------

async function iniciarProducao(cfg) {
  producao = true;
  fixarRelogioReal(); // turno, metas e custos usam a hora de verdade
  carregando('Conectando ao servidor…');
  try {
    const [{ conectarSupabase, criarClienteApi }, { criarEspelho }, { criarRepositorioRemoto }, { criarAuthRemota }] = await Promise.all([
      import('./dados/nuvem.js'), import('./dados/espelho.js'), import('./dados/remoto.js'), import('./sessao/auth_remota.js'),
    ]);
    const sb = await conectarSupabase(cfg);
    auth = criarAuthRemota(sb);
    const api = criarClienteApi({ obterJwt: auth.jwt });
    nuvem = { sb, api, cfg };
    banco = criarEspelho(sb);
    repo = criarRepositorioRemoto(banco, {
      sb, api, usuarioAtual: () => usuarioAba, supabaseUrl: cfg.supabaseUrl, supabaseKey: cfg.supabaseKey, jwtAtual: auth.tokenAtual,
    });
  } catch (e) {
    console.error(e);
    telaCartao({ etiqueta: 'Sem conexão', simbolo: 'semRede', titulo: 'Não foi possível conectar ao servidor', texto: e.message, botoes: [{ rotulo: 'Tentar de novo', primario: true, acao: recarregar }] });
    return;
  }

  // Login encerrado fora desta aba (saiu em outra janela, senha trocada, acesso bloqueado).
  auth.aoSair(() => {
    if (saindo || !ctx) return;
    saindo = true;
    ctx.discador?.encerrar().catch(() => {}).finally(() => ctx.telefonia?.encerrar?.());
    ctx.sessao.desligar();
    telaEncerrada('acesso');
  });
  setInterval(tique, 1000);

  let perfil = null;
  try {
    perfil = await auth.salvo();
  } catch (e) {
    mostrarLoginProducao(e.message);
    return;
  }
  if (perfil) await aposLogin(perfil);
  else mostrarLoginProducao();
}

function mostrarLoginProducao(erroInicial = null) {
  usuarioAba = null;
  document.title = 'Entrar · Discadora Life';
  telaLogin(raiz, {
    producao: true,
    erroInicial,
    entrar: async (email, senha) => {
      const perfil = await auth.entrar(email, senha); // erro aqui aparece no formulário
      await aposLogin(perfil, { novoLogin: true });
    },
  });
}

// Primeiro acesso com senha provisória: a pessoa cria a própria senha antes de entrar.
function pedirNovaSenha(usuario) {
  return new Promise((resolver) => {
    document.title = 'Crie a sua senha · Discadora Life';
    telaTrocarSenha(raiz, {
      nome: primeiroNome(usuario.nome),
      trocar: async (nova) => {
        await auth.trocarSenha(nova);
        banco.aplicar('usuarios', [{ id: usuario.id, deve_trocar_senha: false }], { sql: false });
        toast('Senha criada. Use esta senha nos próximos acessos.', 'bom', 5000);
        resolver(true);
      },
      sair: sairDoLogin,
    });
  });
}

async function aposLogin(perfil, opcoes = {}) {
  let usuario = banco.aplicar('usuarios', [perfil])[0];
  if (usuario.deve_trocar_senha) await pedirNovaSenha(usuario);
  carregando('Carregando os dados da operação…');
  try {
    await banco.carregar();
  } catch (e) {
    console.error(e);
    telaCartao({
      etiqueta: 'Sem conexão', simbolo: 'semRede', titulo: 'Não foi possível carregar os dados', texto: e.message,
      botoes: [{ rotulo: 'Tentar de novo', primario: true, acao: recarregar }, { rotulo: 'Sair', acao: sairDoLogin }],
    });
    return;
  }
  banco.assinar();
  usuario = banco.obter('usuarios', usuario.id) || usuario;
  try {
    await entrar(usuario, opcoes);
  } catch (e) {
    console.error(e);
    ctx?.sessao?.desligar();
    ctx = null;
    telaCartao({
      etiqueta: 'Erro', titulo: 'Não foi possível iniciar a sessão', texto: e.message,
      botoes: [{ rotulo: 'Tentar de novo', primario: true, acao: recarregar }, { rotulo: 'Sair', acao: sairDoLogin }],
    });
  }
}

// ---------------- Sessão do usuário ----------------

function contextoSimulacao(usuario, campanha) {
  const u = banco.obter('usuarios', usuario.id);
  return {
    fatorBina: u?._binaRuimDesde && agora() >= u._binaRuimDesde ? 0.42 : 1,
    fatorCampanha: campanha?._fator ?? 1,
    fatorConversao: (campanha?._conversao || 1) * (u?._conversao || 1),
  };
}

async function criarTelefonia(usuario) {
  if (!producao) return criarSimulador({ contexto: contextoSimulacao });
  const { criarTelefoniaServidor } = await import('./telefonia/servidor.js');
  return criarTelefoniaServidor({ api: nuvem.api, espelho: banco, usuarioId: usuario.id });
}

async function entrar(usuario, { novoLogin = false } = {}) {
  usuarioAba = usuario;
  const sessao = criarSessao({ repo, usuario });
  await sessao.iniciar();
  const limitador = criarLimitador();
  let telefonia = null;
  let discador = null;
  if (usuario.papel === 'sdr') {
    telefonia = await criarTelefonia(usuario);
    discador = criarDiscador({ repo, telefonia, limitador, usuario });
    sessao.informarPlay(() => discador.emPlay());
  }

  ctx = {
    producao,
    repo,
    banco,
    api: nuvem?.api || null,
    sb: nuvem?.sb || null,
    sessao,
    telefonia: producao ? telefonia : null,
    simulador: producao ? null : telefonia,
    discador,
    limitador,
    posto: { verificado: false, ok: false, itens: {} },
    get usuario() { return banco.obter('usuarios', usuarioAba.id) || usuarioAba; },
    navegar: (rota) => { location.hash = `#/${rota}`; },
    abrirLead: (leadId) => abrirLead(ctx, leadId),
    sair,
    nomes: () => new Map(banco.todos('usuarios').map((u) => [u.id, u.nome])),
  };

  sessao.on('encerrada', async ({ motivo }) => {
    await discador?.encerrar().catch(() => {});
    ctx.telefonia?.encerrar?.();
    sessao.desligar();
    telaEncerrada(motivo);
  });
  sessao.on('queda', () => {
    discador?.quedaDeConexao();
    toast('A conexão caiu. Você foi pausado automaticamente.', 'critico', 6000);
  });
  sessao.on('reconexao', () => {
    discador?.aoReconectar?.();
    if (producao) banco.sincronizar().catch(() => {});
    toast('Conexão de volta. Dê Play quando estiver pronto.', 'bom');
  });
  // O servidor recusou por sessão (encerrada em outra aba ou pelo admin): relê a
  // sessão no banco (o espelho pode estar segundos atrás) e confere já.
  discador?.on('conferir-sessao', async () => {
    if (producao && sessao.atual) await banco.buscarLinha('sessoes', sessao.atual.id).catch(() => {});
    sessao.conferir();
  });

  banco.aoMudar(aoMudarDados);
  aoMudarRelogio(() => { discador?.reavaliar(); atualizarRelogio(); });
  if (producao) banco.aoRealtime(atualizarTempoReal);

  montarCasca();
  if (producao) { montarAlertaDashy(ctx); montarItemImportarDashy(ctx); }
  const padrao = usuario.papel === 'admin' ? 'painel' : 'operacao';
  if (novoLogin || !rotasDoUsuario().some((r) => r.rota === rotaDaUrl())) history.replaceState(null, '', `#/${padrao}`);
  window.addEventListener('hashchange', renderizarRota);
  await renderizarRota();

  if (discador) {
    criarPopup(ctx);
    montarPainelWebphone(ctx);
    discador.on('tabulada', () => atualizarContadores());
    const r = await discador.recuperarPendentes();
    if (r.fechadas) toast(`${r.fechadas} ligação(ões) interrompida(s) na última visita foram encerradas como “Não atendeu”.`, 'info', 6000);
    if (r.paraTabular) toast('Uma ligação atendida ficou sem tabulação. Tabule para continuar.', 'atencao', 6000);
    // Primeiro acesso (ou token inválido): passo a passo para conectar a Api4Com.
    if (producao && ctx.usuario.token_status !== 'valido') await abrirTokenApi4com(ctx, ctx.usuario, { boasVindas: true });
    await abrirSaude(ctx, { motivo: 'login' });
  }
}

async function sair() {
  const ch = ctx?.discador?.estado().chamada;
  if (ch && !ch.registro.encerrada_em) {
    const ok = await confirmar({ titulo: 'Sair durante a ligação?', texto: 'Sair agora desliga a ligação em andamento.', ok: 'Desligar e sair', perigo: true });
    if (!ok) return;
  }
  saindo = true;
  await ctx?.discador?.encerrar().catch(() => {});
  ctx?.telefonia?.encerrar?.();
  await ctx?.sessao.encerrar('logout');
  await sairDoLogin();
}

const OUTRA_ABA = ['Sua sessão foi aberta em outra aba ou dispositivo', 'Cada usuário tem uma sessão por vez. Esta aba foi desconectada e a outra continua valendo.'];
const TEXTOS_ENCERRADA = {
  outra_aba: OUTRA_ABA,
  nova_sessao: OUTRA_ABA,
  admin: ['O administrador encerrou a sua sessão', 'Se foi engano, entre de novo. Você volta em pausa.'],
  sem_heartbeat: ['Sua sessão expirou por falta de sinal', 'O navegador ficou mais de 45 segundos sem mandar sinal (heartbeat). Por segurança, a sessão foi encerrada e o tempo parou de contar.'],
  aba_fechada: ['Sua sessão foi encerrada', 'A aba foi fechada ou recarregada durante a sessão.'],
  logout: ['Você saiu da Discadora', 'A sessão foi encerrada com “Sair” em outra janela.'],
  inativo: ['Seu acesso foi desativado', 'O administrador bloqueou o seu usuário. Se foi engano, fale com ele.'],
  acesso: ['Seu login terminou', 'Você saiu em outra janela, a sua senha foi trocada ou o acesso foi bloqueado. Entre de novo para continuar.'],
};

function telaEncerrada(motivo) {
  const [titulo, texto] = TEXTOS_ENCERRADA[motivo] || ['Sua sessão foi encerrada', 'Entre de novo para continuar.'];
  const outraAba = ['outra_aba', 'nova_sessao'].includes(motivo);
  window.removeEventListener('hashchange', renderizarRota);
  const botoes = [{ rotulo: outraAba ? 'Usar nesta aba' : 'Entrar de novo', primario: true, acao: recarregar }];
  // Produção: "Sair" encerraria o login das outras abas também (a sessão do
  // Supabase Auth é do navegador); quem perdeu a sessão para outra aba só fecha esta.
  if (!(producao && outraAba)) botoes.push({ rotulo: 'Sair', acao: sairDoLogin });
  telaCartao({
    etiqueta: 'Sessão encerrada', simbolo: 'cadeado', titulo, texto, botoes,
    extra: producao && outraAba ? html`<p class="fraco pequeno">Pode fechar esta aba.</p>` : '',
  });
}

// ---------------- Casca (menu, topo) e rotas ----------------

function rotasDoUsuario() {
  const admin = usuarioAba?.papel === 'admin';
  if (producao) return admin ? ROTAS_ADMIN_PRODUCAO : ROTAS_SDR_PRODUCAO;
  return admin ? ROTAS_ADMIN : ROTAS_SDR;
}
const rotaDaUrl = () => location.hash.replace(/^#\/?/, '').split('?')[0];

function opcoesSimulacao() {
  return {
    recriar: async () => {
      await recriarDados('Recriando os dados de demonstração…');
      location.reload();
    },
    contagens: () => ({ leads: banco.contar('leads'), chamadas: banco.contar('chamadas'), meta: banco.obter('meta', 'semente') }),
  };
}

function montarCasca() {
  const u = ctx.usuario;
  document.title = `${u.papel === 'admin' ? 'Admin' : 'SDR'} · Discadora Life`;
  montar(raiz, html`
    ${producao ? '' : html`<div class="faixa-sim" role="note">
      ${icone('laboratorio', 'p')}
      <span><strong>Simulação · Marco 1</strong> — dados de demonstração no seu navegador e Api4Com simulada: nenhuma ligação real, nenhum dado de cliente.</span>
      <button type="button" class="btn" data-acao="simulacao">${icone('ajustes', 'p')} Simulação</button>
    </div>`}
    <div class="app">
      <aside class="lateral">
        <div class="marca">${coracao('clipLateral')}<div class="marca-nome"><strong>Discadora <b>Life</b></strong><span>Preditiva & Manual</span></div></div>
        <nav class="nav" aria-label="Menu principal">
          ${rotasDoUsuario().map((r) => (r.grupo
            ? html`<div class="nav-titulo">${r.grupo}</div>`
            : html`<a class="item-nav" href="#/${r.rota}" data-rota="${r.rota}" ${r.oculto ? 'hidden' : ''}>${icone(r.icone)}<span>${r.titulo}</span>${r.contador ? html`<span class="contador" data-contador="${r.contador}" hidden></span>` : ''}</a>`))}
        </nav>
        <div class="cartao-usuario">
          <div class="quem">${avatar(u.nome)}<div><strong>${u.nome}</strong><small>${u.papel === 'admin' ? 'Administrador' : 'SDR'}${u.ramal ? ` · ramal ${u.ramal}` : ''}</small></div></div>
          ${u.papel === 'sdr' ? html`<div id="estado-lateral"></div>` : ''}
          <button type="button" class="btn p" data-acao="sair">${icone('sair', 'p')} Sair</button>
        </div>
      </aside>
      <main class="principal">
        <header class="topo">
          <div><h1 id="titulo-tela"></h1><div class="sub" id="sub-tela"></div></div>
          <div class="direita">${producao ? html`<button type="button" class="btn icone fantasma alerta-dashy" id="alerta-dashy" hidden aria-label="Dashy">${icone('sino')}<span class="bolinha" aria-hidden="true"></span></button><span class="pilula" id="tempo-real"></span>` : ''}<span class="relogio" id="relogio-topo"></span></div>
        </header>
        <div class="conteudo" id="conteudo"></div>
      </main>
    </div>`);
  raiz.querySelector('[data-acao="simulacao"]')?.addEventListener('click', () => abrirSimulacao(ctx, opcoesSimulacao()));
  raiz.querySelector('[data-acao="sair"]').addEventListener('click', () => sair());
  if (ctx.discador) {
    const atualizarEstado = (e) => {
      const el = document.getElementById('estado-lateral');
      if (el) montar(el, pilulaEstado(e.estado, e.motivoPausa));
    };
    ctx.discador.on('mudou', atualizarEstado);
    atualizarEstado(ctx.discador.estado());
  }
  atualizarRelogio();
  atualizarTempoReal();
  atualizarContadores();
}

// Produção: mostra se as mudanças chegam na hora (Realtime) ou pela consulta periódica.
function atualizarTempoReal() {
  const el = document.getElementById('tempo-real');
  if (!el || !producao) return;
  const aoVivo = banco.statusRealtime() === 'SUBSCRIBED';
  el.className = `pilula ${aoVivo ? 'bom' : 'atencao'}`;
  el.title = aoVivo
    ? 'As mudanças da equipe chegam na hora (Supabase Realtime).'
    : 'Tempo real indisponível agora: os dados são atualizados a cada 15 segundos.';
  montar(el, html`<span class="ponto"></span>${aoVivo ? 'Ao vivo' : 'Atualizando a cada 15 s'}`);
}

async function renderizarRota() {
  const rotas = rotasDoUsuario().filter((r) => r.rota);
  const nome = rotaDaUrl();
  const def = rotas.find((r) => r.rota === nome) || rotas[0];
  if (telaAtual?.destruir) telaAtual.destruir();
  telaAtual = null;
  rotaAtual = def;
  document.querySelectorAll('.item-nav').forEach((a) => {
    const ativo = a.dataset.rota === def.rota;
    a.classList.toggle('ativo', ativo);
    if (ativo) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  document.getElementById('titulo-tela').textContent = def.titulo;
  document.getElementById('sub-tela').textContent = def.sub || '';
  const antigo = document.getElementById('conteudo');
  const novo = document.createElement('div');
  novo.className = 'conteudo';
  novo.id = 'conteudo';
  antigo.replaceWith(novo);
  try {
    telaAtual = (await def.tela.montar(novo, ctx, def)) || {};
  } catch (e) {
    console.error(e);
    montar(novo, html`<div class="aviso critico">${icone('critico')}<div>Não foi possível abrir esta tela: ${e.message}</div></div>`);
  }
  window.scrollTo(0, 0);
}

// ---------------- Dados em tempo real ----------------

// Mudanças são agrupadas: a tela atualiza 400 ms depois da última, mas nunca
// espera mais de 1,5 s (com a equipe discando, as mudanças não param de chegar).
const AGRUPAR_MS = 400;
const ESPERA_MAXIMA_MS = 1500;
let timerDados = null;
let primeiraPendente = 0;
let mudancasPendentes = new Set();

function aoMudarDados(ev) {
  if (!ctx) return;
  if ((ev.tabela === 'sessoes' || ev.tabela === '*') && ev.remoto) ctx.sessao.conferir();
  if ((ev.tabela === 'usuarios' || ev.tabela === '*') && ev.remoto) {
    const u = banco.obter('usuarios', usuarioAba.id);
    if (u && u.status !== 'ativo') ctx.sessao.conferir();
  }
  // Carga completa ('*'): todas as telas se atualizam.
  if (ev.tabela === '*') TABELAS.forEach((t) => mudancasPendentes.add(t));
  mudancasPendentes.add(ev.tabela);
  if (!primeiraPendente) primeiraPendente = Date.now();
  clearTimeout(timerDados);
  timerDados = setTimeout(despacharMudancas, Math.max(0, Math.min(AGRUPAR_MS, ESPERA_MAXIMA_MS - (Date.now() - primeiraPendente))));
}

function despacharMudancas() {
  const tabelas = mudancasPendentes;
  mudancasPendentes = new Set();
  primeiraPendente = 0;
  atualizarContadores();
  telaAtual?.aoMudarDados?.(tabelas);
}

function atualizarContadores() {
  if (!repo || !usuarioAba) return;
  repo.transbordo.listar().then((itens) => {
    const n = itens.filter((t) => t.status === 'pendente').length;
    document.querySelectorAll('[data-contador="transbordo"]').forEach((el) => {
      el.textContent = n > 999 ? '999+' : String(n);
      el.hidden = n === 0;
    });
  }).catch(() => {});
}

// ---------------- Relógio e cronômetros ----------------

function atualizarRelogio() {
  const el = document.getElementById('relogio-topo');
  if (!el) return;
  const t = agora();
  const turno = turnoDe(t);
  const seg = String(new Date(t).getSeconds()).padStart(2, '0');
  el.classList.toggle('simulado', simulado());
  montar(el, html`${icone('relogio', 'p')}<span class="num">${diaSemana(t)} ${data(t)} · ${hora(t)}:${seg}</span><span class="fraco">·</span><span>${turno ? `Turno ${turno.rotulo}` : 'Fora do turno'}</span>${simulado() ? html`<span class="pilula marca">Relógio simulado${velocidade() > 1 ? ` · ${velocidade()}x` : ''}</span>` : ''}`);
}

// Elementos com data-desde (ms de negócio) mostram o tempo corrido; com data-ate, o que falta.
function tique() {
  atualizarRelogio();
  const t = agora();
  document.querySelectorAll('[data-desde]').forEach((el) => {
    const desde = Number(el.dataset.desde);
    const fim = el.dataset.fim ? Number(el.dataset.fim) : t;
    if (!desde) return;
    const seg = Math.max(0, (fim - desde) / 1000);
    el.textContent = duracao(seg);
    if (el.dataset.limite) el.classList.toggle('estourou', seg > Number(el.dataset.limite));
  });
  document.querySelectorAll('[data-ate]').forEach((el) => {
    const ate = Number(el.dataset.ate);
    if (ate) el.textContent = duracao(Math.max(0, (ate - t) / 1000));
  });
}

// ID desta carga da página (para depuração entre abas).
window.__discadora = { carga: uuid(), versao: VERSAO, modo: () => (producao ? 'producao' : 'simulacao'), tela: () => rotaAtual?.rota };

iniciar().catch((e) => {
  console.error(e);
  montar(raiz, html`<div class="carregando"><strong>Erro ao iniciar a Discadora.</strong><span>${e.message}</span></div>`);
});
