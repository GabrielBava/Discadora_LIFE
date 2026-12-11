// Telefonia do modo produção. Tudo passa pela rota /api/telefonia, que usa o
// token Api4Com do próprio usuário (guardado cifrado no servidor, nunca no
// navegador). O que acontece na ligação chega pelas linhas de "chamadas" do
// espelho: o webhook da Api4Com grava no banco e o Realtime traz para a tela.

import { emissor, MIN } from '../util.js';
import { criarWebphone } from './webphone.js';

const VALIDADE_SAUDE = 10 * MIN;
const RITMO_OBSERVAR = 2000;          // sem Realtime: relê a ligação em andamento a cada 2 s
const LIMITE_OBSERVAR = 3 * 60 * MIN; // depois disso a conferência periódica cuida

export function criarTelefoniaServidor({ api, espelho, usuarioId }) {
  const eventos = emissor();
  const webphone = criarWebphone({ api }); // webphone interno (JsSIP); a extensão Api4Com fica de contingência
  let ultimaSaude = null; // { em, r }

  // Ligações em andamento desta pessoa. Com o Realtime no ar o atendimento e o
  // fim chegam na hora; se ele cair (ou não estiver ligado no projeto), cada
  // ligação aberta é relida por id a cada 2 s, para o pop-up abrir no atendimento.
  const observadas = new Map(); // id -> desde
  let timerObservar = null;
  let conferindo = false;
  const terminou = (c) => Boolean(c && (c.encerrada_em || c.tabulado_em));

  function observar(id) {
    if (!id || observadas.has(id) || terminou(espelho.obter('chamadas', id))) return;
    observadas.set(id, Date.now());
    if (!timerObservar) timerObservar = setInterval(conferirObservadas, RITMO_OBSERVAR);
  }

  async function conferirObservadas() {
    for (const [id, desde] of observadas) {
      if (terminou(espelho.obter('chamadas', id)) || Date.now() - desde > LIMITE_OBSERVAR) observadas.delete(id);
    }
    if (!observadas.size) {
      clearInterval(timerObservar);
      timerObservar = null;
      return;
    }
    if (conferindo || espelho.statusRealtime?.() === 'SUBSCRIBED') return;
    conferindo = true;
    try {
      await Promise.all([...observadas.keys()].map(async (id) => {
        const linha = await espelho.buscarLinha('chamadas', id);
        if (linha === null) observadas.delete(id); // a ligação foi desfeita no servidor
      }));
    } finally {
      conferindo = false;
    }
  }

  espelho.aoLinha('chamadas', ({ linha }) => {
    if (linha.usuario_id !== usuarioId) return;
    if (!terminou(linha)) observar(linha.id);
    eventos.emit('chamada', linha);
  });
  espelho.aoRemover?.('chamadas', (id) => {
    observadas.delete(id);
    eventos.emit('removida', id);
  });

  // Linhas devolvidas pelo servidor entram no espelho na hora (sem esperar o Realtime).
  function aplicar(r) {
    if (r?.chamada) espelho.aplicar('chamadas', [r.chamada]);
    if (r?.lead) espelho.aplicar('leads', [r.lead]);
    if (r?.transbordo) espelho.aplicar('transbordo', [r.transbordo]);
    return r;
  }
  const chamada = (id) => espelho.obter('chamadas', id);

  async function saude({ forcar = false } = {}) {
    if (!forcar && ultimaSaude?.r.ok && Date.now() - ultimaSaude.em < VALIDADE_SAUDE) return ultimaSaude.r;
    const itens = await api.telefonia({ acao: 'saude' });
    const ok = Boolean(itens.token?.ok && itens.ramal?.ok && itens.webhook?.ok);
    const detalhe = [itens.token?.texto, itens.ramal?.ok ? itens.ramal.texto : `Ramal: ${itens.ramal?.texto || '—'}`, itens.webhook?.ok ? itens.webhook.texto : `Webhook: ${itens.webhook?.texto || '—'}`]
      .filter(Boolean).join(' ');
    const r = { ok, detalhe, itens, semToken: !itens.token?.ok };
    ultimaSaude = { em: Date.now(), r };
    return r;
  }

  return {
    servidor: true,
    soExtensao: false,
    webphone,
    aoChamada: (fn) => eventos.on('chamada', fn),
    aoRemovida: (fn) => eventos.on('removida', fn),
    aoAviso: () => () => {},
    chamada,

    async discar({ chamadaId, leadId, modo }) {
      try {
        const r = aplicar(await api.telefonia({ acao: 'discar', chamadaId, leadId, modo }));
        observar(r.chamada.id);
        return { chamada: chamada(r.chamada.id) };
      } catch (erro) {
        if (erro.dados?.chamada) {
          erro.chamada = espelho.aplicar('chamadas', [erro.dados.chamada])[0];
          observar(erro.dados.chamada.id); // sem resposta da Api4Com: a ligação pode ter saído
        }
        throw erro;
      }
    },

    desligar: (chamadaId) => api.telefonia({ acao: 'desligar', chamadaId }),

    async tabular(dados) {
      const r = aplicar(await api.telefonia({ acao: 'tabular', ...dados }));
      return {
        chamada: chamada(r.chamada.id),
        lead: r.lead ? espelho.obter('leads', r.lead.id) : null,
        transbordo: r.transbordo ? espelho.obter('transbordo', r.transbordo.id) : null,
        ja_tabulada: Boolean(r.ja_tabulada),
      };
    },

    // Fecha ligações que ficaram abertas (aviso perdido, página recarregada).
    async conferir() {
      const r = await api.telefonia({ acao: 'conferir' });
      if (r.desfeitas?.length) espelho.remover('chamadas', r.desfeitas, { remoto: true });
      espelho.aplicar('chamadas', [...(r.abertas || []), ...(r.pendentes || [])]);
      for (const c of r.abertas || []) observar(c.id);
      return r;
    },

    recarregarLead: (id) => espelho.buscarLinha('leads', id),

    // Item de transbordo criado pela tabulação automática (stop-loss), se já chegou.
    transbordoPendente(leadId, desde) {
      return espelho.todos('transbordo').find((t) => t.lead_id === leadId && t.status === 'pendente' && t.criado_em >= (desde || 0) - MIN) || null;
    },

    // Health check: token, ramal e webhook conferidos no servidor.
    saude,
    async verificarToken() {
      try {
        return await saude();
      } catch (e) {
        return { ok: false, detalhe: e.message || 'Não foi possível consultar o servidor.' };
      }
    },
    invalidarToken() { ultimaSaude = null; },
    async verificarExtensao() {
      return { ok: true, detalhe: 'Deixe a extensão Webphone Api4Com aberta em uma única janela do Chrome, mostrando “Você está online”.' };
    },
    // Webphone interno: busca os dados do ramal no servidor e registra (SIP/WebSocket).
    registrarWebphone: () => webphone.conectar(),
    encerrar() { webphone.parar(true); },
  };
}
