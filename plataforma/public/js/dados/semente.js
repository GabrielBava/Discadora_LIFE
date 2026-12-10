// Dados de demonstração determinísticos (nomes e telefones fictícios).
// Gera ~30 dias de operação para o dashboard, a saúde de bina, as janelas DDD,
// o transbordo e o fechamento. A mesma semente gera sempre os mesmos dados.

import { CAMPANHA_PADRAO, CONFIG_PADRAO } from '../config.js';
import { prng, inicioDoDia, somarDias, ehDiaUtil, emHorario, MIN, SEG, hashTexto, chaveDia } from '../util.js';
import { turnoDe } from '../dominio/turnos.js';
import { custoChamada } from '../dominio/custos.js';
import { aplicarResultado, atingiuTeto } from '../dominio/motor.js';
import { avaliarStopLoss, criarItemTransbordo } from '../dominio/stoploss.js';
import { fechamentoDia } from '../dominio/metricas.js';
import { sortearResultado, CAUSA_DO_TIPO } from '../telefonia/simulador.js';

export const VERSAO_SEMENTE = 5;

const NOMES = ['Ana', 'Beatriz', 'Bruna', 'Camila', 'Carolina', 'Daniela', 'Eduarda', 'Fernanda', 'Gabriela', 'Helena', 'Isabela', 'Juliana', 'Larissa', 'Leticia', 'Luana', 'Mariana', 'Natália', 'Patrícia', 'Rafaela', 'Renata', 'Sabrina', 'Tatiane', 'Vanessa', 'Alexandre', 'André', 'Bruno', 'Carlos', 'Daniel', 'Diego', 'Eduardo', 'Felipe', 'Gustavo', 'Henrique', 'Igor', 'João', 'José', 'Lucas', 'Marcelo', 'Mateus', 'Paulo', 'Pedro', 'Rafael', 'Ricardo', 'Rodrigo', 'Thiago', 'Vinícius'];
const SOBRENOMES = ['Almeida', 'Alves', 'Barbosa', 'Cardoso', 'Carvalho', 'Castro', 'Costa', 'Dias', 'Ferreira', 'Freitas', 'Gomes', 'Lima', 'Lopes', 'Machado', 'Martins', 'Melo', 'Mendes', 'Moreira', 'Nascimento', 'Oliveira', 'Pereira', 'Ribeiro', 'Rocha', 'Santos', 'Silva', 'Souza', 'Teixeira', 'Vieira'];
const PESO_DDD = [[11, 26], [21, 9], [31, 7], [41, 5], [51, 5], [61, 5], [71, 4], [81, 4], [85, 4], [19, 4], [27, 3], [48, 3], [62, 3], [13, 2], [92, 2], [91, 2], [98, 2], [65, 1], [67, 1], [68, 1], [84, 1], [83, 1]];
const ORIGENS = [['Site', 4], ['Facebook Ads', 3], ['Google Ads', 2], ['Indicação', 1], ['Evento', 1]];

const SEM_ACENTO = (t) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

export function gerarSemente(agoraMs) {
  const rng = prng(20261210);
  const hoje = inicioDoDia(agoraMs);
  const criado = somarDias(hoje, -45);

  // ---------- usuários ----------
  const u = (id, nome, email, papel, extra = {}) => ({
    id, nome, email, papel, status: 'ativo', ramal: null, bina: null, modo_webphone: 'embutido', token_status: 'valido', criado_em: criado, ...extra,
  });
  const usuarios = [
    u('u-admin', 'Admin Life', 'admin@life.demo', 'admin', { ramal: '1010', bina: '+551140040001' }),
    u('u-ana', 'Ana Souza', 'ana@life.demo', 'sdr', { ramal: '1012', bina: '+551140040012', _conversao: 1, _ritmo: 1, _entrada: '07:52', _saida: '17:40' }),
    u('u-bruno', 'Bruno Lima', 'bruno@life.demo', 'sdr', { ramal: '1013', bina: '+551140040013', _conversao: 0.85, _ritmo: 1.15, _entrada: '07:52', _saida: '17:40' }),
    u('u-carla', 'Carla Mendes', 'carla@life.demo', 'sdr', { ramal: '1014', bina: '+551140040014', _conversao: 1.3, _ritmo: 0.9, _entrada: '09:40', _saida: '19:15' }),
    u('u-diego', 'Diego Rocha', 'diego@life.demo', 'sdr', { ramal: '1015', bina: '+551140040015', _conversao: 1, _ritmo: 1, _binaRuimDesde: null, _entrada: '08:20', _saida: '18:30' }),
    u('u-elisa', 'Elisa Prado', 'elisa@life.demo', 'sdr', { status: 'inativo', ramal: '1016', bina: '+551140040016', token_status: 'ausente' }),
  ];
  const sdrs = usuarios.filter((x) => x.papel === 'sdr' && x.status === 'ativo');

  // Bina do Diego "queimada" nos 2 últimos dias úteis (alerta na Saúde de Bina).
  let d2 = hoje;
  let uteis = 0;
  while (uteis < 2) { d2 = somarDias(d2, -1); if (ehDiaUtil(d2)) uteis++; }
  usuarios.find((x) => x.id === 'u-diego')._binaRuimDesde = ehDiaUtil(hoje) ? somarDias(d2, 1) : d2;

  // ---------- campanhas ----------
  const campanhas = [
    { ...CAMPANHA_PADRAO, id: 'c-site', nome: 'Inbound Site', _fator: 1.2, _conversao: 1,
      script: 'Oi, {primeiro_nome}! Aqui é {sdr}, do Grupo Life. Você deixou seu contato no nosso site e eu queria entender o que você está buscando. Tem dois minutinhos?' },
    { ...CAMPANHA_PADRAO, id: 'c-indicacao', nome: 'Indicações', _fator: 1.4, _conversao: 1.3,
      script: 'Oi, {primeiro_nome}, tudo bem? Aqui é {sdr}, do Grupo Life. Um cliente nosso indicou você e pediu para eu te ligar. Posso te contar rapidinho por quê?' },
    { ...CAMPANHA_PADRAO, id: 'c-reativacao', nome: 'Reativação de Base', _fator: 0.6, _conversao: 0.6, max_tentativas: 4,
      sl_custo_max_sem_contato: 1.8, sl_usar_recomendacao: true,
      script: 'Oi, {primeiro_nome}! Aqui é {sdr}, do Grupo Life. Você falou com a gente há um tempo sobre {campanha}. Ainda faz sentido conversarmos?' },
  ];
  for (const c of campanhas) { c.criado_em = criado; c.atualizado_em = criado; }
  const campPorId = new Map(campanhas.map((c) => [c.id, c]));

  // ---------- bases e leads ----------
  const bases = [];
  const leads = [];
  const eventos = [];
  const telefonesUsados = new Set();
  let seqLead = 0;

  function novoTelefone(ddd) {
    for (;;) {
      const num = `9${rng.inteiro(6, 9)}${String(rng.inteiro(0, 9999999)).padStart(7, '0')}`;
      const tel = `+55${ddd}${num}`;
      if (!telefonesUsados.has(tel)) { telefonesUsados.add(tel); return tel; }
    }
  }

  function criarBase(dono, campanha, momento, qtd, nome, origemBase = 'arquivo') {
    const base = {
      id: `b-${bases.length + 1}`, nome, dono_id: dono.id, campanha_id: campanha.id, origem: origemBase,
      arquivo_nome: origemBase === 'arquivo' ? `${SEM_ACENTO(nome).replace(/\W+/g, '-')}.xlsx` : null,
      total_linhas: qtd, importados: qtd, rejeitados: 0, importado_por: dono.id, criado_em: momento,
    };
    bases.push(base);
    for (let i = 0; i < qtd; i++) {
      const ddd = rng.ponderado(PESO_DDD);
      const nomeLead = `${rng.escolher(NOMES)} ${rng.escolher(SOBRENOMES)}`;
      const id = `l-${++seqLead}`;
      const lead = {
        id, base_id: base.id, campanha_id: campanha.id, dono_id: dono.id, nome: nomeLead, telefone: novoTelefone(ddd), ddd,
        email: rng() < 0.7 ? `${SEM_ACENTO(nomeLead).replace(/\s+/g, '.')}${rng.inteiro(1, 99)}@example.com` : null,
        origem: origemBase === 'crm' ? 'Dashy CRM' : rng.ponderado(ORIGENS), observacao: null,
        status: 'novo', travas: rng() < 0.01 ? ['nao_perturbe'] : [], tentativas: 0, caixas_postais_seguidas: 0, teve_contato: false,
        custo_acumulado: 0, ultimo_retorno: null, ultima_tentativa_em: null, proxima_tentativa_em: null, agendado_para: null,
        criado_em: momento + i * SEG, atualizado_em: momento,
        _propensao: 0.45 + rng() * 1.1, _invalido: rng() < 0.03,
      };
      leads.push(lead);
      eventos.push({ id: `e-${eventos.length + 1}`, lead_id: id, usuario_id: dono.id, tipo: 'importado', descricao: `Importado na base "${nome}"`, criado_em: momento });
    }
    return base;
  }

  const dias = [];
  for (let d = somarDias(hoje, -30); d <= hoje; d = somarDias(d, 1)) if (ehDiaUtil(d)) dias.push(d);

  for (const sdr of sdrs) {
    // Uma base a cada 2 ou 3 dias úteis + a base de hoje (para a demonstração ao vivo).
    let i = 0;
    while (i < dias.length) {
      const dia = dias[i];
      if (dia === hoje) break;
      const camp = rng.ponderado([[campanhas[0], 5], [campanhas[1], 2], [campanhas[2], 2]]);
      const qtd = rng.inteiro(70, 100);
      criarBase(sdr, camp, emHorario(dia, '07:40'), qtd, `${camp.nome} ${String(new Date(dia).getDate()).padStart(2, '0')}/${String(new Date(dia).getMonth() + 1).padStart(2, '0')}`, rng() < 0.25 ? 'crm' : 'arquivo');
      i += rng.inteiro(1, 2);
    }
    criarBase(sdr, campanhas[0], emHorario(hoje, '07:30'), 120, 'Inbound Site · hoje');
    criarBase(sdr, campanhas[1], emHorario(hoje, '07:35'), 40, 'Indicações · hoje');
  }

  // ---------- operação diária ----------
  const chamadas = [];
  const pausas = [];
  const sessoes = [];
  const transbordo = [];
  let seqCh = 0;
  const leadsDoSdr = new Map(sdrs.map((s) => [s.id, leads.filter((l) => l.dono_id === s.id)]));
  const usadosNoTurno = new Map(); // `${lead}|${dia}|${turno}`

  function elegivel(lead, campanha, t, dia, turno) {
    return (lead.status === 'novo' || lead.status === 'em_tentativa')
      && !lead.travas.length
      && lead.criado_em <= t
      && !atingiuTeto(lead, campanha)
      && (!lead.proxima_tentativa_em || lead.proxima_tentativa_em <= t)
      && campanha.turnos.includes(turno)
      && !usadosNoTurno.has(`${lead.id}|${dia}|${turno}`);
  }

  function registrarLigacao(sdr, lead, campanha, t, modo) {
    const turno = turnoDe(t)?.codigo || null;
    const binaRuim = sdr._binaRuimDesde && t >= sdr._binaRuimDesde;
    const r = sortearResultado(lead, {
      momento: t, fatorBina: binaRuim ? 0.42 : 1, fatorCampanha: campanha._fator, fatorConversao: (campanha._conversao || 1) * (sdr._conversao || 1),
    }, rng, campanha);
    const id = `ch-${++seqCh}`;
    lead.tentativas += 1;
    if (lead.status === 'novo') lead.status = 'em_tentativa';
    const c = {
      id, call_ref: `cr_seed_${seqCh}`, api4com_id: `seed-${seqCh}`, lead_id: lead.id, usuario_id: sdr.id, campanha_id: campanha.id,
      modo, turno, tentativa_n: lead.tentativas, ramal: sdr.ramal, bina: sdr.bina, telefone: lead.telefone,
      iniciada_em: t, atendida_em: null, encerrada_em: null, duracao_seg: 0, retorno: null, hangup_cause: null, caixa_postal: false,
      custo: 0, popup_aberto_em: modo === 'manual' ? t : null, tabulacao: null, tabulado_por: null, observacao: null, agendado_para: null, tabulado_em: null,
    };
    let fim;
    if (r.tipo === 'humano' || r.tipo === 'caixa_postal_atendida') {
      c.atendida_em = t + r.toqueSeg * SEG;
      c.duracao_seg = r.conversaSeg;
      fim = c.atendida_em + r.conversaSeg * SEG;
      c.popup_aberto_em = c.popup_aberto_em || c.atendida_em + 400;
      if (r.tipo === 'humano') {
        c.retorno = 'atendida';
        c.hangup_cause = 'NORMAL_CLEARING';
        c.tabulacao = r.desfecho;
        if (r.desfecho === 'agendou') c.agendado_para = somarDias(inicioDoDia(t), rng.inteiro(1, 5)) + rng.inteiro(9, 17) * 60 * MIN;
        if (rng() < 0.35) c.observacao = rng.escolher({
          agendou: ['Reunião confirmada por WhatsApp', 'Quer proposta para a família', 'Pediu para incluir o sócio na reunião'],
          conversou: ['Pediu para ligar no fim do mês', 'Vai conversar com a esposa', 'Já tem um plano, quer comparar'],
          descartar: ['Sem interesse no momento', 'Fora do perfil', 'Pediu para não ligar mais'],
          nao_atendeu: ['Atendeu e desligou', 'Não era a pessoa, vai avisar'],
        }[r.desfecho]);
        if (r.desfecho === 'descartar' && c.observacao === 'Pediu para não ligar mais') lead.travas = ['nao_ligar'];
      } else {
        c.retorno = 'caixa_postal';
        c.hangup_cause = 'NUMBER_CHANGED';
        c.caixa_postal = true;
        c.tabulacao = 'nao_atendeu';
      }
      c.tabulado_por = 'sdr';
      c.tabulado_em = fim + (r.tipo === 'humano' ? rng.inteiro(8, 45) : rng.inteiro(2, 6)) * SEG;
    } else {
      fim = t + r.toqueSeg * SEG;
      c.hangup_cause = CAUSA_DO_TIPO[r.tipo] || 'NO_ANSWER';
      c.retorno = { caixa_postal: 'caixa_postal', ocupado: 'ocupado', nao_atende: 'nao_atende', numero_invalido: 'numero_invalido', tempo_expirado: 'tempo_expirado' }[r.tipo];
      c.tabulacao = 'nao_atendeu';
      if (modo === 'manual') {
        c.tabulado_por = 'sdr';
        c.tabulado_em = fim + rng.inteiro(3, 8) * SEG;
      } else {
        c.tabulado_por = 'sistema';
        c.tabulado_em = fim;
      }
    }
    c.encerrada_em = fim;
    c.custo = custoChamada(c, campanha);
    chamadas.push(c);

    Object.assign(lead, aplicarResultado(lead, c, campanha, c.tabulado_em));
    if (c.tabulacao === 'agendou') {
      eventos.push({ id: `e-${eventos.length + 1}`, lead_id: lead.id, usuario_id: sdr.id, tipo: 'agendamento', descricao: 'Agendamento registrado', criado_em: c.tabulado_em });
    }
    const regra = avaliarStopLoss(lead, campanha);
    if (regra) {
      const item = criarItemTransbordo({ lead, campanha, regra, sdrNome: sdr.nome, agora: c.tabulado_em });
      item.id = `t-${transbordo.length + 1}`;
      transbordo.push(item);
      lead.status = 'transbordo';
      eventos.push({ id: `e-${eventos.length + 1}`, lead_id: lead.id, usuario_id: null, tipo: 'transbordo', descricao: `Enviado para mensagem: ${regra.texto}`, criado_em: c.tabulado_em });
    }
    if (turno) usadosNoTurno.set(`${lead.id}|${chaveDia(t)}|${turno}`, true);
    return c.tabulado_em;
  }

  for (const dia of dias) {
    const ehHoje = dia === hoje;
    for (const sdr of sdrs) {
      if (ehHoje && sdr.id === 'u-ana') continue; // a Ana começa o dia ao vivo, na demonstração
      if (rng() < 0.04 && !ehHoje) continue;      // falta ocasional
      const inicio = emHorario(dia, sdr._entrada) + rng.inteiro(0, 15) * MIN;
      let fimExpediente = emHorario(dia, sdr._saida) + rng.inteiro(0, 30) * MIN;
      if (ehHoje) fimExpediente = Math.min(fimExpediente, agoraMs - 2 * MIN);
      if (fimExpediente <= inicio + 10 * MIN) continue;

      const sessao = { id: `s-${sessoes.length + 1}`, usuario_id: sdr.id, aba: 'seed', iniciada_em: inicio, ultimo_heartbeat: fimExpediente, hb_real: 0, encerrada_em: fimExpediente, motivo_fim: 'logout' };
      if (rng() < 0.05) sessao.motivo_fim = 'aba_fechada';
      sessoes.push(sessao);

      // Pausas do dia: aguardando Play, café, almoço, café, banheiro.
      const agenda = [
        ['aguardando_play', inicio, rng.inteiro(2, 6), true],
        ['cafe', emHorario(dia, '10:00') + rng.inteiro(-10, 20) * MIN, rng.inteiro(8, 16), false],
        ['almoco', emHorario(dia, '12:00') + rng.inteiro(-5, 40) * MIN, rng.inteiro(55, 68), false],
        ['cafe', emHorario(dia, '15:30') + rng.inteiro(-15, 15) * MIN, rng.inteiro(7, 14), false],
        ['banheiro', emHorario(dia, '09:00') + rng.inteiro(0, 400) * MIN, rng.inteiro(3, 8), false],
      ];
      if (rng() < 0.3) agenda.push(['feedback', emHorario(dia, '14:00') + rng.inteiro(0, 90) * MIN, rng.inteiro(15, 30), false]);
      const blocos = agenda
        .map(([motivo, ini, min, auto]) => ({ motivo, inicio: ini, fim: ini + min * MIN, automatica: auto }))
        .filter((p) => p.inicio < fimExpediente)
        .sort((a, b) => a.inicio - b.inicio);
      // Sem sobreposição: uma pausa começa quando a anterior termina.
      for (let k = 1; k < blocos.length; k++) {
        if (blocos[k].inicio < blocos[k - 1].fim) blocos[k].inicio = blocos[k - 1].fim;
      }
      for (const p of blocos.filter((x) => x.fim > x.inicio)) {
        p.fim = Math.min(p.fim, fimExpediente);
        if (p.fim <= p.inicio) continue;
        pausas.push({ id: `p-${pausas.length + 1}`, usuario_id: sdr.id, sessao_id: sessao.id, motivo: p.motivo, automatica: p.automatica, inicio: p.inicio, fim: p.fim });
      }

      let t = blocos[0]?.fim || inicio;
      const meus = leadsDoSdr.get(sdr.id);
      while (t < fimExpediente - 2 * MIN) {
        const pausa = blocos.find((p) => t >= p.inicio && t < p.fim);
        if (pausa) { t = pausa.fim; continue; }
        const turno = turnoDe(t)?.codigo;
        if (!turno) { t += 10 * MIN; continue; }
        const diaChave = chaveDia(t);
        let modo = 'preditiva';
        let lead = null;
        if (rng() < 0.12) {
          // Manual: retorno de quem já conversou, ou um lead escolhido na lista.
          const candidatos = meus.filter((l) => l.criado_em <= t && !l.travas.length && (l.status === 'contatado' || (l.status === 'em_tentativa' && l.tentativas < 6)));
          if (candidatos.length) { lead = rng.escolher(candidatos); modo = 'manual'; }
        }
        if (!lead) {
          let melhor = null;
          for (const l of meus) {
            const camp = campPorId.get(l.campanha_id);
            if (!elegivel(l, camp, t, diaChave, turno)) continue;
            if (!melhor || l.tentativas < melhor.tentativas || (l.tentativas === melhor.tentativas && (l.proxima_tentativa_em || 0) < (melhor.proxima_tentativa_em || 0))) melhor = l;
          }
          lead = melhor;
        }
        if (!lead) { t += rng.inteiro(4, 9) * MIN; continue; }
        const fim = registrarLigacao(sdr, lead, campPorId.get(lead.campanha_id), t, modo);
        // Api4Com liga primeiro para o ramal e depois para o cliente: alguns segundos por tentativa.
        t = fim + (rng.inteiro(8, 16) * SEG) / (sdr._ritmo || 1);
      }
    }
  }

  // Leads "travados" pelo pedido de não ligar viram status descartado com trava.
  for (const l of leads) if (l.travas.includes('nao_ligar') && l.status === 'em_tentativa') l.status = 'descartado';

  // O transbordo é tratado no dia a dia: quanto mais antigo, mais já foi enviado.
  const leadPorId = new Map(leads.map((l) => [l.id, l]));
  for (const item of transbordo) {
    const chance = item.criado_em < somarDias(hoje, -1) ? 0.94 : item.criado_em < hoje ? 0.6 : 0.15;
    if (rng() >= chance) continue;
    item.status = rng() < 0.88 ? 'enviado' : 'devolvido';
    item.tratado_em = Math.max(item.criado_em, Math.min(agoraMs, item.criado_em + rng.inteiro(20, 480) * MIN));
    item.tratado_por = item.dono_id;
    const lead = leadPorId.get(item.lead_id);
    const evento = { id: `e-${eventos.length + 1}`, lead_id: item.lead_id, usuario_id: item.dono_id, criado_em: item.tratado_em };
    if (item.status === 'devolvido' && lead?.status === 'transbordo') {
      Object.assign(lead, { status: 'em_tentativa', caixas_postais_seguidas: 0, proxima_tentativa_em: item.tratado_em, devolvido_em: item.tratado_em });
      eventos.push({ ...evento, tipo: 'devolvido', descricao: 'Devolvido do transbordo para a discagem' });
    } else if (item.status === 'enviado') {
      eventos.push({ ...evento, tipo: 'nota', descricao: 'Mensagem de transbordo enviada' });
    }
  }

  // Estado ao vivo dos operadores (os outros SDRs "trabalhando" agora, se for horário).
  const emHorarioComercial = ehDiaUtil(hoje) && turnoDe(agoraMs);
  const estado_operador = usuarios.map((x) => ({
    id: x.id, usuario_id: x.id, estado: 'offline', modo: 'preditiva', sessao_id: null, chamada_id: null, motivo_pausa: null, desde: agoraMs,
  }));
  if (emHorarioComercial) {
    for (const s of sessoes.filter((x) => x.iniciada_em >= hoje && x.usuario_id !== 'u-ana')) {
      s.encerrada_em = null;
      s.motivo_fim = null;
      s.hb_real = Number.MAX_SAFE_INTEGER; // sessões "de outro computador": não vencem por heartbeat
      const e = estado_operador.find((x) => x.usuario_id === s.usuario_id);
      e.sessao_id = s.id;
      e.estado = rng.escolher(['disponivel', 'em_ligacao', 'em_ligacao', 'pausado']);
      if (e.estado === 'pausado') e.motivo_pausa = 'cafe';
      e.desde = agoraMs - rng.inteiro(1, 9) * MIN;
    }
  }

  // Fechamentos dos 5 últimos dias úteis (feitos pelo admin).
  const fechamentos = [];
  const passados = dias.filter((d) => d < hoje).slice(-5);
  for (const dia of passados) {
    const f = fechamentoDia(dia, { chamadas, pausas, sessoes, usuarios: sdrs, custoHora: CONFIG_PADRAO.custo_hora_sdr, agora: agoraMs });
    fechamentos.push({ id: `f-${chaveDia(dia)}`, dia, usuario_id: null, metricas: resumoFechamento(f), fechado_por: 'u-admin', fechado_em: emHorario(dia, '18:30') });
  }

  return {
    usuarios, campanhas, bases, leads, chamadas, eventos, pausas, sessoes, estado_operador, transbordo, fechamentos,
    config: [{ ...CONFIG_PADRAO }],
    meta: [{ id: 'semente', versao: VERSAO_SEMENTE, gerada_em: agoraMs, dia: hoje }],
  };
}

// Fotografia guardada no fechamento (números, não referências).
export function resumoFechamento(f) {
  const pick = (k) => ({
    discagens: k.discagens, contatos: k.contatos, agendamentos: k.agendamentos, taxaContato: k.taxaContato,
    tempoFalado: k.tempoFalado, tma: k.tma, tmr: k.tmr, custo: k.custo, cacTelefonia: k.cacTelefonia, cacTotal: k.cacTotal,
    logado: k.logado, pausa: k.pausa, preditiva: typeof k.preditiva === 'number' ? k.preditiva : k.preditiva?.discagens, manual: typeof k.manual === 'number' ? k.manual : k.manual?.discagens,
  });
  return {
    consolidado: pick(f.consolidado),
    porUsuario: f.linhas.map((l) => ({ usuario_id: l.usuario.id, nome: l.usuario.nome, ...pick(l) })),
  };
}

// Leads simulados vindos do CRM (Dashy) para a importação "Ler do CRM".
export function leadsDoCrm(quantidade, campanhaNome, sementeNumero = Date.now()) {
  const rng = prng(hashTexto(String(sementeNumero)));
  const linhas = [];
  for (let i = 0; i < quantidade; i++) {
    const nome = `${rng.escolher(NOMES)} ${rng.escolher(SOBRENOMES)}`;
    const ddd = rng.ponderado(PESO_DDD);
    const numero = `9${rng.inteiro(6, 9)}${String(rng.inteiro(0, 9999999)).padStart(7, '0')}`;
    linhas.push([nome, `(${ddd}) ${numero.slice(0, 5)}-${numero.slice(5)}`, rng() < 0.6 ? `${SEM_ACENTO(nome).replace(/\s+/g, '.')}@example.com` : '', campanhaNome, 'Dashy CRM', rng() < 0.3 ? 'Lead do funil "Novo contato"' : '']);
  }
  return linhas;
}
