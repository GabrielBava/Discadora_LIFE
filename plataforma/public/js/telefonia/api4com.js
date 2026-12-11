// Integração Api4Com: o que o navegador precisa saber, sem segredo nenhum.
// - mapa hangupCause -> retorno do PABX;
// - leitura dos avisos do webhook (channel-answer / channel-hangup, versão v1.8);
// - respostas de POST /calls e o que fazer em cada uma;
// - cliente das rotas /api da Vercel (Marco 3). O token do usuário fica no backend.

import { GATEWAY_WEBHOOK } from '../config.js';

export const CAUSAS = {
  NORMAL_CLEARING: 'Atendida',
  NO_ANSWER: 'Não atendida',
  USER_BUSY: 'Ocupado',
  UNALLOCATED_NUMBER: 'Número não encontrado',
  NUMBER_CHANGED: 'Caixa postal',
  ORIGINATOR_CANCEL: 'Cancelamento da ligação',
  ALLOTTED_TIMEOUT: 'Tempo expirado',
};

export const CODIGOS_CAUSA = {
  NORMAL_CLEARING: '16', NO_ANSWER: '19', USER_BUSY: '17', UNALLOCATED_NUMBER: '1',
  NUMBER_CHANGED: '22', ORIGINATOR_CANCEL: '487', ALLOTTED_TIMEOUT: '602',
};

// "Uma chamada finalizada com NORMAL_CLEARING e duração zero é enviada como NO_ANSWER."
export function retornoDaCausa(causa, { atendida = false, duracao = 0 } = {}) {
  switch (causa) {
    case 'NORMAL_CLEARING': return atendida || duracao > 0 ? 'atendida' : 'nao_atende';
    case 'NO_ANSWER': return 'nao_atende';
    case 'USER_BUSY': return 'ocupado';
    case 'UNALLOCATED_NUMBER': return 'numero_invalido';
    case 'NUMBER_CHANGED': return 'caixa_postal';
    case 'ORIGINATOR_CANCEL': return 'cancelada';
    case 'ALLOTTED_TIMEOUT': return 'tempo_expirado';
    default: return 'falha';
  }
}

// "2026-10-23 14:02:11" (horário da conta, sem fuso) -> ms no horário local.
// Com fuso explícito ("...Z", "-03:00"), vale o fuso informado.
export function lerDataApi(texto) {
  if (!texto) return null;
  const t = String(texto).trim();
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(t)) return Date.parse(t) || null;
  const m = t.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return Date.parse(t) || null;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
}

export function formatarDataApi(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// Aviso do webhook -> evento de domínio. Ignora avisos de outra integração.
export function interpretarWebhook(aviso) {
  if (!aviso || aviso.metadata?.gateway !== GATEWAY_WEBHOOK) return null;
  const base = { api4comId: aviso.id, callRef: aviso.metadata?.callRef || null };
  if (aviso.eventType === 'channel-answer') {
    return { ...base, tipo: 'atendeu', atendidaEm: lerDataApi(aviso.startedAt) };
  }
  if (aviso.eventType === 'channel-hangup') {
    const atendidaEm = lerDataApi(aviso.answeredAt);
    const duracao = Number(aviso.duration) || 0;
    return {
      ...base,
      tipo: 'desligou',
      iniciadaEm: lerDataApi(aviso.startedAt),
      atendidaEm,
      encerradaEm: lerDataApi(aviso.endedAt),
      duracao,
      causa: aviso.hangupCause || null,
      retorno: retornoDaCausa(aviso.hangupCause, { atendida: Boolean(atendidaEm), duracao }),
      gravacao: aviso.recordUrl || null,
    };
  }
  return null;
}

// POST /calls: o que cada resposta significa para o discador.
export const RESPOSTAS_DISCAR = {
  401: { acao: 'pausar', texto: 'Token Api4Com inválido, removido ou vencido. Peça ao administrador para cadastrar um token novo.' },
  402: { acao: 'pausar', texto: 'O plano do usuário na Api4Com não permite ligar agora. Fale com o administrador da conta.' },
  403: { acao: 'pausar', texto: 'A situação do usuário na Api4Com não permite ligar agora. Fale com o administrador da conta.' },
  404: { acao: 'pausar', texto: 'Ramal não encontrado na Api4Com (EXTENSION_NOT_FOUND). O ramal precisa ser buscado de novo.' },
  422: { acao: 'pular', texto: 'Número ou parâmetro inválido: o lead foi marcado como número inválido.' },
  424: { acao: 'pausar', texto: 'O ramal não está online ou não atendeu (erro 424). Clique em “Ficar online” no cartão Webphone (ou abra a extensão Api4Com, se usar ela).' },
  429: { acao: 'aguardar', texto: 'Limite de 15 ligações por minuto do ramal. Aguardando a janela reabrir.' },
  503: { acao: 'repetir', texto: 'Api4Com indisponível no momento. Nova tentativa em alguns segundos.' },
  0: { acao: 'pausar', texto: 'Sem resposta da Api4Com. A ligação pode ter sido feita, então não repetimos sozinhos.' },
};

export class ErroTelefonia extends Error {
  constructor(status, mensagem, extra = {}) {
    super(mensagem || RESPOSTAS_DISCAR[status]?.texto || `Erro ${status}`);
    this.status = status;
    this.extra = extra;
  }
}

// O cliente das rotas /api do modo produção fica em dados/nuvem.js (criarClienteApi)
// e telefonia/servidor.js.
