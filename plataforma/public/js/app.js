// Discadora Life · Preditiva & Manual — MVP navegável (Marco 1: simulação).
// Liga as peças: banco local + repositório (com as regras da RLS), login com
// lista de acesso, sessão única com heartbeat, discador, Api4Com simulada,
// pop-up do lead e as telas de SDR e Admin.

import { VERSAO } from './config.js';
import { html, montar, inicioDoDia, esperar, duracao, hora, data, diaSemana, uuid } from './util.js';
import { agora, simulado, velocidade, aoMudar as aoMudarRelogio } from './relogio.js';
import { abrirBanco } from './dados/local.js';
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
import { telaLogin } from './ui/login.js';
import { abrirSaude } from './ui/saude.js';
import { criarPopup } from './ui/popup.js';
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
import configuracoes from './ui/configuracoes.js';

const ROTAS_SDR = [
  { grupo: 'Operação' },
  { rota: 'operacao', titulo: 'Operação', sub: 'Discagem preditiva (1:1 com zero-wait) e manual', icone: 'fone', tela: operacao },
  { rota: 'leads', titulo: 'Meus leads', sub: 'Leads, esteira e travas', icone: 'lista', tela: leads },
  { rota: 'importar', titulo: 'Importar base', sub: 'Planilha no padrão rígido ou leitura do CRM', icone: 'upload', tela: importar },
  { rota: 'transbordo', titulo: 'Transbordo', sub: 'Leads que saíram da discagem para mensagem', icone: 'mensagem', tela: transbordo, contador: 'transbordo' },
  { grupo: 'Resultados' },
  { rota: 'desempenho', titulo: 'Meu desempenho', sub: 'Diário, semanal e mensal · preditiva × manual', icone: 'grafico', tela: desempenho },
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
];

const raiz = document.getElementById('app');
let banco = null;
let repo = null;
let auth = null;
let usuarioAba = null;
let ctx = null;
let telaAtual = null;
let rotaAtual = null;

// ---------------- Inicialização ----------------

function carregando(texto) {
  montar(raiz, html`<div class="carregando"><div class="coracao-girando">${coracao('clipCarregando')}</div><strong>${texto}</strong><span class="fraco pequeno">Discadora Life · MVP ${VERSAO}</span></div>`);
}

async function recriarDados(texto) {
  carregando(texto || 'Preparando 30 dias de dados de demonstração…');
  await esperar(40); // deixa a tela de espera aparecer
  await banco.substituirTudo(gerarSemente(agora()));
}

async function iniciar() {
  instalarInteracoes();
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

// ---------------- Sessão do usuário ----------------

function contextoSimulacao(usuario, campanha) {
  const u = banco.obter('usuarios', usuario.id);
  return {
    fatorBina: u?._binaRuimDesde && agora() >= u._binaRuimDesde ? 0.42 : 1,
    fatorCampanha: campanha?._fator ?? 1,
    fatorConversao: (campanha?._conversao || 1) * (u?._conversao || 1),
  };
}

async function entrar(usuario, { novoLogin = false } = {}) {
  usuarioAba = usuario;
  const sessao = criarSessao({ repo, usuario });
  await sessao.iniciar();
  const limitador = criarLimitador();
  let simulador = null;
  let discador = null;
  if (usuario.papel === 'sdr') {
    simulador = criarSimulador({ contexto: contextoSimulacao });
    discador = criarDiscador({ repo, telefonia: simulador, limitador, usuario });
    sessao.informarPlay(() => discador.emPlay());
  }

  ctx = {
    repo,
    sessao,
    simulador,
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
    sessao.desligar();
    telaEncerrada(motivo);
  });
  sessao.on('queda', () => {
    discador?.quedaDeConexao();
    toast('A conexão caiu. Você foi pausado automaticamente.', 'critico', 6000);
  });
  sessao.on('reconexao', () => toast('Conexão de volta. Dê Play quando estiver pronto.', 'bom'));

  banco.aoMudar(aoMudarDados);
  aoMudarRelogio(() => { discador?.reavaliar(); atualizarRelogio(); });

  montarCasca();
  const padrao = usuario.papel === 'admin' ? 'painel' : 'operacao';
  if (novoLogin || !rotasDoUsuario().some((r) => r.rota === rotaDaUrl())) history.replaceState(null, '', `#/${padrao}`);
  window.addEventListener('hashchange', renderizarRota);
  await renderizarRota();

  if (discador) {
    criarPopup(ctx);
    discador.on('tabulada', () => atualizarContadores());
    const r = await discador.recuperarPendentes();
    if (r.fechadas) toast(`${r.fechadas} ligação(ões) interrompida(s) na última visita foram encerradas como “Não atendeu”.`, 'info', 6000);
    if (r.paraTabular) toast('Uma ligação atendida ficou sem tabulação. Tabule para continuar.', 'atencao', 6000);
    await abrirSaude(ctx, { motivo: 'login' });
  }
}

async function sair() {
  const ch = ctx?.discador?.estado().chamada;
  if (ch && !ch.registro.encerrada_em) {
    const ok = await confirmar({ titulo: 'Sair durante a ligação?', texto: 'Sair agora desliga a ligação em andamento.', ok: 'Desligar e sair', perigo: true });
    if (!ok) return;
  }
  await ctx?.discador?.encerrar().catch(() => {});
  await ctx?.sessao.encerrar('logout');
  auth.sair();
  history.replaceState(null, '', location.pathname);
  location.reload();
}

const TEXTOS_ENCERRADA = {
  outra_aba: ['Sua sessão foi aberta em outra aba ou dispositivo', 'Cada usuário tem uma sessão por vez. Esta aba foi desconectada e a outra continua valendo.'],
  nova_sessao: ['Sua sessão foi aberta em outra aba ou dispositivo', 'Cada usuário tem uma sessão por vez. Esta aba foi desconectada e a outra continua valendo.'],
  admin: ['O administrador encerrou a sua sessão', 'Se foi engano, entre de novo. Você volta em pausa.'],
  sem_heartbeat: ['Sua sessão expirou por falta de sinal', 'O navegador ficou mais de 45 segundos sem mandar sinal (heartbeat). Por segurança, a sessão foi encerrada e o tempo parou de contar.'],
  aba_fechada: ['Sua sessão foi encerrada', 'A aba foi fechada ou recarregada durante a sessão.'],
};

function telaEncerrada(motivo) {
  const [titulo, texto] = TEXTOS_ENCERRADA[motivo] || ['Sua sessão foi encerrada', 'Entre de novo para continuar.'];
  document.querySelectorAll('.veu, .veu-gaveta, .gaveta').forEach((x) => x.remove());
  window.removeEventListener('hashchange', renderizarRota);
  montar(raiz, html`<div class="carregando">
    <div class="cartao" style="max-width:520px;padding:28px;display:grid;gap:14px;text-align:center;justify-items:center">
      <span class="pilula critico">${icone('cadeado', 'p')} Sessão encerrada</span>
      <h2>${titulo}</h2>
      <p class="mudo">${texto}</p>
      <div class="grupo-botoes">
        <button type="button" class="btn primario" data-acao="usar-aqui">${['outra_aba', 'nova_sessao'].includes(motivo) ? 'Usar nesta aba' : 'Entrar de novo'}</button>
        <button type="button" class="btn" data-acao="sair">Sair</button>
      </div>
    </div></div>`);
  raiz.querySelector('[data-acao="usar-aqui"]').addEventListener('click', () => location.reload());
  raiz.querySelector('[data-acao="sair"]').addEventListener('click', () => { auth.sair(); history.replaceState(null, '', location.pathname); location.reload(); });
}

// ---------------- Casca (menu, topo) e rotas ----------------

const rotasDoUsuario = () => (usuarioAba?.papel === 'admin' ? ROTAS_ADMIN : ROTAS_SDR);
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
    <div class="faixa-sim" role="note">
      ${icone('laboratorio', 'p')}
      <span><strong>Simulação · Marco 1</strong> — dados de demonstração no seu navegador e Api4Com simulada: nenhuma ligação real, nenhum dado de cliente.</span>
      <button type="button" class="btn" data-acao="simulacao">${icone('ajustes', 'p')} Simulação</button>
    </div>
    <div class="app">
      <aside class="lateral">
        <div class="marca">${coracao('clipLateral')}<div class="marca-nome"><strong>Discadora <b>Life</b></strong><span>Preditiva & Manual</span></div></div>
        <nav class="nav" aria-label="Menu principal">
          ${rotasDoUsuario().map((r) => (r.grupo
            ? html`<div class="nav-titulo">${r.grupo}</div>`
            : html`<a class="item-nav" href="#/${r.rota}" data-rota="${r.rota}">${icone(r.icone)}<span>${r.titulo}</span>${r.contador ? html`<span class="contador" data-contador="${r.contador}" hidden></span>` : ''}</a>`))}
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
          <div class="direita"><span class="relogio" id="relogio-topo"></span></div>
        </header>
        <div class="conteudo" id="conteudo"></div>
      </main>
    </div>`);
  raiz.querySelector('[data-acao="simulacao"]').addEventListener('click', () => abrirSimulacao(ctx, opcoesSimulacao()));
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
  atualizarContadores();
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

let timerDados = null;
let mudancasPendentes = new Set();

function aoMudarDados(ev) {
  if (!ctx) return;
  if (ev.tabela === 'sessoes' && ev.remoto) ctx.sessao.conferir();
  if (ev.tabela === 'usuarios' && ev.remoto) {
    const u = banco.obter('usuarios', usuarioAba.id);
    if (u && u.status !== 'ativo') ctx.sessao.conferir();
  }
  mudancasPendentes.add(ev.tabela);
  clearTimeout(timerDados);
  timerDados = setTimeout(() => {
    const tabelas = mudancasPendentes;
    mudancasPendentes = new Set();
    atualizarContadores();
    telaAtual?.aoMudarDados?.(tabelas);
  }, 400);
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
window.__discadora = { carga: uuid(), versao: VERSAO, tela: () => rotaAtual?.rota };

iniciar().catch((e) => {
  console.error(e);
  montar(raiz, html`<div class="carregando"><strong>Erro ao iniciar a Discadora.</strong><span>${e.message}</span></div>`);
});
