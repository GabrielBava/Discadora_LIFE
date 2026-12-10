// Discador do SDR: máquina de estados da operação.
//
//  pausado ──Play──▶ disponível ──(fila)──▶ discando ──POST /calls──▶ chamando
//      ▲                 ▲                                              │
//      │                 │ zero-wait                       channel-answer│ channel-hangup
//      │                 │                                              ▼   (não atendeu: tabula sozinho)
//      └── pausa ◀── tabulado ◀── pós-atendimento ◀──channel-hangup── em ligação (pop-up)
//
// A preditiva é 1:1 (uma ligação por SDR, limite da Api4Com) com zero-wait:
// a próxima discagem sai assim que o SDR tabula. O modo manual usa o mesmo
// pop-up, a mesma tabulação e fica registrado separado (chamadas.modo).

import { TABULACAO } from './config.js';
import { emissor, gerarCallRef, uuid, MIN } from './util.js';
import { agora, paraReal } from './relogio.js';
import { contextoMotor, montarFila, aplicarResultado } from './dominio/motor.js';
import { custoChamada, curvaPorTentativa } from './dominio/custos.js';
import { avaliarStopLoss, criarItemTransbordo } from './dominio/stoploss.js';
import { turnoDe } from './dominio/turnos.js';
import { interpretarWebhook, RESPOSTAS_DISCAR } from './telefonia/api4com.js';

export function criarDiscador({ repo, telefonia, limitador, usuario }) {
  const eventos = emissor();
  const s = {
    estado: 'pausado',        // pausado | disponivel | discando | chamando | em_ligacao | pos_atendimento
    modo: 'preditiva',        // preditiva | manual
    motivoPausa: 'aguardando_play',
    pausaDesde: agora(),
    pausaAgendada: null,      // { motivo, automatica } pedido durante uma ligação
    aguardo: null,            // { tipo: 'sem_leads' | 'limite' | 'fora_turno' | 'erro', texto, ate }
    chamada: null,            // { registro, lead, campanha, popupAberto, tabulacaoPendente, caixaPostalDetectada }
    ultimas: [],              // últimas tentativas sem atendimento (para a tela)
    aviso: null,              // mensagem de erro/alerta para a tela
  };
  let timerProximo = null;
  let ocupado = false;
  let curvaCache = { em: 0, valor: [] };

  const emitir = () => eventos.emit('mudou', estadoPublico());
  const estadoPublico = () => ({ ...s, chamada: s.chamada ? { ...s.chamada, registro: { ...s.chamada.registro } } : null });

  telefonia.aoAviso((aviso) => { processarAviso(aviso).catch((e) => console.error(e)); });

  function limparTimer() {
    clearTimeout(timerProximo);
    timerProximo = null;
  }

  function agendarProximo(msReais) {
    limparTimer();
    timerProximo = setTimeout(() => { timerProximo = null; proximo(); }, Math.max(0, msReais));
  }

  async function curva() {
    if (Date.now() - curvaCache.em > 60000) {
      curvaCache = { em: Date.now(), valor: curvaPorTentativa(await repo.chamadas.listar()) };
    }
    return curvaCache.valor;
  }

  // ---------------- Play / Pausa / modo ----------------

  async function play() {
    if (s.estado !== 'pausado' || s.chamada) return;
    await repo.pausas.retomar(s.modo);
    s.estado = 'disponivel';
    s.motivoPausa = null;
    s.aviso = null;
    s.aguardo = null;
    emitir();
    if (s.modo === 'preditiva') proximo();
  }

  async function pausar(motivo, automatica = false) {
    limparTimer();
    if (s.chamada) {
      // Em ligação: a pausa entra quando a ligação for tabulada.
      s.pausaAgendada = { motivo, automatica };
      emitir();
      return 'agendada';
    }
    // Estado muda antes de gravar: uma discagem em preparo vê a pausa e desiste.
    s.estado = 'pausado';
    s.motivoPausa = motivo;
    s.pausaDesde = agora();
    s.pausaAgendada = null;
    s.aguardo = null;
    emitir();
    await repo.pausas.pausar(motivo, automatica);
    return 'pausado';
  }

  function cancelarPausaAgendada() {
    s.pausaAgendada = null;
    emitir();
  }

  async function definirModo(modo) {
    if (modo === s.modo) return;
    s.modo = modo;
    limparTimer();
    s.aguardo = null;
    if (s.estado !== 'pausado') await repo.estado.definir({ modo, estado: s.chamada ? 'em_ligacao' : 'disponivel' });
    emitir();
    if (modo === 'preditiva' && s.estado === 'disponivel' && !s.chamada) proximo();
  }

  // ---------------- Fila e discagem ----------------

  async function filaAtual() {
    const [leads, campanhas, config, chamadas] = await Promise.all([
      repo.leads.listar({ donoId: usuario.id, status: ['novo', 'em_tentativa'] }),
      repo.campanhas.listar(),
      repo.config.obter(),
      repo.chamadas.listar({ desde: agora() - 24 * 60 * MIN }),
    ]);
    const ctx = contextoMotor({ agora: agora(), config, chamadas });
    return { ...montarFila(leads, new Map(campanhas.map((c) => [c.id, c])), ctx), ctx };
  }

  async function proximo() {
    if (s.estado !== 'disponivel' || s.modo !== 'preditiva' || s.chamada) return;
    if (ocupado) { agendarProximo(250); return; }
    ocupado = true;
    try {
      const { fila, ctx, proximoLiberado, proximoTurno } = await filaAtual();
      if (s.estado !== 'disponivel' || s.modo !== 'preditiva' || s.chamada) return;
      if (!ctx.turno) {
        s.aguardo = { tipo: 'fora_turno', texto: 'Fora dos turnos de discagem (manhã, tarde e fim do dia).', ate: proximoTurno };
        emitir();
        agendarProximo(30000);
        return;
      }
      if (!fila.length) {
        s.aguardo = { tipo: 'sem_leads', texto: 'Nenhum lead elegível agora.', ate: proximoLiberado };
        emitir();
        const espera = proximoLiberado ? Math.min(paraReal(proximoLiberado - agora()) + 500, 30000) : 30000;
        agendarProximo(espera);
        return;
      }
      const cota = limitador.consumir('POST /calls');
      if (!cota.ok) {
        s.aguardo = { tipo: 'limite', texto: 'Cota de 15 ligações por minuto atingida.', ateReal: Date.now() + cota.esperaMs };
        emitir();
        agendarProximo(cota.esperaMs + 200);
        return;
      }
      s.aguardo = null;
      await discar(fila[0], 'preditiva');
    } finally {
      ocupado = false;
    }
  }

  async function discarManual(leadId) {
    if (s.chamada) throw new Error('Termine a ligação atual antes de discar outra.');
    if (s.estado === 'pausado') throw new Error('Você está em pausa. Dê Play para ligar.');
    const lead = await repo.leads.obter(leadId);
    if (!lead) throw new Error('Lead não encontrado.');
    const bloqueio = (lead.travas || []).find((t) => ['nao_ligar', 'nao_perturbe', 'numero_invalido'].includes(t));
    if (bloqueio) throw new Error('Este lead tem trava de discagem (não ligar / Não Me Perturbe / número inválido).');
    const cota = limitador.consumir('POST /calls');
    if (!cota.ok) throw new Error(`Cota de 15 ligações por minuto atingida. Tente em ${Math.ceil(cota.esperaMs / 1000)} s.`);
    if (s.modo !== 'manual') await definirModo('manual');
    limparTimer();
    await discar(lead, 'manual');
  }

  async function discar(lead, modo) {
    const campanha = await repo.campanhas.obter(lead.campanha_id);
    if (s.chamada || s.estado === 'pausado' || (modo === 'preditiva' && s.modo !== 'preditiva')) return;
    const momento = agora();
    const registro = {
      id: uuid(),
      call_ref: gerarCallRef(),
      api4com_id: null,
      lead_id: lead.id,
      usuario_id: usuario.id,
      campanha_id: lead.campanha_id,
      modo,
      turno: turnoDe(momento)?.codigo || null,
      tentativa_n: (lead.tentativas || 0) + 1,
      ramal: usuario.ramal,
      bina: usuario.bina,
      telefone: lead.telefone,
      iniciada_em: momento,
      atendida_em: null,
      encerrada_em: null,
      duracao_seg: 0,
      retorno: null,
      hangup_cause: null,
      caixa_postal: false,
      custo: 0,
      popup_aberto_em: modo === 'manual' ? momento : null,
      tabulacao: null,
      tabulado_por: null,
      observacao: null,
      agendado_para: null,
      tabulado_em: null,
    };
    const statusAntes = { tentativas: lead.tentativas || 0, status: lead.status, ultima_tentativa_em: lead.ultima_tentativa_em || null };
    const leadDiscado = { ...lead, tentativas: registro.tentativa_n, status: lead.status === 'novo' ? 'em_tentativa' : lead.status, ultima_tentativa_em: momento };
    s.estado = 'discando';
    s.chamada = { registro, lead: leadDiscado, campanha, popupAberto: modo === 'manual', tabulacaoPendente: null, caixaPostalDetectada: false };
    emitir();
    await repo.chamadas.criar(registro);
    await repo.leads.atualizar(lead.id, { tentativas: leadDiscado.tentativas, status: leadDiscado.status, ultima_tentativa_em: momento });
    await repo.estado.definir({ estado: 'discando', modo, chamada_id: registro.id });

    try {
      const { id } = await telefonia.discar({ usuario, lead, callRef: registro.call_ref, campanha });
      registro.api4com_id = id;
      await repo.chamadas.atualizar(registro.id, { api4com_id: id });
      if (s.chamada?.registro.id === registro.id && s.estado === 'discando') s.estado = 'chamando';
      emitir();
    } catch (erro) {
      await falhaNaDiscagem(erro, registro, lead, statusAntes);
    }
  }

  async function falhaNaDiscagem(erro, registro, lead, statusAntes) {
    // A ligação não saiu: o registro sai do histórico e a tentativa não conta.
    await repo.chamadas.apagar(registro.id).catch(() => {});
    await repo.leads.atualizar(lead.id, statusAntes).catch(() => {});
    s.chamada = null;
    const status = erro.status ?? 0;
    const resposta = RESPOSTAS_DISCAR[status] || { acao: 'pausar', texto: erro.message };
    s.aviso = { tipo: 'erro', status, texto: resposta.texto };
    if (resposta.acao === 'aguardar') {
      const seg = erro.extra?.resetSeg || 30;
      limitador.bloquear('POST /calls', seg);
      s.estado = 'disponivel';
      s.aguardo = { tipo: 'limite', texto: `A Api4Com respondeu 429. Aguardando ${seg} s (RateLimit-Reset).`, ateReal: Date.now() + seg * 1000 };
      emitir();
      if (s.modo === 'preditiva') agendarProximo(seg * 1000 + 200);
      return;
    }
    if (resposta.acao === 'repetir') {
      s.estado = 'disponivel';
      emitir();
      if (s.modo === 'preditiva') agendarProximo(5000);
      return;
    }
    if (resposta.acao === 'pular') {
      await repo.leads.atualizar(lead.id, { status: 'invalido', travas: [...new Set([...(lead.travas || []), 'numero_invalido'])] });
      s.estado = 'disponivel';
      emitir();
      if (s.modo === 'preditiva') agendarProximo(300);
      return;
    }
    // pausar
    s.estado = 'disponivel';
    await pausar('erro_telefonia', true);
  }

  // ---------------- Avisos do webhook ----------------

  async function processarAviso(aviso) {
    const ev = interpretarWebhook(aviso);
    if (!ev || !s.chamada || ev.callRef !== s.chamada.registro.call_ref) return;
    const ch = s.chamada;
    const r = ch.registro;

    if (ev.tipo === 'atendeu') {
      r.atendida_em = Math.max(r.iniciada_em, ev.atendidaEm || agora());
      if (!ch.popupAberto) {
        ch.popupAberto = true;
        r.popup_aberto_em = agora();
      }
      s.estado = 'em_ligacao';
      await repo.chamadas.atualizar(r.id, { atendida_em: r.atendida_em, popup_aberto_em: r.popup_aberto_em });
      await repo.estado.definir({ estado: 'em_ligacao', chamada_id: r.id });
      emitir();
      eventos.emit('atendeu', estadoPublico());
      return;
    }

    if (ev.tipo === 'desligou') {
      r.encerrada_em = Math.max(r.iniciada_em, ev.encerradaEm || agora());
      if (ev.atendidaEm && !r.atendida_em) r.atendida_em = Math.max(r.iniciada_em, ev.atendidaEm);
      r.duracao_seg = r.atendida_em ? ev.duracao : 0;
      r.hangup_cause = ev.causa;
      r.retorno = ch.marcadaCaixaPostal ? 'caixa_postal' : ev.retorno;
      r.caixa_postal = r.retorno === 'caixa_postal';
      r.custo = custoChamada(r, ch.campanha);
      await repo.chamadas.atualizar(r.id, {
        encerrada_em: r.encerrada_em, atendida_em: r.atendida_em, duracao_seg: r.duracao_seg, hangup_cause: r.hangup_cause,
        retorno: r.retorno, caixa_postal: r.caixa_postal, custo: r.custo,
      });
      if (r.caixa_postal && r.atendida_em) ch.caixaPostalDetectada = true;

      if (ch.tabulacaoPendente) {
        await finalizar(ch.tabulacaoPendente, 'sdr');
      } else if (!ch.popupAberto) {
        // Preditiva sem atendimento: tabula sozinho e segue (zero-wait).
        s.ultimas = [{ lead: ch.lead, retorno: r.retorno, momento: r.encerrada_em, custo: r.custo }, ...s.ultimas].slice(0, 6);
        await finalizar({ tabulacao: 'nao_atendeu' }, 'sistema');
      } else {
        s.estado = 'pos_atendimento';
        await repo.estado.definir({ estado: 'pos_atendimento', chamada_id: r.id });
        emitir();
      }
    }
  }

  // ---------------- Ações do pop-up ----------------

  async function desligar() {
    const ch = s.chamada;
    if (!ch || ch.registro.encerrada_em || !ch.registro.api4com_id) return;
    if (!limitador.consumir('POST /calls/hangup').ok) throw new Error('Limite de desligamentos por minuto atingido.');
    await telefonia.desligar(ch.registro.api4com_id);
  }

  // "É caixa postal": desliga e já tabula como Não atendeu (caixa postal).
  async function marcarCaixaPostal() {
    const ch = s.chamada;
    if (!ch) return;
    ch.marcadaCaixaPostal = true;
    await tabular({ tabulacao: 'nao_atendeu', observacao: 'Caixa postal (marcado pelo SDR)' });
  }

  async function tabular({ tabulacao, observacao = '', agendadoPara = null }) {
    const ch = s.chamada;
    if (!ch) return;
    if (!TABULACAO[tabulacao]) throw new Error('Escolha uma tabulação.');
    if (tabulacao === 'agendou' && !agendadoPara) throw new Error('Informe a data do agendamento.');
    const dados = { tabulacao, observacao: String(observacao || '').trim().slice(0, 2000) || null, agendadoPara };
    if (!ch.registro.encerrada_em) {
      // Ainda em ligação (ou chamando): desliga e tabula quando o fim chegar.
      ch.tabulacaoPendente = dados;
      emitir();
      if (ch.registro.api4com_id) await desligar();
      return;
    }
    await finalizar(dados, 'sdr');
  }

  async function finalizar(dados, por) {
    const ch = s.chamada;
    if (!ch || ch.finalizando) return;
    ch.finalizando = true;
    const r = ch.registro;
    const momento = agora();
    r.tabulacao = dados.tabulacao;
    r.observacao = dados.observacao || null;
    r.agendado_para = dados.agendadoPara || null;
    r.tabulado_por = por;
    r.tabulado_em = Math.max(momento, r.encerrada_em || momento);
    await repo.chamadas.atualizar(r.id, {
      tabulacao: r.tabulacao, observacao: r.observacao, agendado_para: r.agendado_para, tabulado_por: r.tabulado_por, tabulado_em: r.tabulado_em,
    });

    const leadAtual = (await repo.leads.obter(ch.lead.id)) || ch.lead;
    const patch = aplicarResultado(leadAtual, r, ch.campanha, momento);
    let leadNovo = await repo.leads.atualizar(leadAtual.id, patch);
    if (r.tabulacao === 'agendou') {
      await repo.eventos.criar({ lead_id: leadNovo.id, tipo: 'agendamento', descricao: `Agendamento para ${new Date(r.agendado_para).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}` });
    }
    const regra = avaliarStopLoss(leadNovo, ch.campanha, { curva: ch.campanha.sl_usar_recomendacao ? await curva() : null });
    let transbordo = null;
    if (regra) {
      transbordo = criarItemTransbordo({ lead: leadNovo, campanha: ch.campanha, regra, sdrNome: usuario.nome, agora: momento });
      await repo.transbordo.criar(transbordo);
      leadNovo = await repo.leads.atualizar(leadNovo.id, { status: 'transbordo', proxima_tentativa_em: null });
      await repo.eventos.criar({ lead_id: leadNovo.id, usuario_id: null, tipo: 'transbordo', descricao: `Enviado para mensagem: ${regra.texto}` });
    }

    s.chamada = null;
    eventos.emit('tabulada', { registro: { ...r }, lead: leadNovo, transbordo, por });

    if (ch.recuperada) {
      // Ligação que ficou aberta de uma visita anterior: volta para a pausa.
      s.estado = 'pausado';
      emitir();
      await abrirProximaPendente();
      return;
    }
    if (s.pausaAgendada) {
      const { motivo, automatica } = s.pausaAgendada;
      s.pausaAgendada = null;
      s.estado = 'disponivel';
      await pausar(motivo, automatica);
      return;
    }
    if (s.estado === 'pausado') { emitir(); return; }
    s.estado = 'disponivel';
    await repo.estado.definir({ estado: 'disponivel', chamada_id: null });
    emitir();
    if (s.modo === 'preditiva') agendarProximo(paraReal((ch.campanha.pos_atendimento_seg || 0) * 1000));
  }

  // ---------------- Ligações que ficaram abertas ----------------
  // A página foi recarregada ou fechada no meio de uma ligação. No sistema real o
  // webhook fecha o registro no backend; aqui ele é fechado na volta. Sem
  // atendimento: o sistema tabula como "Não atendeu". Atendida e sem tabulação:
  // o SDR precisa tabular antes de voltar a discar.
  const pendentes = [];

  async function recuperarPendentes() {
    const minhas = await repo.chamadas.listar({ usuarioId: usuario.id, desde: agora() - 7 * 24 * 60 * MIN });
    const abertas = minhas.filter((c) => !c.tabulado_em).sort((a, b) => a.iniciada_em - b.iniciada_em);
    let fechadas = 0;
    const atendidas = [];
    for (const c of abertas) {
      const campanha = await repo.campanhas.obter(c.campanha_id);
      const lead = await repo.leads.obter(c.lead_id);
      if (!campanha || !lead) continue;
      let registro = c;
      if (!c.encerrada_em) {
        const fim = Math.max(c.iniciada_em, agora());
        const patch = c.atendida_em
          ? { encerrada_em: fim, duracao_seg: Math.min(3600, Math.round((fim - c.atendida_em) / 1000)), retorno: c.caixa_postal ? 'caixa_postal' : 'atendida', hangup_cause: 'NORMAL_CLEARING' }
          : { encerrada_em: fim, duracao_seg: 0, retorno: 'cancelada', hangup_cause: 'ORIGINATOR_CANCEL' };
        patch.custo = custoChamada({ ...c, ...patch }, campanha);
        registro = await repo.chamadas.atualizar(c.id, patch);
      }
      const ch = { registro: { ...registro }, lead, campanha, popupAberto: Boolean(registro.atendida_em), tabulacaoPendente: null, caixaPostalDetectada: false, recuperada: true };
      if (registro.atendida_em) {
        atendidas.push(ch);
      } else {
        s.chamada = ch;
        await finalizar({ tabulacao: 'nao_atendeu', observacao: 'Ligação interrompida (página fechada ou recarregada)' }, 'sistema');
        fechadas++;
      }
    }
    pendentes.push(...atendidas);
    await abrirProximaPendente();
    return { fechadas, paraTabular: atendidas.length };
  }

  async function abrirProximaPendente() {
    const ch = pendentes.shift();
    if (!ch) return;
    s.chamada = ch;
    s.estado = 'pos_atendimento';
    emitir();
  }

  // Conexão caiu: pausa automática (a ligação em curso, se houver, segue até o fim).
  async function quedaDeConexao() {
    if (s.estado === 'pausado') return;
    s.aviso = {
      tipo: 'queda',
      texto: s.chamada
        ? 'A conexão caiu. A ligação em andamento segue no PABX; a pausa automática entra assim que você tabular.'
        : 'A conexão caiu. Você foi pausado automaticamente.',
    };
    await pausar('queda_conexao', true);
  }

  async function encerrar() {
    limparTimer();
    if (s.chamada?.registro.api4com_id && !s.chamada.registro.encerrada_em) {
      await telefonia.desligar(s.chamada.registro.api4com_id).catch(() => {});
    }
  }

  return {
    on: eventos.on,
    estado: estadoPublico,
    play,
    pausar,
    cancelarPausaAgendada,
    definirModo,
    filaAtual,
    discarManual,
    desligar,
    tabular,
    marcarCaixaPostal,
    quedaDeConexao,
    recuperarPendentes,
    encerrar,
    // Algo mudou fora do discador (base nova, relógio, lead devolvido): procura de novo já.
    reavaliar() {
      if (s.estado === 'disponivel' && s.modo === 'preditiva' && !s.chamada) agendarProximo(100);
    },
    emPlay: () => s.estado !== 'pausado',
    limparAviso() { s.aviso = null; emitir(); },
  };
}
