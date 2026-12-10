// Sessão única por usuário, heartbeat e pausa automática.
// - Login novo (outra aba/dispositivo) encerra a sessão anterior, que é avisada.
// - Heartbeat a cada 15 s; sessão sem sinal por 45 s é encerrada ("pg_cron").
// - Aba fechada: a sessão termina como "aba_fechada" (no Marco 2 via sendBeacon).
// - Conexão caiu: o discador pausa sozinho (pausa automática "queda de conexão").

import { HEARTBEAT } from '../config.js';
import { emissor, uuid } from '../util.js';
import { agora } from '../relogio.js';

const MARCAS = 'dpl:abas-fechadas';

function idDaAba() {
  let id = sessionStorage.getItem('dpl:aba');
  if (!id) {
    id = uuid();
    sessionStorage.setItem('dpl:aba', id);
  }
  return id;
}

// Rotina "de servidor": fecha sessões de abas fechadas e sessões sem heartbeat.
export async function rotinaDeSistema(repo) {
  let marcas = [];
  try { marcas = JSON.parse(localStorage.getItem(MARCAS) || '[]'); } catch { /* ignora */ }
  localStorage.removeItem(MARCAS);
  const fechadas = [];
  for (const m of marcas) {
    const s = await repo.sistema.encerrarSessao(m.sessaoId, 'aba_fechada', m.momento);
    if (s) fechadas.push({ ...m, sessao: s });
  }
  const vencidas = await repo.sistema.fecharSessoesSemHeartbeat(HEARTBEAT.limiteSeg);
  return { fechadas, vencidas };
}

// Outra aba foi fechada: o evento "storage" avisa as demais na hora (sem esperar a rotina).
export function aoFecharOutraAba(fn) {
  window.addEventListener('storage', (e) => { if (e.key === MARCAS && e.newValue) fn(); });
}

export function criarSessao({ repo, usuario }) {
  const eventos = emissor();
  const aba = idDaAba();
  const canal = 'BroadcastChannel' in window ? new BroadcastChannel('dpl-sessao') : null;
  let sessao = null;
  let timer = null;
  let ativa = false;
  let emPlay = () => false;

  function encerradaPorOutra(motivo) {
    if (!ativa) return;
    ativa = false;
    clearInterval(timer);
    eventos.emit('encerrada', { motivo });
  }

  canal?.addEventListener('message', ({ data }) => {
    if (data?.tipo === 'sessao-iniciada' && data.usuarioId === usuario.id && data.sessaoId !== sessao?.id) {
      encerradaPorOutra('outra_aba');
    }
  });

  let batendo = true;

  async function batida() {
    if (!ativa || !sessao || !batendo) return;
    if (!navigator.onLine) return; // sem rede o sinal não chega ao servidor
    const r = await repo.sessoes.heartbeat(sessao.id).catch(() => ({ ativa: true }));
    if (!r.ativa) encerradaPorOutra(r.motivo);
  }

  // Confere (sem mandar sinal) se a sessão ainda está aberta no "servidor".
  async function conferir() {
    if (!ativa || !sessao) return;
    const s = await repo.sessoes.obter(sessao.id).catch(() => sessao);
    if (!s || s.encerrada_em) encerradaPorOutra(s?.motivo_fim || 'encerrada');
  }

  function aoSairDaPagina() {
    if (!ativa || !sessao) return;
    // IndexedDB não garante gravação no fechamento: deixa uma marca síncrona
    // que a próxima abertura processa (no Marco 2: navigator.sendBeacon).
    let marcas = [];
    try { marcas = JSON.parse(localStorage.getItem(MARCAS) || '[]'); } catch { /* ignora */ }
    marcas.push({ sessaoId: sessao.id, usuarioId: usuario.id, momento: agora(), emPlay: emPlay() });
    localStorage.setItem(MARCAS, JSON.stringify(marcas));
  }

  function aoFicarOffline() { eventos.emit('queda', {}); }
  function aoVoltarOnline() { eventos.emit('reconexao', {}); batida(); }

  return {
    aba,
    on: eventos.on,
    get atual() { return sessao; },
    informarPlay(fn) { emPlay = fn; },

    async iniciar() {
      sessao = await repo.sessoes.iniciar(aba);
      ativa = true;
      canal?.postMessage({ tipo: 'sessao-iniciada', usuarioId: usuario.id, sessaoId: sessao.id });
      timer = setInterval(batida, HEARTBEAT.intervaloSeg * 1000);
      window.addEventListener('pagehide', aoSairDaPagina);
      window.addEventListener('offline', aoFicarOffline);
      window.addEventListener('online', aoVoltarOnline);
      return sessao;
    },

    // Sair: encerra a sessão no "servidor".
    async encerrar(motivo = 'logout') {
      ativa = false;
      clearInterval(timer);
      window.removeEventListener('pagehide', aoSairDaPagina);
      window.removeEventListener('offline', aoFicarOffline);
      window.removeEventListener('online', aoVoltarOnline);
      if (sessao) await repo.sessoes.encerrar(sessao.id, motivo).catch(() => {});
    },

    // Para de ouvir sem mexer no servidor (a sessão já foi encerrada por outra aba).
    desligar() {
      ativa = false;
      clearInterval(timer);
      window.removeEventListener('pagehide', aoSairDaPagina);
      window.removeEventListener('offline', aoFicarOffline);
      window.removeEventListener('online', aoVoltarOnline);
    },

    conferir,

    // Gaveta de simulação.
    simularQueda() { aoFicarOffline(); },
    simularHeartbeatParado() { batendo = false; clearInterval(timer); },
    heartbeatParado: () => !batendo,
  };
}
