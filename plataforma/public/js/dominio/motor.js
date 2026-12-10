// Motor de discagem (preditiva 1:1 com zero-wait): elegibilidade, prioridade e
// o novo estado do lead depois de cada tentativa. Mesmas regras de
// public.reservar_proximo_lead() no schema.

import { STATUS_LEAD, TRAVAS, TABULACAO } from '../config.js';
import { hora, MIN, inicioDoDia, arred } from '../util.js';
import { turnoDe, dentroDaJanela, janelaDDD, textoHoraLocal, proximoInicioDeTurno } from './turnos.js';

const ATIVOS = ['novo', 'em_tentativa'];

// Teto de tentativas da campanha. Lead devolvido do transbordo ganha uma nova
// tentativa: vale enquanto a última ligação for anterior à devolução.
export function atingiuTeto(lead, campanha) {
  if (!campanha || (lead.tentativas || 0) < campanha.max_tentativas) return false;
  return !(lead.devolvido_em && (!lead.ultima_tentativa_em || lead.ultima_tentativa_em < lead.devolvido_em));
}

// Contexto do instante: turno e quantas vezes cada lead já foi tentado neste turno hoje.
export function contextoMotor({ agora, config, chamadas = [] }) {
  const turno = turnoDe(agora);
  const tentativasNoTurno = new Map();
  if (turno) {
    const hoje = inicioDoDia(agora);
    for (const c of chamadas) {
      if (c.iniciada_em >= hoje && c.turno === turno.codigo) {
        tentativasNoTurno.set(c.lead_id, (tentativasNoTurno.get(c.lead_id) || 0) + 1);
      }
    }
  }
  return { agora, config, turno, tentativasNoTurno };
}

// Por que este lead não pode ser discado agora (lista vazia = elegível).
export function motivosBloqueio(lead, campanha, ctx) {
  const motivos = [];
  if (!campanha || !campanha.ativa) motivos.push({ codigo: 'campanha', texto: 'Campanha inativa' });
  if (!ATIVOS.includes(lead.status)) motivos.push({ codigo: 'status', texto: `Status: ${STATUS_LEAD[lead.status] || lead.status}` });
  for (const t of lead.travas || []) motivos.push({ codigo: 'trava', texto: TRAVAS[t] || t });
  if (atingiuTeto(lead, campanha)) {
    motivos.push({ codigo: 'teto', texto: `Teto de ${campanha.max_tentativas} tentativas` });
  }
  if (lead.proxima_tentativa_em && lead.proxima_tentativa_em > ctx.agora) {
    motivos.push({ codigo: 'intervalo', texto: `Intervalo mínimo até ${hora(lead.proxima_tentativa_em)}`, ate: lead.proxima_tentativa_em });
  }
  if (!ctx.turno) {
    motivos.push({ codigo: 'fora_turno', texto: 'Fora dos turnos de discagem' });
  } else if (campanha && !campanha.turnos.includes(ctx.turno.codigo)) {
    motivos.push({ codigo: 'turno_campanha', texto: `A campanha não liga no turno ${ctx.turno.rotulo}` });
  } else if (campanha && (ctx.tentativasNoTurno.get(lead.id) || 0) >= campanha.max_por_turno_dia) {
    motivos.push({ codigo: 'turno_usado', texto: `Já tentado neste turno (${ctx.turno.rotulo})` });
  }
  if (!dentroDaJanela(ctx.agora, lead.ddd, ctx.config)) {
    const j = janelaDDD(lead.ddd, ctx.config);
    motivos.push({ codigo: 'janela_ddd', texto: `Fora da janela do DDD ${lead.ddd} (lá são ${textoHoraLocal(ctx.agora, lead.ddd)}; janela ${j.inicio}–${j.fim})` });
  }
  return motivos;
}

// Prioridade: menos tentativas, depois quem espera há mais tempo, depois o mais antigo.
export function compararPrioridade(a, b) {
  return (a.tentativas - b.tentativas)
    || ((a.proxima_tentativa_em || 0) - (b.proxima_tentativa_em || 0))
    || (a.criado_em - b.criado_em);
}

// Fila do SDR: elegíveis em ordem + resumo dos bloqueios.
export function montarFila(leads, campanhasPorId, ctx) {
  const fila = [];
  const bloqueios = new Map();
  let proximoLiberado = null;
  for (const lead of leads) {
    if (!ATIVOS.includes(lead.status)) continue;
    const campanha = campanhasPorId.get(lead.campanha_id);
    const motivos = motivosBloqueio(lead, campanha, ctx);
    if (!motivos.length) {
      fila.push(lead);
      continue;
    }
    const principal = motivos[0];
    bloqueios.set(principal.codigo, (bloqueios.get(principal.codigo) || 0) + 1);
    if (motivos.length === 1 && principal.codigo === 'intervalo') {
      proximoLiberado = proximoLiberado === null ? principal.ate : Math.min(proximoLiberado, principal.ate);
    }
  }
  fila.sort(compararPrioridade);
  const proximoTurno = ctx.turno ? null : proximoInicioDeTurno(ctx.agora);
  return { fila, bloqueios, proximoLiberado, proximoTurno };
}

// Novo estado do lead depois de uma tentativa encerrada e tabulada.
// (O contador de tentativas sobe na discagem, não aqui.)
export function aplicarResultado(lead, chamada, campanha, agora) {
  const contato = Boolean(chamada.atendida_em) && Boolean(TABULACAO[chamada.tabulacao]?.contato);
  const caixaPostal = chamada.retorno === 'caixa_postal' || chamada.caixa_postal;
  const patch = {
    ultimo_retorno: chamada.retorno,
    ultima_tentativa_em: chamada.iniciada_em,
    custo_acumulado: arred((lead.custo_acumulado || 0) + (chamada.custo || 0), 4),
    caixas_postais_seguidas: caixaPostal ? (lead.caixas_postais_seguidas || 0) + 1 : 0,
  };
  if (contato) patch.teve_contato = true;

  switch (chamada.tabulacao) {
    case 'agendou':
      patch.status = 'agendado';
      patch.agendado_para = chamada.agendado_para || null;
      patch.proxima_tentativa_em = null;
      break;
    case 'conversou':
      patch.status = 'contatado';
      patch.proxima_tentativa_em = null;
      break;
    case 'descartar':
      patch.status = 'descartado';
      patch.proxima_tentativa_em = null;
      break;
    default:
      if (chamada.retorno === 'numero_invalido') {
        patch.status = 'invalido';
        patch.travas = [...new Set([...(lead.travas || []), 'numero_invalido'])];
        patch.proxima_tentativa_em = null;
      } else {
        patch.status = ['novo', 'em_tentativa'].includes(lead.status) ? 'em_tentativa' : lead.status;
        patch.proxima_tentativa_em = agora + (campanha.intervalo_min_minutos || 0) * MIN;
      }
  }
  return patch;
}
