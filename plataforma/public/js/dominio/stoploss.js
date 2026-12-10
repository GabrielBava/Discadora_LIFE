// Stop-loss: quando parar de ligar e mandar o lead para a fila de mensagens (transbordo).

import { moeda, preencherModelo, primeiroNome, uuid } from '../util.js';
import { recomendacaoLead } from './custos.js';
import { atingiuTeto } from './motor.js';

export const MOTIVOS_TRANSBORDO = {
  custo: 'Teto de custo sem contato',
  caixa_postal: 'Caixas postais seguidas',
  teto_tentativas: 'Teto de tentativas',
  recomendacao: 'Mensagem sai mais barato',
  manual: 'Enviado pelo SDR',
};

// Devolve a regra que disparou (ou null). Só vale para lead ainda em discagem e sem contato.
export function avaliarStopLoss(lead, campanha, { curva } = {}) {
  if (lead.teve_contato || !['novo', 'em_tentativa'].includes(lead.status)) return null;
  if ((lead.travas || []).length) return null;
  const teto = Number(campanha.sl_custo_max_sem_contato) || 0;
  if (teto > 0 && lead.custo_acumulado >= teto) {
    return { motivo: 'custo', texto: `Custo acumulado de ${moeda(lead.custo_acumulado)} atingiu o teto de ${moeda(teto)} sem contato.` };
  }
  const maxCaixa = Number(campanha.sl_max_caixa_postal_seguidas) || 0;
  if (maxCaixa > 0 && lead.caixas_postais_seguidas >= maxCaixa) {
    return { motivo: 'caixa_postal', texto: `${lead.caixas_postais_seguidas} caixas postais seguidas.` };
  }
  if (atingiuTeto(lead, campanha)) {
    return { motivo: 'teto_tentativas', texto: `${lead.tentativas} tentativas sem contato (teto da campanha).` };
  }
  if (campanha.sl_usar_recomendacao && curva) {
    const r = recomendacaoLead(lead, campanha, curva);
    if (r.migrar) return { motivo: 'recomendacao', texto: r.texto };
  }
  return null;
}

export function criarItemTransbordo({ lead, campanha, regra, sdrNome, agora }) {
  return {
    id: uuid(),
    lead_id: lead.id,
    campanha_id: campanha.id,
    dono_id: lead.dono_id,
    motivo: regra.motivo,
    detalhe: regra.texto,
    custo_no_momento: lead.custo_acumulado,
    tentativas: lead.tentativas,
    mensagem: preencherModelo(campanha.mensagem_transbordo, {
      primeiro_nome: primeiroNome(lead.nome),
      nome: lead.nome,
      sdr: primeiroNome(sdrNome),
      campanha: campanha.nome,
      origem: lead.origem,
    }),
    status: 'pendente',
    criado_em: agora,
    tratado_em: null,
    tratado_por: null,
  };
}
