// Painel da ligação do webphone interno. Fica por cima do pop-up do lead (o
// "discador ao lado"): quem está na linha, tempo, volume e os controles do
// webphone da Api4Com (mudo, espera, transferir, teclado e desligar).
// Produção: controla a sessão SIP do JsSIP (telefonia/webphone.js).
// Simulação: acompanha a ligação simulada e os botões só mudam o visual.

import { html, montar, telefone, duracao } from '../util.js';
import { agora } from '../relogio.js';
import { icone } from './icones.js';
import { toast, iniciais } from './componentes.js';

const TECLAS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];

// Webphone de mentira para o modo simulação (mesmos métodos do real).
function webphoneSimulado() {
  const ouvintes = new Set();
  const st = { mudo: false, espera: false, volume: 1 };
  const avisar = () => ouvintes.forEach((fn) => fn());
  return {
    simulado: true,
    retrato: () => ({ estado: 'online', volume: st.volume, chamada: null, ...st }),
    estadoSim: st,
    aoMudar: (fn) => { ouvintes.add(fn); return () => ouvintes.delete(fn); },
    aoTocar: () => () => {},
    aoFim: () => () => {},
    mutar(v) { st.mudo = v; avisar(); },
    espera(v) { st.espera = v; avisar(); },
    teclar() {},
    transferir() { return true; },
    desligar() {},
    atender() {},
    definirVolume(v) { st.volume = v; avisar(); },
    reiniciar() { st.mudo = false; st.espera = false; },
  };
}

export function montarPainelWebphone(ctx) {
  const { discador } = ctx;
  if (!discador) return null;
  const fone = ctx.telefonia?.webphone || webphoneSimulado();
  const raiz = document.createElement('section');
  raiz.id = 'webphone-chamada';
  raiz.className = 'wp-chamada';
  raiz.setAttribute('aria-label', 'Webphone: ligação em andamento');
  raiz.hidden = true;
  document.body.appendChild(raiz);

  let painel = null; // null | 'teclado' | 'transferir'
  let digitado = '';
  let minimizado = false;
  let ultimaChave = '';

  // Simulação: só no modo "webphone da Discadora". Produção: sempre que o
  // ramal estiver numa ligação (no modo extensão ele nem fica conectado).
  const embutido = () => (fone.simulado ? ctx.usuario.modo_webphone !== 'extensao' : true);
  const marcarCorpo = () => document.body.classList.toggle('com-webphone', !raiz.hidden && !minimizado);
  const ligacaoDiscador = () => {
    const e = discador.estado();
    return ['discando', 'chamando', 'em_ligacao'].includes(e.estado) ? e : null;
  };

  // O que mostrar agora (ou null para esconder).
  function situacao() {
    if (!embutido()) return null;
    const e = ligacaoDiscador();
    if (fone.simulado) {
      if (!e) return null;
      const st = fone.estadoSim;
      return {
        titulo: st.espera ? 'Em espera' : e.estado === 'em_ligacao' ? 'Em chamada' : 'Chamando',
        nome: e.chamada?.lead?.nome || 'Discagem',
        numero: e.chamada?.lead?.telefone ? telefone(e.chamada.lead.telefone) : '',
        desde: e.estado === 'em_ligacao' ? e.chamada.registro.atendida_em : e.chamada?.registro?.iniciada_em,
        atendida: e.estado === 'em_ligacao',
        tocando: false,
        etiqueta: e.modo === 'preditiva' ? 'Preditiva' : 'Discagem manual',
        mudo: st.mudo, espera: st.espera, volume: st.volume,
      };
    }
    const r = fone.retrato();
    const c = r.chamada;
    if (!c) return null;
    const emLigacao = e?.estado === 'em_ligacao';
    const daDiscadora = Boolean(e && c.integrada);
    return {
      titulo: c.tocando ? 'Chamada recebida' : c.espera ? 'Em espera' : (daDiscadora ? (emLigacao ? 'Em chamada' : 'Chamando') : (c.atendida ? 'Em chamada' : 'Conectando')),
      nome: daDiscadora ? (e.chamada?.lead?.nome || 'Discagem') : (c.nome || 'Chamada recebida'),
      numero: daDiscadora && e.chamada?.lead?.telefone ? telefone(e.chamada.lead.telefone) : (c.numero || ''),
      desde: daDiscadora ? (emLigacao ? e.chamada.registro.atendida_em : e.chamada.registro.iniciada_em) : c.inicio,
      atendida: c.atendida && (!daDiscadora || emLigacao),
      tocando: c.tocando,
      etiqueta: daDiscadora ? (e.modo === 'preditiva' ? 'Preditiva' : 'Discagem manual') : 'Chamada recebida',
      mudo: c.mudo, espera: c.espera, volume: r.volume,
    };
  }

  function relogio(s) {
    return s.desde ? duracao(Math.max(0, (agora() - s.desde) / 1000)) : '0:00';
  }

  function render() {
    const s = situacao();
    if (!s) {
      if (!raiz.hidden) {
        raiz.hidden = true;
        painel = null;
        digitado = '';
        fone.reiniciar?.();
        marcarCorpo();
      }
      ultimaChave = '';
      return;
    }
    const chave = JSON.stringify({ ...s, desde: undefined, painel, digitado, minimizado });
    raiz.hidden = false;
    if (chave === ultimaChave) return atualizarTempo(s);
    ultimaChave = chave;
    raiz.classList.toggle('minimizado', minimizado);
    marcarCorpo();
    if (minimizado) {
      montar(raiz, html`
        <button type="button" class="wp-pilula" data-wp="expandir" title="Abrir o webphone">
          <span class="wp-ponto ${s.atendida ? 'ativo' : ''}"></span><strong>${s.titulo}</strong>
          <span class="num" data-wp-tempo>${relogio(s)}</span>
        </button>
        <button type="button" class="wp-desligar p" data-wp="desligar" aria-label="Desligar">${icone('desligar')}</button>`);
      return;
    }
    montar(raiz, html`
      <header class="wp-topo">
        <span>${s.titulo}</span>
        <button type="button" class="wp-icone" data-wp="minimizar" aria-label="Minimizar o webphone" title="Minimizar">${icone('baixo', 'p')}</button>
      </header>
      <div class="wp-quem">
        <span class="wp-avatar" aria-hidden="true">${iniciais(s.nome)}</span>
        <strong class="wp-nome">${s.nome}</strong>
        ${s.numero ? html`<span class="wp-numero">${s.numero}</span>` : ''}
        <span class="wp-tempo ${s.atendida ? 'ativo' : ''}"><i></i><span class="num" data-wp-tempo>${relogio(s)}</span></span>
        <span class="wp-etiqueta">${s.etiqueta}</span>
      </div>
      ${s.tocando
        ? html`<div class="wp-tocando">
            <button type="button" class="wp-acao recusar" data-wp="desligar">${icone('desligar')}<span>Recusar</span></button>
            <button type="button" class="wp-acao atender" data-wp="atender">${icone('fone')}<span>Atender</span></button>
          </div>`
        : html`
          <label class="wp-volume">${icone('volume', 'p')}<input type="range" min="0" max="100" step="5" value="${Math.round(s.volume * 100)}" data-wp-volume aria-label="Volume"><span class="num">${Math.round(s.volume * 100)}%</span></label>
          <div class="wp-botoes">
            <button type="button" class="wp-botao ${s.mudo ? 'ligado' : ''}" data-wp="mudo" aria-pressed="${s.mudo}">${icone(s.mudo ? 'microfoneMudo' : 'microfone')}<span>${s.mudo ? 'Sem mudo' : 'Mudo'}</span></button>
            <button type="button" class="wp-botao ${s.espera ? 'ligado' : ''}" data-wp="espera" aria-pressed="${s.espera}" ${s.atendida ? '' : 'disabled'}>${icone(s.espera ? 'play' : 'pausa')}<span>${s.espera ? 'Retomar' : 'Espera'}</span></button>
            <button type="button" class="wp-botao ${painel === 'transferir' ? 'ligado' : ''}" data-wp="painel-transferir" ${s.atendida ? '' : 'disabled'}>${icone('transferir')}<span>Transferir</span></button>
            <button type="button" class="wp-botao ${painel === 'teclado' ? 'ligado' : ''}" data-wp="painel-teclado" ${s.atendida ? '' : 'disabled'}>${icone('teclado')}<span>Teclado</span></button>
          </div>
          ${painel === 'teclado' ? html`
            <div class="wp-teclado">
              <output class="wp-digitado num" aria-live="polite">${digitado || 'Teclas enviadas na ligação'}</output>
              <div class="wp-teclas">${TECLAS.map((t) => html`<button type="button" class="wp-tecla" data-wp-tecla="${t}">${t}</button>`)}</div>
            </div>` : ''}
          ${painel === 'transferir' ? html`
            <form class="wp-transferir" data-wp-form="transferir">
              <label class="rotulo">Transferir para (ramal ou número)
                <input class="campo" name="destino" inputmode="tel" maxlength="20" autocomplete="off" placeholder="ex.: 1205" value="${digitado}">
              </label>
              <button type="submit" class="btn p primario">${icone('transferir', 'p')} Transferir</button>
            </form>` : ''}
          <button type="button" class="wp-desligar" data-wp="desligar" aria-label="Desligar">${icone('desligar')}</button>`}`);
  }

  function atualizarTempo(s) {
    const alvo = raiz.querySelector('[data-wp-tempo]');
    if (alvo) alvo.textContent = relogio(s);
  }

  async function desligar() {
    const e = ligacaoDiscador();
    const temWebphone = Boolean(fone.retrato().chamada);
    // Sem o id da Api4Com ainda, desligar o ramal já cancela a ligação.
    if (e && (fone.simulado || e.chamada?.registro?.api4com_id || !temWebphone)) {
      try {
        await discador.desligar();
      } catch (err) {
        if (!temWebphone) toast(err.message || 'Não foi possível desligar pela Api4Com.', 'atencao');
      }
    }
    // Garante o fim no webphone (a Api4Com normalmente já encerra o ramal).
    if (!fone.simulado) setTimeout(() => { if (fone.retrato().chamada) fone.desligar(); }, e && temWebphone && e.chamada?.registro?.api4com_id ? 1500 : 0);
  }

  raiz.addEventListener('click', (ev) => {
    const tecla = ev.target.closest('[data-wp-tecla]');
    if (tecla) {
      fone.teclar(tecla.dataset.wpTecla);
      digitado = (digitado + tecla.dataset.wpTecla).slice(-20);
      render();
      return;
    }
    const b = ev.target.closest('[data-wp]');
    if (!b) return;
    const s = situacao();
    switch (b.dataset.wp) {
      case 'desligar': desligar(); break;
      case 'atender': fone.atender(); break;
      case 'mudo': fone.mutar(!s?.mudo); break;
      case 'espera': fone.espera(!s?.espera); break;
      case 'painel-teclado': painel = painel === 'teclado' ? null : 'teclado'; digitado = ''; break;
      case 'painel-transferir': painel = painel === 'transferir' ? null : 'transferir'; digitado = ''; break;
      case 'minimizar': minimizado = true; break;
      case 'expandir': minimizado = false; break;
      default: return;
    }
    render();
  });
  raiz.addEventListener('input', (ev) => {
    if (ev.target.matches('[data-wp-volume]')) {
      const v = Number(ev.target.value) / 100;
      fone.definirVolume(v);
      const rotulo = ev.target.nextElementSibling;
      if (rotulo) rotulo.textContent = `${Math.round(v * 100)}%`;
    }
  });
  raiz.addEventListener('submit', (ev) => {
    if (!ev.target.matches('[data-wp-form="transferir"]')) return;
    ev.preventDefault();
    const destino = ev.target.destino.value.trim();
    if (!/^[0-9+*#]{2,20}$/.test(destino.replace(/[\s().-]/g, ''))) {
      toast('Digite o ramal ou o número com DDD.', 'atencao');
      return;
    }
    if (fone.transferir(destino)) {
      toast(`Transferindo para ${destino}…`, 'info');
      painel = null;
      render();
    }
  });

  fone.aoMudar(() => render());
  fone.aoFim((r) => { if (r?.texto && !ligacaoDiscador()) toast(`Webphone: ${r.texto}`, 'info'); });
  fone.aoTocar(() => toast('Chamada recebida no webphone.', 'info'));
  discador.on('mudou', () => render());
  const timer = setInterval(() => { if (!raiz.hidden) render(); }, 1000);
  render();
  return { atualizar: render, destruir() { clearInterval(timer); raiz.remove(); } };
}
