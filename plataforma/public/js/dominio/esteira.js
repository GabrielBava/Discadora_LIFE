// Esteira do lead: linha do tempo com ligações (data, hora, turno, operador,
// modo, retorno do PABX, tabulação, observação, custo) e demais eventos.

import { RETORNOS, TABULACAO, TURNO } from '../config.js';

export function montarEsteira({ chamadas = [], eventos = [], nomes = new Map() }) {
  const itens = [];
  for (const c of chamadas) {
    itens.push({
      tipo: 'ligacao',
      momento: c.iniciada_em,
      chamadaId: c.id,
      operador: nomes.get(c.usuario_id) || '—',
      turno: TURNO[c.turno]?.rotulo || 'Fora do turno',
      modo: c.modo === 'manual' ? 'Manual' : 'Preditiva',
      tentativa: c.tentativa_n,
      retorno: c.retorno ? RETORNOS[c.retorno]?.rotulo || c.retorno : 'Em andamento',
      causa: c.hangup_cause || null,
      caixaPostal: c.caixa_postal,
      duracao: c.atendida_em ? c.duracao_seg : null,
      custo: c.custo || 0,
      tabulacao: c.tabulacao ? TABULACAO[c.tabulacao]?.rotulo : null,
      tabulacaoCodigo: c.tabulacao,
      porSistema: c.tabulado_por === 'sistema',
      observacao: c.observacao || null,
      agendadoPara: c.agendado_para || null,
    });
  }
  for (const e of eventos) {
    itens.push({
      tipo: 'evento',
      subtipo: e.tipo,
      momento: e.criado_em,
      operador: e.usuario_id ? nomes.get(e.usuario_id) || '—' : 'Sistema',
      descricao: e.descricao,
    });
  }
  // Mais recente primeiro.
  return itens.sort((a, b) => b.momento - a.momento);
}
