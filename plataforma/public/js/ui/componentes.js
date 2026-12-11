// Componentes de interface: toast, modal, confirmação, gaveta, dicas (tooltip),
// indicadores (KPI) e pílulas de estado. Tudo com html`` (texto sempre escapado).

import { html, montar, pct, esc } from '../util.js';
import { ESTADOS_OPERADOR, STATUS_LEAD, MOTIVO_PAUSA } from '../config.js';
import { FONTES } from '../dominio/fonte.js';
import { icone } from './icones.js';

// ---------- Toast ----------

let pilhaToasts = null;
export function toast(texto, tipo = 'info', ms = 4200) {
  if (!pilhaToasts) {
    pilhaToasts = document.createElement('div');
    pilhaToasts.className = 'toasts';
    pilhaToasts.setAttribute('role', 'status');
    pilhaToasts.setAttribute('aria-live', 'polite');
    document.body.appendChild(pilhaToasts);
  }
  const el = document.createElement('div');
  el.className = `toast ${tipo}`;
  const ico = { bom: 'ok', critico: 'critico', atencao: 'alerta', info: 'info' }[tipo] || 'info';
  montar(el, html`${icone(ico)}<span>${texto}</span>`);
  pilhaToasts.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

// ---------- Modal ----------

const FOCAVEIS = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function abrirModal({ titulo, corpo, rodape = null, tamanho = '', fechavel = true, aoFechar = null, classe = '' }) {
  const anterior = document.activeElement;
  const veu = document.createElement('div');
  veu.className = 'veu';
  montar(veu, html`
    <div class="modal ${tamanho} ${classe}" role="dialog" aria-modal="true" aria-label="${titulo}">
      <div class="cab">
        <h2>${titulo}</h2>
        ${fechavel ? html`<button type="button" class="btn icone fantasma fechar" data-acao="fechar-modal" aria-label="Fechar">${icone('x')}</button>` : ''}
      </div>
      <div class="corpo">${corpo}</div>
      ${rodape ? html`<div class="rodape">${rodape}</div>` : ''}
    </div>`);
  document.body.appendChild(veu);
  const modal = veu.firstElementChild;
  let aberto = true;

  function fechar(motivo = 'acao') {
    if (!aberto) return;
    aberto = false;
    veu.remove();
    document.removeEventListener('keydown', teclas, true);
    if (anterior && document.contains(anterior)) anterior.focus?.();
    aoFechar?.(motivo);
  }
  function teclas(e) {
    if (!document.contains(veu)) return;
    if (e.key === 'Escape' && fechavel && veu === ultimoVeu()) { e.stopPropagation(); fechar('esc'); }
    if (e.key === 'Tab') prenderFoco(e, modal);
  }
  document.addEventListener('keydown', teclas, true);
  veu.addEventListener('click', (e) => {
    if (e.target.closest('[data-acao="fechar-modal"]')) fechar('botao');
    else if (e.target === veu && fechavel) fechar('fundo');
  });
  // Foco inicial no próximo quadro, sem tirar o foco de um campo que a pessoa já escolheu.
  requestAnimationFrame(() => {
    if (modal.contains(document.activeElement)) return;
    (modal.querySelector('[autofocus]') || modal.querySelector('.corpo ' + FOCAVEIS) || modal.querySelector(FOCAVEIS))?.focus();
  });
  return { el: modal, veu, fechar, atualizarCorpo: (c) => montar(modal.querySelector('.corpo'), c), atualizarRodape: (r) => montar(modal.querySelector('.rodape'), r) };
}

function ultimoVeu() {
  const todos = document.querySelectorAll('.veu');
  return todos[todos.length - 1];
}

function prenderFoco(e, raiz) {
  const lista = [...raiz.querySelectorAll(FOCAVEIS)].filter((x) => x.offsetParent !== null);
  if (!lista.length) return;
  const primeiro = lista[0];
  const ultimo = lista[lista.length - 1];
  if (e.shiftKey && document.activeElement === primeiro) { e.preventDefault(); ultimo.focus(); }
  else if (!e.shiftKey && document.activeElement === ultimo) { e.preventDefault(); primeiro.focus(); }
}

export function confirmar({ titulo, texto, ok = 'Confirmar', perigo = false, detalhe = null }) {
  return new Promise((resolver) => {
    let resposta = false;
    const m = abrirModal({
      titulo,
      corpo: html`<p>${texto}</p>${detalhe ? html`<p class="mudo pequeno">${detalhe}</p>` : ''}`,
      rodape: html`<button type="button" class="btn" data-acao="fechar-modal">Cancelar</button>
        <button type="button" class="btn ${perigo ? 'perigo' : 'primario'}" data-acao="confirmar">${ok}</button>`,
      aoFechar: () => resolver(resposta),
    });
    m.el.querySelector('[data-acao="confirmar"]').addEventListener('click', () => { resposta = true; m.fechar(); });
    // Em ação destrutiva, o Enter não deve confirmar sem querer: o foco começa no Cancelar.
    m.el.querySelector(perigo ? '.rodape [data-acao="fechar-modal"]' : '[data-acao="confirmar"]').focus();
  });
}

// ---------- Gaveta lateral ----------

export function abrirGaveta({ titulo, corpo, larga = false, aoFechar = null, cabExtra = null }) {
  const anterior = document.activeElement;
  const fundo = document.createElement('div');
  fundo.className = 'veu-gaveta';
  const el = document.createElement('aside');
  el.className = `gaveta ${larga ? 'larga' : ''}`;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', titulo);
  montar(el, html`
    <div class="cab"><h2>${titulo}</h2>${cabExtra || ''}<button type="button" class="btn icone fantasma fechar" data-acao="fechar-gaveta" aria-label="Fechar">${icone('x')}</button></div>
    <div class="corpo">${corpo}</div>`);
  document.body.append(fundo, el);
  let aberta = true;
  function fechar() {
    if (!aberta) return;
    aberta = false;
    fundo.remove();
    el.remove();
    document.removeEventListener('keydown', teclas, true);
    if (anterior && document.contains(anterior)) anterior.focus?.();
    aoFechar?.();
  }
  function teclas(e) {
    if (e.key === 'Escape' && !document.querySelector('.veu .modal')) { e.stopPropagation(); fechar(); }
  }
  document.addEventListener('keydown', teclas, true);
  fundo.addEventListener('click', fechar);
  el.addEventListener('click', (e) => { if (e.target.closest('[data-acao="fechar-gaveta"]')) fechar(); });
  requestAnimationFrame(() => { if (!el.contains(document.activeElement)) el.querySelector('.fechar')?.focus(); });
  return { el, fechar, corpo: el.querySelector('.corpo'), atualizar: (c) => montar(el.querySelector('.corpo'), c) };
}

// ---------- Dicas (tooltip) dos gráficos e alternância gráfico/tabela ----------

let dica = null;
let alvoDica = null;

function posicionar(x, y) {
  if (!dica) return;
  const r = dica.getBoundingClientRect();
  let left = x + 14;
  let top = y + 14;
  if (left + r.width > window.innerWidth - 8) left = x - r.width - 14;
  if (top + r.height > window.innerHeight - 8) top = y - r.height - 14;
  dica.style.left = `${Math.max(8, left)}px`;
  dica.style.top = `${Math.max(8, top)}px`;
}

function mostrar(alvo, x, y) {
  if (!dica) {
    dica = document.createElement('div');
    dica.className = 'dica-g';
    dica.setAttribute('role', 'tooltip');
    document.body.appendChild(dica);
  }
  alvoDica = alvo;
  dica.innerHTML = alvo.dataset.dica; // montado com html`` na origem (valores já escapados)
  dica.hidden = false;
  posicionar(x, y);
}

function esconder() {
  alvoDica = null;
  if (dica) dica.hidden = true;
}

export function instalarInteracoes() {
  document.addEventListener('pointerover', (e) => {
    const alvo = e.target.closest?.('[data-dica]');
    if (alvo && alvo !== alvoDica) mostrar(alvo, e.clientX, e.clientY);
  });
  document.addEventListener('pointermove', (e) => { if (alvoDica) posicionar(e.clientX, e.clientY); });
  document.addEventListener('pointerout', (e) => {
    const alvo = e.target.closest?.('[data-dica]');
    if (alvo && !alvo.contains(e.relatedTarget)) esconder();
  });
  document.addEventListener('focusin', (e) => {
    const alvo = e.target.closest?.('[data-dica]');
    if (alvo) {
      const r = alvo.getBoundingClientRect();
      mostrar(alvo, r.left + r.width / 2, r.top + r.height / 2);
    }
  });
  document.addEventListener('focusout', esconder);
  window.addEventListener('scroll', esconder, true);

  // Botão "Tabela" dos gráficos: alterna a visualização do cartão.
  document.addEventListener('click', (e) => {
    const botao = e.target.closest('[data-acao="alternar-tabela"]');
    if (!botao) return;
    const cartao = botao.closest('.cartao');
    const grafico = cartao.querySelector('.vista-grafico');
    const tabela = cartao.querySelector('.vista-tabela');
    const mostrarTabela = tabela.hidden;
    tabela.hidden = !mostrarTabela;
    grafico.hidden = mostrarTabela;
    botao.setAttribute('aria-pressed', String(mostrarTabela));
    botao.lastChild.textContent = mostrarTabela ? ' Gráfico' : ' Tabela';
  });
}

// Conteúdo da dica: título + linhas { nome, valor, cor? }. Volta como texto (para data-dica).
export function textoDica(titulo, linhas) {
  return String(html`<div class="tit">${titulo}</div>${linhas.map((l) => html`<div class="lin">${l.cor ? html`<i class="chave" style="background:${l.cor}"></i>` : ''}<b>${l.valor}</b><span>${l.nome}</span></div>`)}`);
}

// ---------- Indicadores ----------

// melhor: 'maior' | 'menor' | null (neutro)
export function kpi({ rotulo, valor, delta = null, melhor = 'maior', det = null, destaque = false, comparacao = null, id = null }) {
  let classeDelta = '';
  let textoDelta = '—';
  let seta = null;
  if (delta !== null && Number.isFinite(delta)) {
    const sobe = delta > 0.0005;
    const desce = delta < -0.0005;
    seta = sobe ? 'sobe' : desce ? 'desce' : null;
    textoDelta = `${delta > 0 ? '+' : ''}${pct(delta, Math.abs(delta) < 0.1 ? 1 : 0)}`;
    if (melhor && (sobe || desce)) {
      const bom = (sobe && melhor === 'maior') || (desce && melhor === 'menor');
      classeDelta = `${sobe ? 'sobe' : 'desce'}-${bom ? 'bom' : 'ruim'}`;
    }
  }
  return html`<div class="kpi ${destaque ? 'destaque' : ''}" ${id ? html`data-kpi="${id}"` : ''}>
    <span class="rotulo-kpi">${rotulo}</span>
    <span class="valor num">${valor}</span>
    ${comparacao !== false ? html`<span class="delta ${classeDelta}" title="${comparacao ? `Comparado com ${comparacao}` : ''}">${seta ? icone(seta, 'p') : ''}${textoDelta}${comparacao ? html`<span class="fraco" style="font-weight:600"> vs ${comparacao}</span>` : ''}</span>` : ''}
    ${det ? html`<span class="det">${det}</span>` : ''}
  </div>`;
}

// ---------- Pílulas ----------

const CLASSE_ESTADO = { disponivel: 'bom', discando: 'info', chamando: 'info', em_ligacao: 'marca', pos_atendimento: 'atencao', pausado: 'atencao', offline: '' };

export function pilulaEstado(estado, motivo = null) {
  const rotulo = estado === 'chamando' ? 'Chamando' : ESTADOS_OPERADOR[estado] || estado;
  const extra = estado === 'pausado' && motivo ? ` · ${MOTIVO_PAUSA[motivo]?.rotulo || motivo}` : '';
  const pulsa = ['discando', 'chamando', 'em_ligacao'].includes(estado);
  return html`<span class="pilula ${CLASSE_ESTADO[estado] ?? ''} ${pulsa ? 'pulsa' : ''}"><span class="ponto"></span>${rotulo}${extra}</span>`;
}

const CLASSE_STATUS = { novo: 'info', em_tentativa: '', contatado: 'bom', agendado: 'bom', descartado: '', invalido: 'critico', transbordo: 'atencao' };
export function pilulaStatus(status) {
  return html`<span class="pilula ${CLASSE_STATUS[status] ?? ''}">${STATUS_LEAD[status] || status}</span>`;
}

// Fonte do lead (Dashy, Planilha, Avulsa): ícone + texto.
const ICONE_FONTE = { dashy: 'dashy', planilha: 'upload', avulsa: 'fone' };
export function pilulaFonte(fonte) {
  const f = FONTES[fonte] || FONTES.planilha;
  return html`<span class="pilula fonte ${f.classe}" data-fonte="${fonte}">${icone(ICONE_FONTE[fonte] || 'upload', 'p')}${f.rotulo}</span>`;
}

// Estado da bina: sempre ícone + texto (nunca só cor).
const BINA = {
  saudavel: { rotulo: 'Saudável', icone: 'ok' },
  atencao: { rotulo: 'Atenção', icone: 'alerta' },
  critico: { rotulo: 'Crítico', icone: 'critico' },
  amostra: { rotulo: 'Amostra pequena', icone: 'info' },
};
export function estadoBina(status) {
  const b = BINA[status] || BINA.amostra;
  return html`<span class="estado-bina ${status}">${icone(b.icone, 'p')}${b.rotulo}</span>`;
}

export function iniciais(nome) {
  const partes = String(nome || '?').trim().split(/\s+/);
  return ((partes[0]?.[0] || '') + (partes.length > 1 ? partes[partes.length - 1][0] : '')).toUpperCase();
}

export function avatar(nome) {
  return html`<span class="avatar" aria-hidden="true">${iniciais(nome)}</span>`;
}

export function vazio(titulo, texto = '') {
  return html`<div class="vazio">${icone('info', 'g')}<strong>${titulo}</strong>${texto ? html`<span>${texto}</span>` : ''}</div>`;
}

export function aviso(texto, tipo = 'info', acoes = null) {
  const ico = { bom: 'ok', critico: 'critico', atencao: 'alerta', info: 'info' }[tipo] || 'info';
  return html`<div class="aviso ${tipo}">${icone(ico)}<div style="flex:1">${texto}</div>${acoes || ''}</div>`;
}

// Segmentado (grupo de botões exclusivos).
export function segmentado(nome, opcoes, atual, rotulo = '') {
  return html`<div class="segmentado" role="group" aria-label="${rotulo || nome}" data-segmentado="${nome}">${opcoes.map((o) => html`<button type="button" class="${o.valor === atual ? 'ativo' : ''}" data-valor="${o.valor}" aria-pressed="${o.valor === atual}">${o.rotulo}</button>`)}</div>`;
}

export { esc };
