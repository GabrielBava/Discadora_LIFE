// Api4Com simulada (Marco 1). Mesma "porta" do cliente real das rotas /api:
// verificarToken, registrarWebphone, verificarExtensao, discar, desligar e
// avisos no formato do webhook v1.8 (channel-answer / channel-hangup).
// O modelo de resultado também gera o histórico da semente de demonstração.

import { DDDS, GATEWAY_WEBHOOK } from '../config.js';
import { emissor, esperar, limitar } from '../util.js';
import { agora, paraReal } from '../relogio.js';
import { horaLocalDDD } from '../dominio/turnos.js';
import { ErroTelefonia, formatarDataApi, CODIGOS_CAUSA } from './api4com.js';

// ---------- Modelo de resultado ----------

const CURVA_HORA = { 7: 0.6, 8: 0.85, 9: 1.05, 10: 1.15, 11: 1.05, 12: 0.7, 13: 0.75, 14: 0.95, 15: 1, 16: 1, 17: 1.1, 18: 1.25, 19: 1.1, 20: 0.8 };
const NORTE_NORDESTE = new Set(['AC', 'AM', 'AP', 'PA', 'RO', 'RR', 'TO', 'AL', 'BA', 'CE', 'MA', 'PB', 'PE', 'PI', 'RN', 'SE']);

function fatorHora(hora, uf) {
  const base = CURVA_HORA[hora] ?? 0.5;
  if (NORTE_NORDESTE.has(uf)) return hora < 12 ? base * 1.2 : hora >= 17 ? base * 0.8 : base;
  return hora >= 17 ? base * 1.1 : base;
}

// ctx: { momento, fatorBina, fatorCampanha }
export function probabilidades(lead, ctx) {
  if (lead._invalido) return { numero_invalido: 1 };
  const hora = horaLocalDDD(ctx.momento, lead.ddd);
  const uf = DDDS[lead.ddd]?.[0];
  const humano = limitar(
    0.2 * fatorHora(hora, uf) * Math.pow(0.85, lead.tentativas || 0)
      * (ctx.fatorBina ?? 1) * (lead._propensao ?? 1) * (ctx.fatorCampanha ?? 1),
    0.01, 0.6);
  const resto = 1 - humano;
  return {
    humano,
    caixa_postal: resto * 0.3,
    ocupado: resto * 0.08,
    tempo_expirado: resto * 0.01,
    nao_atende: resto * 0.61,
  };
}

const TIPOS = ['humano', 'caixa_postal', 'caixa_postal_atendida', 'ocupado', 'nao_atende', 'numero_invalido', 'tempo_expirado'];
export const TIPOS_SIMULADOS = {
  humano: 'Atende (pessoa)',
  caixa_postal_atendida: 'Caixa postal atendida (abre o pop-up)',
  caixa_postal: 'Caixa postal (sem atender)',
  ocupado: 'Ocupado',
  nao_atende: 'Não atende',
  numero_invalido: 'Número não existe',
};

// Sorteia o desfecho e as durações (em segundos simulados).
export function sortearResultado(lead, ctx, rng, campanha, forcado = null) {
  let tipo = forcado && TIPOS.includes(forcado) ? forcado : null;
  if (!tipo) {
    const p = probabilidades(lead, ctx);
    let r = rng();
    tipo = 'nao_atende';
    for (const [k, v] of Object.entries(p)) {
      r -= v;
      if (r <= 0) { tipo = k; break; }
    }
    if (tipo === 'caixa_postal' && rng() < 0.35) tipo = 'caixa_postal_atendida';
  }
  const entre = (a, b) => Math.round(a + rng() * (b - a));
  const toque = {
    humano: entre(4, 18),
    caixa_postal_atendida: entre(8, 22),
    caixa_postal: entre(15, 28),
    ocupado: entre(2, 7),
    numero_invalido: entre(1, 4),
    nao_atende: campanha?.toque_seg || 30,
    tempo_expirado: 60,
  }[tipo];
  let desfecho = null;
  let conversa = 0;
  if (tipo === 'humano') {
    const agenda = 0.22 * (ctx.fatorConversao ?? 1);
    const r = rng();
    if (!forcado && rng() < 0.07) {
      // Atendeu e desligou na hora (ou não era a pessoa): o SDR tabula "Não atendeu".
      desfecho = 'nao_atendeu';
      conversa = entre(2, 8);
    } else {
      desfecho = r < agenda ? 'agendou' : r < agenda + 0.33 ? 'descartar' : 'conversou';
      conversa = { agendou: entre(180, 540), conversou: entre(60, 300), descartar: entre(15, 90) }[desfecho];
    }
  } else if (tipo === 'caixa_postal_atendida') {
    conversa = entre(6, 14);
  }
  return { tipo, toqueSeg: toque, conversaSeg: conversa, desfecho };
}

export const CAUSA_DO_TIPO = {
  caixa_postal: 'NUMBER_CHANGED',
  ocupado: 'USER_BUSY',
  nao_atende: 'NO_ANSWER',
  numero_invalido: 'UNALLOCATED_NUMBER',
  tempo_expirado: 'ALLOTTED_TIMEOUT',
};

// ---------- Simulador ao vivo ----------

export function criarSimulador({ contexto }) {
  const eventos = emissor();
  const ativas = new Map();
  const falhas = { token: false, webphone: false, limite: false, semResposta: false };
  let proximoForcado = null;
  let sequencia = 0;

  function emitir(ch, eventType, causa) {
    const aviso = {
      version: 'v1.8',
      eventType,
      id: ch.id,
      domain: 'simulacao.api4com.com',
      direction: 'outbound',
      caller: ch.caller,
      called: ch.called,
      metadata: { gateway: GATEWAY_WEBHOOK, callRef: ch.callRef },
    };
    if (eventType === 'channel-answer') {
      aviso.startedAt = formatarDataApi(ch.atendidaEm);
    } else {
      const duracao = ch.atendidaEm ? Math.max(0, Math.round((ch.fim - ch.atendidaEm) / 1000)) : 0;
      aviso.startedAt = formatarDataApi(ch.inicio);
      aviso.answeredAt = ch.atendidaEm ? formatarDataApi(ch.atendidaEm) : null;
      aviso.endedAt = formatarDataApi(ch.fim);
      aviso.duration = duracao;
      aviso.hangupCause = causa === 'NORMAL_CLEARING' && !ch.atendidaEm ? 'NO_ANSWER' : causa;
      aviso.hangupCauseCode = CODIGOS_CAUSA[aviso.hangupCause] || '0';
    }
    // webhook -> backend -> Realtime: um pequeno atraso
    setTimeout(() => eventos.emit('aviso', aviso), 60);
  }

  function encerrar(ch, causa) {
    if (!ativas.has(ch.id)) return;
    ativas.delete(ch.id);
    clearTimeout(ch.timer);
    ch.fim = agora();
    emitir(ch, 'channel-hangup', causa);
  }

  function tocou(ch) {
    if (!ativas.has(ch.id)) return;
    if (ch.resultado.tipo === 'humano' || ch.resultado.tipo === 'caixa_postal_atendida') {
      ch.atendidaEm = agora();
      emitir(ch, 'channel-answer');
      const causa = ch.resultado.tipo === 'humano' ? 'NORMAL_CLEARING' : 'NUMBER_CHANGED';
      ch.timer = setTimeout(() => encerrar(ch, causa), paraReal(ch.resultado.conversaSeg * 1000));
    } else {
      encerrar(ch, CAUSA_DO_TIPO[ch.resultado.tipo] || 'NO_ANSWER');
    }
  }

  return {
    nome: 'simulador',
    aoAviso: (fn) => eventos.on('aviso', fn),
    falhas,
    definirFalha(nome, valor) { falhas[nome] = Boolean(valor); },
    forcarProximo(tipo) { proximoForcado = tipo || null; },
    proximoForcado: () => proximoForcado,

    async verificarToken(usuario) {
      await esperar(250);
      if (falhas.token || usuario.token_status === 'invalido') return { ok: false, detalhe: 'GET /users/me respondeu 401: token inválido ou vencido.' };
      if (usuario.token_status !== 'valido') return { ok: false, detalhe: 'Nenhum token cadastrado no servidor para este usuário.' };
      return { ok: true, detalhe: `Token válido no servidor (GET /users/me: ${usuario.nome}).` };
    },

    async registrarWebphone(usuario) {
      await esperar(400);
      if (!usuario.ramal) return { ok: false, detalhe: 'Usuário sem ramal vinculado.' };
      if (falhas.webphone) return { ok: false, detalhe: `O ramal ${usuario.ramal} não registrou (wss na porta 6443 sem resposta).` };
      return { ok: true, detalhe: `Ramal ${usuario.ramal} registrado (WebRTC).` };
    },

    async verificarExtensao() {
      await esperar(300);
      if (falhas.webphone) return { ok: false, detalhe: 'O Webphone Api4Com não está "Você está online".' };
      return { ok: true, detalhe: 'Extensão Webphone Api4Com: "Você está online".' };
    },

    async discar({ usuario, lead, callRef, campanha }) {
      await esperar(150 + Math.random() * 250);
      if (falhas.semResposta) { falhas.semResposta = false; throw new ErroTelefonia(0); }
      if (falhas.token) throw new ErroTelefonia(401);
      if (falhas.webphone) throw new ErroTelefonia(424);
      if (falhas.limite) { falhas.limite = false; throw new ErroTelefonia(429, undefined, { resetSeg: 20 }); }
      const ctx = contexto(usuario, campanha);
      const resultado = sortearResultado(lead, { ...ctx, momento: agora() }, Math.random, campanha, proximoForcado);
      proximoForcado = null;
      const id = `sim-${Date.now().toString(36)}-${++sequencia}`;
      const ch = { id, callRef, called: lead.telefone, caller: usuario.ramal, inicio: agora(), atendidaEm: null, resultado, timer: null };
      ativas.set(id, ch);
      ch.timer = setTimeout(() => tocou(ch), paraReal(resultado.toqueSeg * 1000));
      return { id };
    },

    async desligar(id) {
      await esperar(100);
      const ch = ativas.get(id);
      if (!ch) return;
      encerrar(ch, ch.atendidaEm ? 'NORMAL_CLEARING' : 'ORIGINATOR_CANCEL');
    },

    emAndamento: () => ativas.size,
  };
}
