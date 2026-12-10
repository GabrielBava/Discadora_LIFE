// Tarifação, CAC e a decisão "continuar ligando × migrar para mensagem".
// Funções puras: rodam no navegador e, no Marco 3, no webhook do backend.

import { TABULACAO } from '../config.js';
import { arred, dividir, moeda, pct } from '../util.js';

// Segundos cobrados: franquia mínima e depois blocos de incremento (ex.: 30/6).
export function segundosTarifados(segundos, franquia = 30, incremento = 6) {
  if (!segundos || segundos <= 0) return 0;
  if (segundos <= franquia) return franquia;
  return franquia + Math.ceil((segundos - franquia) / incremento) * incremento;
}

// Custo de uma tentativa: tarifa por evento + minutos tarifados da parte atendida.
export function custoChamada(chamada, campanha) {
  let custo = Number(campanha.tarifa_tentativa) || 0;
  if (chamada.retorno === 'caixa_postal') custo += Number(campanha.tarifa_caixa_postal) || 0;
  if (chamada.retorno === 'atendida') custo += Number(campanha.tarifa_atendida) || 0;
  const falado = chamada.atendida_em ? chamada.duracao_seg || 0 : 0;
  custo += (segundosTarifados(falado, campanha.franquia_seg, campanha.incremento_seg) / 60) * (Number(campanha.tarifa_minuto) || 0);
  return arred(custo, 4);
}

export const ehContato = (c) => Boolean(c.atendida_em) && Boolean(TABULACAO[c.tabulacao]?.contato);

// Curva por número da tentativa: chance de contato e custo de cada tentativa.
export function curvaPorTentativa(chamadas, maximo = 8) {
  const pontos = [];
  for (let n = 1; n <= maximo; n++) {
    const daVez = chamadas.filter((c) => (n === maximo ? c.tentativa_n >= n : c.tentativa_n === n));
    const contatos = daVez.filter(ehContato).length;
    const custo = daVez.reduce((s, c) => s + (c.custo || 0), 0);
    pontos.push({
      n,
      rotulo: n === maximo ? `${n}ª+` : `${n}ª`,
      discagens: daVez.length,
      contatos,
      taxa: dividir(contatos, daVez.length),
      custoMedio: dividir(custo, daVez.length),
      custoPorContato: dividir(custo, contatos),
    });
  }
  return pontos;
}

// Mensagem (WhatsApp): custo por resposta = custo da mensagem ÷ taxa de resposta.
export function custoPorRespostaMensagem(campanha) {
  return dividir(Number(campanha.custo_mensagem) || 0, Number(campanha.taxa_resposta_mensagem) || 0);
}

// Para um lead: vale a próxima tentativa ou é hora de migrar para mensagem?
export function recomendacaoLead(lead, campanha, curva) {
  const n = (lead.tentativas || 0) + 1;
  const ponto = curva.find((p) => p.n === n) || curva[curva.length - 1];
  const amostraOk = ponto && ponto.discagens >= 15;
  const taxa = amostraOk ? ponto.taxa || 0 : null;
  const custoProxima = amostraOk && ponto.custoMedio != null ? ponto.custoMedio : Number(campanha.tarifa_tentativa) || 0;
  const custoEsperado = taxa ? custoProxima / taxa : taxa === 0 ? Infinity : null;
  const custoMensagem = custoPorRespostaMensagem(campanha);
  const migrar = custoEsperado !== null && custoMensagem !== null && custoEsperado > custoMensagem;
  let texto;
  if (custoEsperado === null) texto = 'Ainda sem histórico suficiente para esta tentativa.';
  else if (migrar) texto = `A ${n}ª tentativa custa em média ${moeda(custoProxima)} com ${pct(taxa)} de contato: ${moeda(custoEsperado)} por contato, acima de ${moeda(custoMensagem)} por resposta de mensagem.`;
  else texto = `Na ${n}ª tentativa, ${moeda(custoEsperado)} por contato contra ${moeda(custoMensagem)} por resposta de mensagem.`;
  return { n, taxa, custoProxima, custoEsperado, custoMensagem, migrar, texto };
}

// Primeira tentativa em que ligar fica mais caro que mandar mensagem.
export function pontoDeCorte(curva, campanha) {
  const custoMensagem = custoPorRespostaMensagem(campanha);
  const ponto = curva.find((p) => p.discagens >= 15 && (p.taxa === 0 || (p.custoMedio / (p.taxa || 1e-9)) > custoMensagem));
  return { custoMensagem, tentativa: ponto ? ponto.n : null };
}

// CAC: custo de telefonia (e, opcionalmente, horas do SDR) por agendamento.
export function cac({ custoTelefonia, horasLogadas, custoHora, agendamentos }) {
  return {
    telefonia: dividir(custoTelefonia, agendamentos),
    total: dividir(custoTelefonia + (horasLogadas || 0) * (custoHora || 0), agendamentos),
  };
}
