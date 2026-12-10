// Métricas do dashboard, saúde de bina, janelas DDD e fechamento.
// Definições em docs/PLANO.md (seção 7). Funções puras sobre listas de registros.

import { ORDEM_RETORNOS, RETORNOS, MOTIVO_PAUSA, TABULACOES } from '../config.js';
import { inicioDoDia, somarDias, DIA, HORA, dividir, data, diaSemana, soma, media, ehDiaUtil, chaveDia } from '../util.js';
import { ehContato, cac } from './custos.js';
import { horaLocalDDD } from './turnos.js';

export const PERIODOS = {
  diario: { rotulo: 'Diário', dias: 1 },
  semanal: { rotulo: 'Semanal', dias: 7 },
  mensal: { rotulo: 'Mensal', dias: 30 },
};

// Dia útil anterior (pula fim de semana).
function diaUtilAnterior(ms) {
  let d = somarDias(inicioDoDia(ms), -1);
  while (!ehDiaUtil(d)) d = somarDias(d, -1);
  return d;
}

// Intervalo do período e o período anterior equivalente (até a mesma hora, se o atual estiver em andamento).
export function intervalo(periodo, referencia, agora) {
  const dias = PERIODOS[periodo]?.dias || 1;
  const ate = somarDias(inicioDoDia(referencia), 1);
  const desde = somarDias(ate, -dias);
  const decorrido = Math.min(ate, Math.max(desde, agora)) - desde;
  const emAndamento = agora < ate;
  const anteriorDesde = dias === 1 ? diaUtilAnterior(desde) : somarDias(desde, -dias);
  const anteriorAte = emAndamento ? anteriorDesde + decorrido : anteriorDesde + (ate - desde);
  const rotuloAnterior = dias === 1
    ? `${diaSemana(anteriorDesde)} ${data(anteriorDesde)}${emAndamento ? ' até a mesma hora' : ''}`
    : `${dias} dias anteriores${emAndamento ? ' (mesmo trecho)' : ''}`;
  return { desde, ate, dias, anteriorDesde, anteriorAte, emAndamento, rotuloAnterior };
}

export function filtrarChamadas(chamadas, { desde, ate, modo, usuarioId } = {}) {
  return chamadas.filter((c) =>
    (desde === undefined || c.iniciada_em >= desde)
    && (ate === undefined || c.iniciada_em < ate)
    && (!modo || modo === 'todos' || c.modo === modo)
    && (!usuarioId || usuarioId === 'todos' || c.usuario_id === usuarioId));
}

export function sobreposicaoSeg(inicio, fim, desde, ate) {
  const a = Math.max(inicio, desde);
  const b = Math.min(fim, ate);
  return b > a ? (b - a) / 1000 : 0;
}

// Indicadores de um recorte de chamadas (+ sessões e pausas do mesmo recorte de pessoas).
export function calcular(chamadas, { pausas = [], sessoes = [], desde = 0, ate = Infinity, agora = Date.now(), custoHora = 0 } = {}) {
  const limite = Math.min(ate, agora);
  const atendidas = chamadas.filter((c) => c.atendida_em);
  const contatos = chamadas.filter(ehContato);
  const comPopup = chamadas.filter((c) => c.popup_aberto_em && c.tabulado_em);
  const agendamentos = chamadas.filter((c) => c.tabulacao === 'agendou').length;
  const custo = soma(chamadas, (c) => c.custo);
  const logado = soma(sessoes, (s) => sobreposicaoSeg(s.iniciada_em, s.encerrada_em ?? limite, desde, limite));
  const pausa = soma(pausas, (p) => sobreposicaoSeg(p.inicio, p.fim ?? limite, desde, limite));
  const quedas = sessoes.filter((s) => ['aba_fechada', 'sem_heartbeat'].includes(s.motivo_fim) && s.encerrada_em >= desde && s.encerrada_em < ate).length
    + pausas.filter((p) => p.motivo === 'queda_conexao' && p.inicio >= desde && p.inicio < ate).length;
  const valorCac = cac({ custoTelefonia: custo, horasLogadas: logado / 3600, custoHora, agendamentos });
  const humanas = chamadas.filter((c) => c.retorno === 'atendida').length;
  return {
    discagens: chamadas.length,
    atendidas: atendidas.length,
    humanas,
    contatos: contatos.length,
    agendamentos,
    caixasPostais: chamadas.filter((c) => c.retorno === 'caixa_postal' || c.caixa_postal).length,
    taxaContato: dividir(contatos.length, chamadas.length),
    taxaAtendimento: dividir(humanas, chamadas.length),
    tempoFalado: soma(atendidas, (c) => c.duracao_seg),
    tma: media(contatos, (c) => c.duracao_seg),
    tmr: media(comPopup, (c) => (c.tabulado_em - c.popup_aberto_em) / 1000),
    posAtendimento: media(comPopup.filter((c) => c.encerrada_em), (c) => (c.tabulado_em - c.encerrada_em) / 1000),
    custo,
    custoPorContato: dividir(custo, contatos.length),
    logado,
    pausa,
    pausaPct: dividir(pausa, logado),
    produtivo: Math.max(0, logado - pausa),
    conversaoContato: dividir(agendamentos, contatos.length),
    conversaoDiscagem: dividir(agendamentos, chamadas.length),
    cacTelefonia: valorCac.telefonia,
    cacTotal: valorCac.total,
    quedas,
    discagensPorHora: dividir(chamadas.length, Math.max(0, logado - pausa) / 3600),
  };
}

// Série temporal por hora (diário) ou por dia (semanal/mensal), separada por modo.
export function serie(chamadas, { desde, ate, granularidade }) {
  const baldes = [];
  if (granularidade === 'hora') {
    for (let h = 7; h <= 20; h++) {
      const inicio = desde + h * HORA;
      baldes.push({ chave: h, rotulo: `${h}h`, inicio, fim: inicio + HORA });
    }
  } else {
    for (let d = desde; d < ate; d = somarDias(d, 1)) {
      baldes.push({ chave: chaveDia(d), rotulo: data(d), dica: `${diaSemana(d)} ${data(d)}`, inicio: d, fim: somarDias(d, 1), util: ehDiaUtil(d) });
    }
  }
  for (const b of baldes) {
    b.preditiva = { discagens: 0, contatos: 0, agendamentos: 0 };
    b.manual = { discagens: 0, contatos: 0, agendamentos: 0 };
  }
  for (const c of chamadas) {
    const b = baldes.find((x) => c.iniciada_em >= x.inicio && c.iniciada_em < x.fim);
    if (!b) continue;
    const alvo = c.modo === 'manual' ? b.manual : b.preditiva;
    alvo.discagens++;
    if (ehContato(c)) alvo.contatos++;
    if (c.tabulacao === 'agendou') alvo.agendamentos++;
  }
  // No semanal/mensal, fins de semana sem ligação saem da série.
  return baldes.filter((b) => granularidade === 'hora' || b.util || b.preditiva.discagens + b.manual.discagens > 0);
}

export function distribuicaoRetornos(chamadas) {
  const total = chamadas.length;
  return ORDEM_RETORNOS
    .map((r) => {
      const qtd = chamadas.filter((c) => (c.caixa_postal ? 'caixa_postal' : c.retorno) === r).length;
      return { codigo: r, rotulo: RETORNOS[r].rotulo, qtd, pct: dividir(qtd, total) };
    })
    .filter((r) => r.qtd > 0)
    .sort((a, b) => b.qtd - a.qtd);
}

export function distribuicaoTabulacoes(chamadas) {
  const tabuladas = chamadas.filter((c) => c.tabulacao);
  return TABULACOES.map((t) => {
    const qtd = tabuladas.filter((c) => c.tabulacao === t.codigo).length;
    return { codigo: t.codigo, rotulo: t.rotulo, qtd, pct: dividir(qtd, tabuladas.length) };
  });
}

export function pausasPorMotivo(pausas, { desde, ate, agora }) {
  const limite = Math.min(ate, agora);
  const mapa = new Map();
  for (const p of pausas) {
    const seg = sobreposicaoSeg(p.inicio, p.fim ?? limite, desde, limite);
    if (seg <= 0) continue;
    const atual = mapa.get(p.motivo) || { codigo: p.motivo, rotulo: MOTIVO_PAUSA[p.motivo]?.rotulo || p.motivo, seg: 0, qtd: 0, automatica: Boolean(MOTIVO_PAUSA[p.motivo]?.sistema) };
    atual.seg += seg;
    atual.qtd++;
    mapa.set(p.motivo, atual);
  }
  return [...mapa.values()].sort((a, b) => b.seg - a.seg);
}

// Uma linha por SDR (usada no dashboard e no fechamento).
export function porUsuario(usuarios, { chamadas, pausas, sessoes, desde, ate, agora, custoHora }) {
  return usuarios.map((u) => {
    const minhas = chamadas.filter((c) => c.usuario_id === u.id);
    const k = calcular(minhas, {
      pausas: pausas.filter((p) => p.usuario_id === u.id),
      sessoes: sessoes.filter((s) => s.usuario_id === u.id),
      desde, ate, agora, custoHora,
    });
    k.preditiva = minhas.filter((c) => c.modo === 'preditiva').length;
    k.manual = minhas.filter((c) => c.modo === 'manual').length;
    return { usuario: u, ...k };
  });
}

// Saúde de Bina: taxa de atendimento humano do ramal no dia recente contra o
// esperado pelos 7 dias anteriores. O esperado é padronizado pelo mesmo mix de
// tentativa (1ª, 2ª, 3ª, 4ª+) e turno, para uma base "cansada" não parecer bina queimada.
const faixaTentativa = (n) => Math.min(4, n || 1);
const chaveMix = (c) => `${faixaTentativa(c.tentativa_n)}|${c.turno || '-'}`;

export function saudeBina(chamadas, usuarios, { agora, alerta }) {
  const hoje = inicioDoDia(agora);
  return usuarios.filter((u) => u.ramal).map((u) => {
    const minhas = chamadas.filter((c) => c.usuario_id === u.id);
    const doDia = (d) => minhas.filter((c) => c.iniciada_em >= d && c.iniciada_em < somarDias(d, 1));
    let diaRecente = hoje;
    let recente = doDia(hoje);
    if (recente.length < alerta.amostra_minima) {
      for (let i = 1; i <= 7; i++) {
        const d = somarDias(hoje, -i);
        const lista = doDia(d);
        if (lista.length >= alerta.amostra_minima) { diaRecente = d; recente = lista; break; }
      }
    }
    const base = minhas.filter((c) => c.iniciada_em >= somarDias(diaRecente, -7) && c.iniciada_em < diaRecente);
    const humana = (c) => c.retorno === 'atendida';
    const taxa = (lista) => dividir(lista.filter(humana).length, lista.length);
    const taxaBase = taxa(base);
    const porMix = new Map();
    for (const c of base) {
      const k = chaveMix(c);
      const m = porMix.get(k) || { n: 0, h: 0 };
      m.n++;
      if (humana(c)) m.h++;
      porMix.set(k, m);
    }
    const esperadas = soma(recente, (c) => {
      const m = porMix.get(chaveMix(c));
      return m && m.n >= 10 ? m.h / m.n : taxaBase || 0;
    });
    const taxaRecente = taxa(recente);
    const taxaEsperada = dividir(esperadas, recente.length);
    const variacao = taxaEsperada && taxaRecente !== null ? (taxaRecente - taxaEsperada) / taxaEsperada : null;
    let status = 'saudavel';
    if (recente.length < alerta.amostra_minima || base.length < alerta.amostra_minima) status = 'amostra';
    else if (variacao <= -alerta.critico) status = 'critico';
    else if (variacao <= -alerta.atencao) status = 'atencao';
    const serie14 = [];
    for (let i = 13; i >= 0; i--) {
      const d = somarDias(hoje, -i);
      const lista = doDia(d);
      if (lista.length) serie14.push({ dia: d, rotulo: data(d), taxa: taxa(lista), discagens: lista.length });
    }
    return {
      usuario: u,
      diaRecente,
      recente: { discagens: recente.length, taxa: taxaRecente, esperada: taxaEsperada },
      base: { discagens: base.length, taxa: taxaBase },
      variacao,
      status,
      serie14,
    };
  });
}

// Mapa DDD × hora local: taxa de contato efetivo.
export function mapaDDD(chamadas, { topN = 10, minimo = 8, horas = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19] } = {}) {
  const porDDD = new Map();
  for (const c of chamadas) {
    const ddd = Number(String(c.telefone).slice(3, 5));
    if (!porDDD.has(ddd)) porDDD.set(ddd, []);
    porDDD.get(ddd).push(c);
  }
  const ddds = [...porDDD.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, topN).map(([ddd]) => ddd);
  const linhas = ddds.map((ddd) => {
    const celulas = horas.map((h) => {
      const lista = porDDD.get(ddd).filter((c) => horaLocalDDD(c.iniciada_em, ddd) === h);
      const contatos = lista.filter(ehContato).length;
      return { hora: h, discagens: lista.length, contatos, taxa: lista.length >= minimo ? contatos / lista.length : null };
    });
    const validas = celulas.filter((x) => x.taxa !== null);
    const melhor = validas.length ? validas.reduce((a, b) => (b.taxa > a.taxa ? b : a)) : null;
    const total = porDDD.get(ddd);
    return { ddd, discagens: total.length, taxa: dividir(total.filter(ehContato).length, total.length), celulas, melhor };
  });
  const taxas = linhas.flatMap((l) => l.celulas.map((x) => x.taxa)).filter((t) => t !== null);
  return { horas, linhas, maximo: taxas.length ? Math.max(...taxas) : 0 };
}

// Fechamento do dia: uma linha por SDR + consolidado (separando preditiva e manual).
export function fechamentoDia(diaMs, { chamadas, pausas, sessoes, usuarios, custoHora, agora }) {
  const desde = inicioDoDia(diaMs);
  const ate = desde + DIA;
  const doDia = filtrarChamadas(chamadas, { desde, ate });
  const linhas = porUsuario(usuarios, { chamadas: doDia, pausas, sessoes, desde, ate, agora, custoHora });
  const consolidado = calcular(doDia, { pausas, sessoes, desde, ate, agora, custoHora });
  consolidado.preditiva = calcular(doDia.filter((c) => c.modo === 'preditiva'), { desde, ate, agora, custoHora });
  consolidado.manual = calcular(doDia.filter((c) => c.modo === 'manual'), { desde, ate, agora, custoHora });
  return { dia: desde, linhas, consolidado };
}

// Variação relativa para os deltas dos indicadores.
export const variacao = (atual, anterior) => (anterior ? (atual - anterior) / anterior : null);
