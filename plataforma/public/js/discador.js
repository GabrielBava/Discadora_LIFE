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
//
// Modo servidor (produção, telefonia.servidor = true): o navegador não grava a
// chamada nem o lead. Discar, desligar e tabular vão para /api/telefonia; o que
// acontece na ligação (atendeu, desligou, tabulou) chega pela linha da chamada
// no espelho (webhook da Api4Com -> banco -> Realtime). Se um aviso se perder,
// a "vigia" pede ao servidor para conferir no GET /calls da Api4Com.

import { TABULACAO } from './config.js';
import { emissor, gerarCallRef, uuid, MIN } from './util.js';
import { agora, paraReal } from './relogio.js';
import { contextoMotor, montarFila, aplicarResultado } from './dominio/motor.js';
import { grupoDoLead, GRUPOS_FONTE } from './dominio/fonte.js';
import { custoChamada, curvaPorTentativa } from './dominio/custos.js';
import { avaliarStopLoss, criarItemTransbordo } from './dominio/stoploss.js';
import { turnoDe } from './dominio/turnos.js';
import { interpretarWebhook, RESPOSTAS_DISCAR } from './telefonia/api4com.js';

// Fonte da fila da preditiva (Bases ou Dashy), guardada por usuário neste navegador.
const chaveFonte = (usuarioId) => `discadora:fonte-fila:${usuarioId}`;
function fonteGuardada(usuarioId) {
  try { return localStorage.getItem(chaveFonte(usuarioId)) === 'dashy' ? 'dashy' : 'bases'; } catch { return 'bases'; }
}

export function criarDiscador({ repo, telefonia, limitador, usuario }) {
  const eventos = emissor();
  const s = {
    estado: 'pausado',        // pausado | disponivel | discando | chamando | em_ligacao | pos_atendimento
    modo: 'preditiva',        // preditiva | manual
    fonte: fonteGuardada(usuario.id), // bases | dashy: de onde a preditiva tira os leads
    motivoPausa: 'aguardando_play',
    pausaDesde: agora(),
    pausaAgendada: null,      // { motivo, automatica } pedido durante uma ligação
    aguardo: null,            // { tipo: 'sem_leads' | 'limite' | 'fora_turno' | 'erro', texto, ate }
    chamada: null,            // { registro, lead, campanha, popupAberto, tabulacaoPendente, caixaPostalDetectada }
    ultimas: [],              // últimas tentativas sem atendimento (para a tela)
    aviso: null,              // mensagem de erro/alerta para a tela
  };
  let timerProximo = null;
  let timerVigia = null;
  let timerPausa = null;
  let ocupado = false;
  let curvaCache = { em: 0, valor: [] };
  const servidor = Boolean(telefonia.servidor);
  const pulados = new Map(); // leadId -> até quando (o servidor recusou: lead mudou)

  const emitir = () => eventos.emit('mudou', estadoPublico());
  const estadoPublico = () => ({ ...s, chamada: s.chamada ? { ...s.chamada, registro: { ...s.chamada.registro } } : null });

  if (servidor) {
    telefonia.aoChamada((linha) => { avancar(linha).catch((e) => console.error(e)); });
    telefonia.aoRemovida((id) => chamadaDesfeita(id));
  } else {
    telefonia.aoAviso((aviso) => { processarAviso(aviso).catch((e) => console.error(e)); });
  }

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
    try {
      await repo.pausas.pausar(motivo, automatica);
      s.pausaNaoGravada = null;
    } catch (erro) {
      if (!servidor || erro.codigo !== 'rede') throw erro;
      // Sem conexão: a pausa vale aqui e é gravada no servidor quando a rede voltar.
      s.pausaNaoGravada = { motivo, automatica };
      agendarRegravarPausa(10000);
    }
    return 'pausado';
  }

  function agendarRegravarPausa(ms) {
    clearTimeout(timerPausa);
    timerPausa = setTimeout(regravarPausa, ms);
  }

  async function regravarPausa() {
    const p = s.pausaNaoGravada;
    if (!p || s.estado !== 'pausado') { s.pausaNaoGravada = null; return; }
    try {
      await repo.pausas.pausar(p.motivo, p.automatica);
      s.pausaNaoGravada = null;
    } catch (erro) {
      if (erro.codigo === 'rede') agendarRegravarPausa(15000);
      else s.pausaNaoGravada = null; // sessão encerrada etc.: a sessão avisa a tela
    }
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

  // Troca a fonte da fila. Vale para a próxima discagem da preditiva.
  function definirFonte(fonte) {
    const nova = fonte === 'dashy' ? 'dashy' : 'bases';
    if (nova === s.fonte) return;
    s.fonte = nova;
    try { localStorage.setItem(chaveFonte(usuario.id), nova); } catch { /* navegador sem armazenamento */ }
    if (s.estado === 'disponivel' && s.modo === 'preditiva' && !s.chamada) {
      limparTimer();
      s.aguardo = null;
      emitir();
      proximo();
      return;
    }
    emitir();
  }

  // ---------------- Fila e discagem ----------------

  async function filaAtual() {
    const [leads, campanhas, config, chamadas, bases] = await Promise.all([
      repo.leads.listar({ donoId: usuario.id, status: ['novo', 'em_tentativa'] }),
      repo.campanhas.listar(),
      repo.config.obter(),
      repo.chamadas.listar({ desde: agora() - 24 * 60 * MIN }),
      repo.bases.listar(),
    ]);
    const ctx = contextoMotor({ agora: agora(), config, chamadas });
    const campanhasPorId = new Map(campanhas.map((c) => [c.id, c]));
    const basesPorId = new Map(bases.map((b) => [b.id, b]));
    const fonte = s.fonte;
    const t = Date.now();
    for (const [id, ate] of pulados) if (ate <= t) pulados.delete(id);
    // Elegíveis agora em cada fonte (para o seletor da tela) e a fila da fonte escolhida.
    const porFonte = { bases: 0, dashy: 0 };
    const ativosPorFonte = { bases: 0, dashy: 0 };
    const daFonte = [];
    for (const l of leads) {
      const g = grupoDoLead(l, basesPorId);
      ativosPorFonte[g]++;
      if (g === fonte) daFonte.push(l);
    }
    for (const l of montarFila(leads, campanhasPorId, ctx).fila) if (!pulados.has(l.id)) porFonte[grupoDoLead(l, basesPorId)]++;
    const r = montarFila(daFonte, campanhasPorId, ctx);
    if (pulados.size) r.fila = r.fila.filter((l) => !pulados.has(l.id));
    return { ...r, ctx, fonte, porFonte, ativosPorFonte };
  }

  async function proximo() {
    if (s.estado !== 'disponivel' || s.modo !== 'preditiva' || s.chamada) return;
    if (ocupado) { agendarProximo(250); return; }
    ocupado = true;
    try {
      const { fila, ctx, proximoLiberado, proximoTurno, fonte, porFonte } = await filaAtual();
      if (s.estado !== 'disponivel' || s.modo !== 'preditiva' || s.chamada) return;
      if (!ctx.turno) {
        s.aguardo = { tipo: 'fora_turno', texto: 'Fora dos turnos de discagem (manhã, tarde e fim do dia).', ate: proximoTurno };
        emitir();
        agendarProximo(30000);
        return;
      }
      if (!fila.length) {
        const outra = fonte === 'dashy' ? 'bases' : 'dashy';
        s.aguardo = {
          tipo: 'sem_leads',
          texto: `Nenhum lead elegível agora na fonte ${GRUPOS_FONTE[fonte].rotulo}.${porFonte[outra] ? ` Há ${porFonte[outra]} elegível(is) em ${GRUPOS_FONTE[outra].rotulo}: troque a fonte em “Próximos da fila”.` : ''}`,
          ate: proximoLiberado,
        };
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
    if (servidor) { await discarNoServidor(lead, modo, campanha); return; }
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
    if (!ch || ch.registro.encerrada_em) return;
    if (!ch.registro.api4com_id) {
      if (servidor) throw new Error('A Api4Com ainda não confirmou esta ligação. Desligue pelo Webphone.');
      return;
    }
    if (!limitador.consumir('POST /calls/hangup').ok) throw new Error('Limite de desligamentos por minuto atingido.');
    if (!servidor) {
      await telefonia.desligar(ch.registro.api4com_id);
      return;
    }
    const r = await telefonia.desligar(ch.registro.id);
    // O fim chega pelo webhook; se demorar, a vigia confere na Api4Com.
    if (s.chamada === ch) agendarVigia(r?.ja_encerrada ? 2000 : 8000);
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
      else if (servidor) agendarVigia(8000);
      return;
    }
    await finalizar(dados, 'sdr');
  }

  async function finalizar(dados, por) {
    const ch = s.chamada;
    if (!ch || ch.finalizando) return;
    if (servidor) { await finalizarNoServidor(ch, dados, por); return; }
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
    await seguirDepoisDaTabulacao(ch);
  }

  async function seguirDepoisDaTabulacao(ch) {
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
    // No servidor a tabulação já deixou o operador disponível.
    if (!servidor) await repo.estado.definir({ estado: 'disponivel', chamada_id: null });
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
    if (servidor) return recuperarNoServidor();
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
    await pausar('queda_conexao', true).catch((e) => console.error(e));
  }

  async function encerrar() {
    limparTimer();
    pararVigia();
    clearTimeout(timerPausa);
    if (s.chamada?.registro.api4com_id && !s.chamada.registro.encerrada_em) {
      await telefonia.desligar(servidor ? s.chamada.registro.id : s.chamada.registro.api4com_id).catch(() => {});
    }
  }

  // ======================= Modo servidor (produção) =======================

  // Campos que só andam para a frente (uma leitura antiga não apaga o que já chegou).
  const MONOTONICOS = ['api4com_id', 'call_ref', 'atendida_em', 'encerrada_em', 'popup_aberto_em', 'tabulado_em', 'tabulacao', 'tabulado_por'];
  function mesclar(registro, linha) {
    for (const [k, v] of Object.entries(linha || {})) {
      if (MONOTONICOS.includes(k) && (v === null || v === undefined) && registro[k] != null) continue;
      registro[k] = v;
    }
  }

  async function discarNoServidor(lead, modo, campanha) {
    const momento = agora();
    const registro = {
      id: uuid(), call_ref: null, api4com_id: null, lead_id: lead.id, usuario_id: usuario.id, campanha_id: lead.campanha_id, modo,
      turno: turnoDe(momento)?.codigo || null, tentativa_n: (lead.tentativas || 0) + 1, ramal: usuario.ramal, bina: usuario.bina,
      telefone: lead.telefone, iniciada_em: momento, atendida_em: null, encerrada_em: null, duracao_seg: 0, retorno: null,
      hangup_cause: null, caixa_postal: false, custo: 0, popup_aberto_em: modo === 'manual' ? momento : null, tabulacao: null,
      tabulado_por: null, observacao: null, agendado_para: null, tabulado_em: null,
    };
    const leadDiscado = { ...lead, tentativas: registro.tentativa_n, status: lead.status === 'novo' ? 'em_tentativa' : lead.status, ultima_tentativa_em: momento };
    const ch = { registro, lead: leadDiscado, campanha, popupAberto: modo === 'manual', tabulacaoPendente: null, caixaPostalDetectada: false, visto: {}, confirmada: false };
    s.estado = 'discando';
    s.chamada = ch;
    emitir();
    try {
      const { chamada } = await telefonia.discar({ chamadaId: registro.id, leadId: lead.id, modo });
      if (s.chamada !== ch) return;
      ch.confirmada = true;
      mesclar(ch.registro, chamada);
      if (s.estado === 'discando') s.estado = 'chamando';
      emitir();
      if (!ch.registro.encerrada_em) agendarVigia(ch.registro.atendida_em ? 300000 : 45000);
      await avancar(chamada);
    } catch (erro) {
      await falhaNoServidor(erro, ch, lead);
    }
  }

  async function falhaNoServidor(erro, ch, lead) {
    const acao = erro.acao || (erro.status === 0 ? 'rede' : 'pausar');
    if (acao === 'aguardar_evento' || acao === 'rede') {
      // Sem resposta (da Api4Com ou do servidor): a ligação pode ter saído. Nada de
      // discar de novo; a vigia confere na Api4Com e segue quando souber.
      if (s.chamada !== ch) return;
      if (erro.chamada) { ch.confirmada = true; mesclar(ch.registro, erro.chamada); }
      s.estado = 'chamando';
      s.aviso = { tipo: 'erro', status: erro.status, texto: acao === 'rede' ? 'Sem conexão com o servidor. Conferindo se a ligação saiu…' : erro.message };
      emitir();
      agendarVigia(acao === 'rede' ? 5000 : 30000);
      return;
    }
    // A ligação não saiu (o servidor já desfez a chamada e a tentativa).
    if (s.chamada === ch) s.chamada = null;
    pararVigia();
    s.aviso = { tipo: 'erro', status: erro.api4com ?? erro.status, texto: erro.message };
    s.estado = 'disponivel';
    const seguir = (ms) => { emitir(); if (s.modo === 'preditiva') agendarProximo(ms); };
    if (acao === 'aguardar') {
      const seg = erro.resetSeg || 30;
      limitador.bloquear('POST /calls', seg);
      s.aguardo = { tipo: 'limite', texto: `Limite de ligações por minuto do ramal. Aguardando ${seg} s.`, ateReal: Date.now() + seg * 1000 };
      seguir(seg * 1000 + 200);
      return;
    }
    if (acao === 'repetir') { seguir(5000); return; }
    if (acao === 'pular' || acao === 'pular_lead') {
      // 422 (número inválido, já marcado no servidor) ou o lead mudou: segue para o próximo.
      if (acao === 'pular_lead') { pulados.set(lead.id, Date.now() + 2 * MIN); s.aviso = null; }
      await telefonia.recarregarLead(lead.id).catch(() => null);
      seguir(300);
      return;
    }
    if (acao === 'conferir') {
      // Já há uma ligação aberta no servidor (outra aba ou aviso perdido).
      emitir();
      await recuperarNoServidor();
      return;
    }
    if (acao === 'sessao' || acao === 'sair') {
      emitir();
      eventos.emit('conferir-sessao', {});
      return;
    }
    if (erro.status === 401 || erro.api4com === 401 || erro.codigo === 'token') telefonia.invalidarToken();
    await pausar('erro_telefonia', true).catch((e) => console.error(e));
  }

  // Uma mudança na linha da chamada (Realtime, conferência ou resposta do servidor).
  async function avancar(linha) {
    const ch = s.chamada;
    if (!ch || !linha || ch.registro.id !== linha.id) return;
    ch.confirmada = true;
    mesclar(ch.registro, linha);
    const r = ch.registro;
    if (r.tabulado_em) {
      // Tabulada no servidor: pelo sistema (sem atendimento) ou em outra aba.
      if (!ch.finalizando && !ch.visto.tabulou) {
        ch.visto.tabulou = true;
        await concluirNoServidor(ch, { por: r.tabulado_por || 'sistema' });
      }
      return;
    }
    if (r.atendida_em && !ch.visto.atendeu) {
      ch.visto.atendeu = true;
      ch.popupAberto = true;
      if (!r.encerrada_em) {
        s.estado = 'em_ligacao';
        s.aviso = null;
        agendarVigia(300000);
      }
      emitir();
      eventos.emit('atendeu', estadoPublico());
    }
    if (r.encerrada_em && !ch.visto.desligou) {
      ch.visto.desligou = true;
      if (r.caixa_postal && r.atendida_em) ch.caixaPostalDetectada = true;
      if (ch.tabulacaoPendente) {
        await finalizar(ch.tabulacaoPendente, 'sdr');
        return;
      }
      if (!ch.popupAberto) {
        // Sem atendimento: o servidor tabula sozinho e a tela segue quando a
        // tabulação chegar (zero-wait). Se demorar, a vigia pede a conferência.
        s.ultimas = [{ lead: ch.lead, retorno: r.retorno, momento: r.encerrada_em, custo: r.custo }, ...s.ultimas].slice(0, 6);
        emitir();
        agendarVigia(8000);
        return;
      }
      s.estado = 'pos_atendimento';
      pararVigia();
      emitir();
      return;
    }
    emitir();
  }

  async function finalizarNoServidor(ch, dados, por) {
    ch.finalizando = true;
    try {
      const r = await telefonia.tabular({
        chamadaId: ch.registro.id, tabulacao: dados.tabulacao, observacao: dados.observacao,
        agendadoPara: dados.agendadoPara, caixaPostal: Boolean(ch.marcadaCaixaPostal),
      });
      mesclar(ch.registro, r.chamada);
      ch.visto.tabulou = true;
      await concluirNoServidor(ch, { lead: r.lead, transbordo: r.transbordo, por: r.ja_tabulada ? (ch.registro.tabulado_por || por) : por });
    } catch (erro) {
      ch.finalizando = false;
      if (erro.codigo === 'em_andamento') {
        // O servidor ainda não recebeu o fim: espera o aviso (ou a conferência).
        ch.tabulacaoPendente = dados;
        ch.visto.desligou = false;
        emitir();
        agendarVigia(8000);
        return;
      }
      throw erro;
    }
  }

  async function concluirNoServidor(ch, { lead = null, transbordo = null, por }) {
    if (s.chamada !== ch || ch.concluida) return;
    ch.concluida = true;
    pararVigia();
    s.chamada = null;
    const leadNovo = lead || (await telefonia.recarregarLead(ch.lead.id).catch(() => null)) || ch.lead;
    const item = transbordo || telefonia.transbordoPendente(ch.lead.id, ch.registro.encerrada_em);
    eventos.emit('tabulada', { registro: { ...ch.registro }, lead: leadNovo, transbordo: item, por });
    await seguirDepoisDaTabulacao(ch);
  }

  // A chamada sumiu do banco: a ligação não chegou a sair (o servidor desfez).
  function chamadaDesfeita(id) {
    const ch = s.chamada;
    if (!ch || ch.registro.id !== id || s.estado === 'discando' || ch.registro.atendida_em) return;
    encerrarSemLigacao(ch);
  }

  function encerrarSemLigacao(ch) {
    if (s.chamada !== ch) return;
    pararVigia();
    s.chamada = null;
    s.aviso = { tipo: 'erro', texto: 'A ligação não chegou a sair. A tentativa não foi contada.' };
    if (s.estado !== 'pausado') s.estado = 'disponivel';
    emitir();
    if (s.estado === 'disponivel' && s.modo === 'preditiva') agendarProximo(2000);
  }

  // ---------- Vigia: aviso perdido ou atrasado ----------

  function agendarVigia(ms) {
    const ch = s.chamada;
    if (!ch) return;
    clearTimeout(timerVigia);
    ch.vigiaMs = ms;
    timerVigia = setTimeout(() => { vigiar(ch).catch((e) => console.error(e)); }, ms);
  }

  function pararVigia() {
    clearTimeout(timerVigia);
    timerVigia = null;
  }

  async function vigiar(ch) {
    if (s.chamada !== ch) return;
    let r = null;
    try {
      r = await telefonia.conferir();
    } catch (e) {
      console.warn('[discador] conferência falhou:', e.message);
    }
    if (s.chamada !== ch) return;
    if (r) {
      if ((r.desfeitas || []).includes(ch.registro.id) || (!ch.confirmada && !telefonia.chamada(ch.registro.id))) {
        encerrarSemLigacao(ch);
        return;
      }
      const linha = telefonia.chamada(ch.registro.id);
      if (linha) await avancar(linha);
    }
    if (s.chamada !== ch) return;
    if (s.estado === 'pos_atendimento' && !ch.tabulacaoPendente) return; // esperando o SDR
    agendarVigia(Math.min((ch.vigiaMs || 8000) * 2, 300000));
  }

  // ---------- Volta à página: ligações abertas ou sem tabulação ----------

  async function recuperarNoServidor() {
    let r = null;
    try {
      r = await telefonia.conferir();
    } catch (e) {
      console.warn('[discador] conferência falhou:', e.message);
    }
    const minhas = (await repo.chamadas.listar({ usuarioId: usuario.id, desde: agora() - 7 * 24 * 60 * MIN }))
      .filter((c) => !c.tabulado_em)
      .sort((a, b) => a.iniciada_em - b.iniciada_em);
    const montar = async (c) => {
      const [campanha, lead] = await Promise.all([repo.campanhas.obter(c.campanha_id), repo.leads.obter(c.lead_id)]);
      if (!campanha || !lead) return null;
      return {
        registro: { ...c }, lead, campanha, popupAberto: Boolean(c.atendida_em || c.popup_aberto_em), tabulacaoPendente: null,
        caixaPostalDetectada: Boolean(c.caixa_postal && c.atendida_em), recuperada: true, confirmada: true,
        visto: { atendeu: Boolean(c.atendida_em), desligou: Boolean(c.encerrada_em) },
      };
    };
    const aberta = minhas.filter((c) => !c.encerrada_em).pop();
    if (aberta && !s.chamada) {
      // A ligação ainda está em andamento (a página foi recarregada no meio dela).
      const ch = await montar(aberta);
      if (ch) {
        s.chamada = ch;
        s.estado = aberta.atendida_em ? 'em_ligacao' : 'chamando';
        emitir();
        agendarVigia(aberta.atendida_em ? 60000 : 15000);
      }
    }
    let paraTabular = 0;
    for (const c of minhas.filter((x) => x.encerrada_em && (x.atendida_em || x.popup_aberto_em))) {
      if (pendentes.some((p) => p.registro.id === c.id)) continue;
      const ch = await montar(c);
      if (ch) { pendentes.push(ch); paraTabular++; }
    }
    if (!s.chamada) await abrirProximaPendente();
    return { fechadas: r?.tabuladas || 0, paraTabular };
  }

  // Conexão de volta: grava a pausa que ficou pendente e confere a ligação.
  function aoReconectar() {
    if (s.pausaNaoGravada) agendarRegravarPausa(500);
    if (servidor && s.chamada && !(s.estado === 'pos_atendimento' && !s.chamada.tabulacaoPendente)) agendarVigia(1500);
  }

  return {
    on: eventos.on,
    estado: estadoPublico,
    play,
    pausar,
    cancelarPausaAgendada,
    definirModo,
    definirFonte,
    filaAtual,
    discarManual,
    desligar,
    tabular,
    marcarCaixaPostal,
    quedaDeConexao,
    recuperarPendentes,
    aoReconectar,
    encerrar,
    // Algo mudou fora do discador (base nova, relógio, lead devolvido): procura de novo já.
    reavaliar() {
      if (s.estado === 'disponivel' && s.modo === 'preditiva' && !s.chamada) agendarProximo(100);
    },
    emPlay: () => s.estado !== 'pausado',
    limparAviso() { s.aviso = null; emitir(); },
  };
}
