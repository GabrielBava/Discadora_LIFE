// Telefonia no servidor: discar, desligar, tabular, conferir e avisos do webhook.
// As regras (custo, novo estado do lead, stop-loss) são as mesmas do navegador:
// os módulos de domínio de public/js rodam aqui sem mudança.

import { randomUUID } from 'node:crypto';
import { GATEWAY, LIMITES } from './ambiente.js';
import { ErroHttp, UUID } from './http.js';
import { ErroApi4com } from './api4com.js';
import { clienteDoUsuario, TEXTO_SEM_TOKEN } from './contexto.js';
import { TABULACAO } from '../../public/js/config.js';
import { gerarCallRef, MIN, HORA, DIA } from '../../public/js/util.js';
import { daLinha, paraLinha, msParaIso } from '../../public/js/dados/formato.js';
import { aplicarResultado } from '../../public/js/dominio/motor.js';
import { custoChamada, curvaPorTentativa } from '../../public/js/dominio/custos.js';
import { avaliarStopLoss, criarItemTransbordo } from '../../public/js/dominio/stoploss.js';
import { retornoDaCausa, lerDataApi, RESPOSTAS_DISCAR } from '../../public/js/telefonia/api4com.js';

const CALL_REF = /^[A-Za-z0-9_-]{1,60}$/;
const iso = (ms) => new Date(ms).toISOString();

// O que o navegador faz com cada erro de negócio do srv_iniciar_chamada.
const ACAO_NEGOCIO = {
  acesso: 'sair', token: 'pausar', ramal: 'pausar', sessao: 'sessao', estado: 'sincronizar',
  em_ligacao: 'conferir', lead: 'pular_lead', trava: 'pular_lead', elegivel: 'pular_lead', limite: 'aguardar',
};

function erroDeNegocio(r) {
  const extra = { codigo: r.erro, acao: ACAO_NEGOCIO[r.erro] || 'pausar' };
  const cabecalhos = {};
  if (r.reset_seg) {
    extra.reset_seg = r.reset_seg;
    cabecalhos['RateLimit-Reset'] = r.reset_seg;
  }
  return new ErroHttp(Number(r.status) || 409, r.mensagem || 'Operação recusada.', extra, cabecalhos);
}

function semToken(motivo) {
  return new ErroHttp(409, TEXTO_SEM_TOKEN[motivo] || TEXTO_SEM_TOKEN.sem_token, { codigo: 'token', acao: 'pausar' });
}

const lerChamada = (ctx, filtro) => ctx.sb.lerUm('chamadas', `${filtro}&select=*`);

// ---------------------------------------------------------------------------
// Discar
// ---------------------------------------------------------------------------
export async function discar(ctx, perfil, { leadId, modo, chamadaId: idPedido = null }) {
  if (!UUID.test(String(leadId || ''))) throw new ErroHttp(400, 'Lead inválido.');
  if (!['preditiva', 'manual'].includes(modo)) throw new ErroHttp(400, 'Modo de discagem inválido.');
  const { api, motivo } = await clienteDoUsuario(ctx, perfil.id);
  if (!api) throw semToken(motivo);

  // O navegador pode mandar o id (o pop-up da manual abre antes da resposta).
  const chamadaId = UUID.test(String(idPedido || '')) ? String(idPedido).toLowerCase() : randomUUID();
  const callRef = gerarCallRef();
  const r = await ctx.sb.rpc('srv_iniciar_chamada', {
    p_usuario: perfil.id, p_chamada: chamadaId, p_lead: leadId, p_modo: modo, p_call_ref: callRef, p_limite: LIMITES.discar,
  });
  if (r?.erro) throw erroDeNegocio(r);
  const chamada = r.chamada;

  try {
    const resposta = await api.discar({ ramal: chamada.ramal, telefone: chamada.telefone, metadata: { gateway: GATEWAY, callRef } });
    const id = resposta?.id ? String(resposta.id).slice(0, 100) : null;
    const atual = id ? await ctx.sb.rpc('srv_chamada_iniciada', { p_chamada: chamadaId, p_api4com_id: id }) : chamada;
    return { chamada: atual || chamada };
  } catch (e) {
    if (e instanceof ErroApi4com && e.status === 0) {
      // Sem resposta: a ligação pode ter saído. Não desfaz; o webhook ou a
      // conferência (GET /calls) fecham a chamada.
      throw new ErroHttp(504, RESPOSTAS_DISCAR[0].texto, { codigo: 'sem_resposta', acao: 'aguardar_evento', chamada });
    }
    const status = e instanceof ErroApi4com ? e.status : 500;
    await ctx.sb.rpc('srv_desfazer_chamada', { p_chamada: chamadaId, p_lead_antes: r.lead_antes, p_invalido: status === 422 }).catch(() => {});
    if (!(e instanceof ErroApi4com)) throw e;

    if (status === 401) await ctx.sb.rpc('srv_token_invalido', { p_usuario: perfil.id }).catch(() => {});
    let texto = RESPOSTAS_DISCAR[status]?.texto || `A Api4Com recusou a ligação (${status}).`;
    if (status === 404) texto = await rebuscarRamal(ctx, perfil.id, api, chamada.ramal);
    const acao = RESPOSTAS_DISCAR[status]?.acao || 'pausar';
    const http = [402, 403, 404, 422, 424, 429, 503].includes(status) ? status : 502;
    throw new ErroHttp(http, texto, { codigo: 'api4com', api4com: status, acao, reset_seg: e.resetSeg || undefined },
      e.resetSeg ? { 'RateLimit-Reset': e.resetSeg } : {});
  }
}

// 404 no POST /calls: o ramal mudou ou foi removido. Busca de novo e guarda.
async function rebuscarRamal(ctx, usuarioId, api, ramalAntigo) {
  try {
    const novo = await api.ramal();
    if (!novo) return 'Ramal não encontrado na Api4Com: o usuário está sem ramal vinculado. Fale com o administrador da conta Api4Com.';
    const cred = (await ctx.sb.rpc('srv_credenciais', { p_usuario: usuarioId }))?.[0];
    await ctx.sb.rpc('srv_atualizar_integracao', {
      p_usuario: usuarioId, p_ramal: novo.ramal, p_sip_dominio: novo.dominio, p_integracao_id: cred?.integracao_id ?? null,
    });
    return novo.ramal !== ramalAntigo
      ? `O ramal mudou na Api4Com (agora ${novo.ramal}) e já foi atualizado. Dê Play de novo.`
      : RESPOSTAS_DISCAR[404].texto;
  } catch {
    return RESPOSTAS_DISCAR[404].texto;
  }
}

// ---------------------------------------------------------------------------
// Desligar
// ---------------------------------------------------------------------------
export async function desligar(ctx, perfil, { chamadaId }) {
  if (!UUID.test(String(chamadaId || ''))) throw new ErroHttp(400, 'Chamada inválida.');
  const ch = await lerChamada(ctx, `id=eq.${chamadaId}`);
  if (!ch || ch.usuario_id !== perfil.id) throw new ErroHttp(404, 'Chamada não encontrada.');
  if (ch.encerrada_em) return { ja_encerrada: true };
  if (!ch.api4com_id) throw new ErroHttp(409, 'A Api4Com ainda não confirmou esta ligação. Tente de novo em instantes.', { codigo: 'sem_id' });
  const espera = await ctx.sb.rpc('srv_consumir_limite', { p_usuario: perfil.id, p_rota: 'POST /calls/hangup', p_limite: LIMITES.desligar });
  if (Number(espera) > 0) {
    throw new ErroHttp(429, `Limite de desligamentos por minuto atingido. Tente em ${espera} s.`, { codigo: 'limite', reset_seg: espera }, { 'RateLimit-Reset': espera });
  }
  const { api, motivo } = await clienteDoUsuario(ctx, perfil.id);
  if (!api) throw semToken(motivo);
  try {
    await api.desligar(ch.api4com_id);
    return { ok: true };
  } catch (e) {
    if (!(e instanceof ErroApi4com)) throw e;
    if (e.status === 404) return { ja_encerrada: true }; // a chamada já tinha terminado no PABX
    if (e.status === 401) await ctx.sb.rpc('srv_token_invalido', { p_usuario: perfil.id }).catch(() => {});
    throw new ErroHttp(e.status === 429 ? 429 : 502, e.status === 401 ? RESPOSTAS_DISCAR[401].texto : 'A Api4Com não desligou a ligação. Desligue pelo Webphone.',
      { codigo: 'api4com', api4com: e.status, reset_seg: e.resetSeg || undefined });
  }
}

// ---------------------------------------------------------------------------
// Tabular (SDR ou sistema)
// ---------------------------------------------------------------------------
const dataHoraBr = (ms) => new Date(ms).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' });

export async function tabular(ctx, perfil, { chamadaId, tabulacao, observacao = null, agendadoPara = null, caixaPostal = false, por = 'sdr' }) {
  if (!UUID.test(String(chamadaId || ''))) throw new ErroHttp(400, 'Chamada inválida.');
  if (!TABULACAO[tabulacao]) throw new ErroHttp(400, 'Escolha uma tabulação.');
  const linha = await lerChamada(ctx, `id=eq.${chamadaId}`);
  if (!linha || linha.usuario_id !== perfil.id) throw new ErroHttp(404, 'Chamada não encontrada.');
  if (!linha.encerrada_em && !linha.tabulado_em) throw new ErroHttp(409, 'A ligação ainda não terminou.', { codigo: 'em_andamento' });

  let agendado = null;
  if (tabulacao === 'agendou') {
    agendado = typeof agendadoPara === 'number' ? agendadoPara : Date.parse(agendadoPara || '');
    if (!Number.isFinite(agendado)) throw new ErroHttp(400, 'Informe a data do agendamento.');
  }
  const obs = String(observacao || '').trim().slice(0, 2000) || null;

  const [leadLinha, campLinha] = await Promise.all([
    ctx.sb.lerUm('leads', `id=eq.${linha.lead_id}&select=*`),
    ctx.sb.lerUm('campanhas', `id=eq.${linha.campanha_id}&select=*`),
  ]);
  if (!leadLinha || !campLinha) throw new ErroHttp(404, 'Lead ou campanha não encontrados.');
  const registro = daLinha('chamadas', linha);
  const lead = daLinha('leads', leadLinha);
  const campanha = daLinha('campanhas', campLinha);
  const agora = Date.now();

  registro.tabulacao = tabulacao;
  registro.observacao = obs;
  registro.agendado_para = agendado;
  const ajuste = {};
  if (caixaPostal && registro.retorno !== 'caixa_postal') {
    // "É caixa postal": a caixa atende como se fosse gente; o SDR corrige o retorno.
    registro.retorno = 'caixa_postal';
    registro.caixa_postal = true;
    registro.custo = custoChamada(registro, campanha);
    Object.assign(ajuste, { retorno: 'caixa_postal', caixa_postal: true, custo: registro.custo });
  }

  const patch = aplicarResultado(lead, registro, campanha, agora);
  const leadNovo = { ...lead, ...patch };
  const eventos = [];
  if (tabulacao === 'agendou') eventos.push({ tipo: 'agendamento', descricao: `Agendamento para ${dataHoraBr(agendado)}` });

  let curva = null;
  if (campanha.sl_usar_recomendacao) {
    const historico = await ctx.sb.ler('chamadas',
      `campanha_id=eq.${campanha.id}&iniciada_em=gte.${iso(agora - 60 * DIA)}&select=tentativa_n,atendida_em,tabulacao,custo&order=iniciada_em.desc&limit=1000`);
    curva = curvaPorTentativa((historico || []).map((c) => daLinha('chamadas', c)));
  }
  const regra = avaliarStopLoss(leadNovo, campanha, { curva });
  let transbordo = null;
  if (regra) {
    const item = criarItemTransbordo({ lead: leadNovo, campanha, regra, sdrNome: perfil.nome, agora });
    transbordo = { motivo: item.motivo, detalhe: item.detalhe, custo_no_momento: item.custo_no_momento, tentativas: item.tentativas, mensagem: item.mensagem };
    eventos.push({ tipo: 'transbordo', usuario_id: null, descricao: `Enviado para mensagem: ${regra.texto}` });
  }

  const r = await ctx.sb.rpc('srv_tabular', {
    p_usuario: perfil.id,
    p_chamada: chamadaId,
    p_dados: {
      chamada: { tabulacao, observacao: obs, agendado_para: msParaIso(agendado), tabulado_por: por === 'sistema' ? 'sistema' : 'sdr', ...ajuste },
      lead: paraLinha('leads', patch),
      eventos,
      transbordo,
    },
  });
  if (r?.erro) throw erroDeNegocio(r);
  return r;
}

async function tabularPeloSistema(ctx, usuarioId, chamadaId, observacao = null) {
  const perfil = await ctx.sb.lerUm('perfis', `id=eq.${usuarioId}&select=id,nome`);
  if (!perfil) return null;
  return tabular(ctx, perfil, { chamadaId, tabulacao: 'nao_atendeu', observacao, por: 'sistema' });
}

// ---------------------------------------------------------------------------
// Fim da chamada (webhook channel-hangup ou registro do GET /calls)
// ---------------------------------------------------------------------------
const linkGravacao = (url) => (/^https:\/\/\S{1,490}$/.test(String(url || '')) ? String(url) : null);

export function dadosDoAviso(aviso) {
  return {
    atendidaEm: lerDataApi(aviso.answeredAt),
    encerradaEm: lerDataApi(aviso.endedAt),
    duracao: Math.max(0, Math.round(Number(aviso.duration) || 0)),
    causa: aviso.hangupCause ? String(aviso.hangupCause).toUpperCase().slice(0, 60) : null,
    gravacao: linkGravacao(aviso.recordUrl),
  };
}

// GET /calls não traz a hora do atendimento: deduz pelo fim menos a duração.
export function dadosDoRegistro(r) {
  const causa = r.hangup_cause ? String(r.hangup_cause).toUpperCase().slice(0, 60) : null;
  const duracao = Math.max(0, Math.round(Number(r.duration) || 0));
  const encerradaEm = lerDataApi(r.ended_at);
  const atendida = causa === 'NORMAL_CLEARING' && duracao > 0;
  return {
    atendidaEm: atendida && encerradaEm ? encerradaEm - duracao * 1000 : null,
    encerradaEm,
    duracao,
    causa,
    gravacao: linkGravacao(r.record_url),
  };
}

export async function aplicarFim(ctx, usuarioId, callRef, d) {
  const linha = await lerChamada(ctx, `call_ref=eq.${encodeURIComponent(callRef)}&usuario_id=eq.${usuarioId}`);
  if (!linha) return { ignorado: 'chamada_desconhecida' };
  let ch = linha;
  if (!linha.encerrada_em) {
    const campanha = daLinha('campanhas', await ctx.sb.lerUm('campanhas', `id=eq.${linha.campanha_id}&select=*`));
    const atual = daLinha('chamadas', linha);
    const atendidaEm = atual.atendida_em || d.atendidaEm || null;
    const duracao = atendidaEm ? d.duracao : 0;
    const retorno = retornoDaCausa(d.causa, { atendida: Boolean(atendidaEm), duracao });
    const calculada = { ...atual, atendida_em: atendidaEm, duracao_seg: duracao, retorno, caixa_postal: retorno === 'caixa_postal' };
    const custo = custoChamada(calculada, campanha);
    ch = await ctx.sb.rpc('srv_aplicar_fim', {
      p_usuario: usuarioId,
      p_call_ref: callRef,
      p_dados: {
        atendida_em: msParaIso(atendidaEm),
        encerrada_em: msParaIso(d.encerradaEm),
        duracao_seg: duracao,
        retorno,
        hangup_cause: d.causa,
        caixa_postal: calculada.caixa_postal,
        custo,
        gravacao_url: d.gravacao,
      },
    });
  }
  // Preditiva sem atendimento (pop-up nunca abriu): o sistema tabula e o SDR segue (zero-wait).
  if (ch && ch.encerrada_em && !ch.tabulado_em && !ch.atendida_em && !ch.popup_aberto_em) {
    const r = await tabularPeloSistema(ctx, usuarioId, ch.id);
    if (r?.chamada) ch = r.chamada;
  }
  return { chamada: ch };
}

// Aviso do webhook (já conferido: assinatura, gateway e repetição).
export async function processarAviso(ctx, usuarioId, aviso) {
  const callRef = aviso?.metadata?.callRef;
  if (!CALL_REF.test(String(callRef || ''))) return { ignorado: 'sem_callref' };
  if (aviso.eventType === 'channel-answer') {
    const ch = await ctx.sb.rpc('srv_aplicar_atendimento', {
      p_usuario: usuarioId, p_call_ref: callRef, p_atendida_em: msParaIso(lerDataApi(aviso.startedAt)),
    });
    return { chamada: ch?.id ? ch : null };
  }
  if (aviso.eventType === 'channel-hangup') return aplicarFim(ctx, usuarioId, callRef, dadosDoAviso(aviso));
  return { ignorado: 'tipo' };
}

// Só o necessário para auditoria: sem o número discado e sem o link da gravação.
export function resumoDoAviso(aviso) {
  const r = {};
  for (const k of ['version', 'eventType', 'id', 'direction', 'startedAt', 'answeredAt', 'endedAt', 'duration', 'hangupCause', 'hangupCauseCode']) {
    if (aviso[k] !== undefined) r[k] = typeof aviso[k] === 'string' ? aviso[k].slice(0, 100) : aviso[k];
  }
  r.metadata = { gateway: aviso.metadata?.gateway, callRef: aviso.metadata?.callRef };
  return r;
}

// ---------------------------------------------------------------------------
// Conferir: ligações que ficaram abertas (aviso perdido, página fechada,
// POST /calls sem resposta). Usa o GET /calls do próprio usuário.
// ---------------------------------------------------------------------------
export async function conferir(ctx, perfil) {
  const agora = Date.now();
  const lista = () => ctx.sb.ler('chamadas', `usuario_id=eq.${perfil.id}&tabulado_em=is.null&iniciada_em=gte.${iso(agora - 7 * DIA)}&select=*&order=iniciada_em.asc`);
  const resultado = { fechadas: 0, desfeitas: [], tabuladas: 0, abertas: [], pendentes: [] };
  const abertas = (await lista()).filter((c) => !c.encerrada_em);

  if (abertas.length) {
    // consultou = a lista da Api4Com foi lida para todas as abertas (sem ela, nada é desfeito).
    let registros = [];
    let consultou = false;
    const { api } = await clienteDoUsuario(ctx, perfil.id);
    const consultar = async (filtro) => {
      const espera = Number(await ctx.sb.rpc('srv_consumir_limite', { p_usuario: perfil.id, p_rota: 'GET /calls', p_limite: LIMITES.consultar }));
      if (espera > 0) throw new ErroHttp(429, 'limite');
      return api.chamadas(filtro);
    };
    if (api) {
      try {
        const ids = abertas.map((c) => c.api4com_id).filter(Boolean);
        if (ids.length) registros = await consultar({ where: { id: { inq: ids } }, limit: ids.length + 5 });
        const faltam = abertas.filter((c) => !registros.some((r) => String(r.id) === c.api4com_id || r?.metadata?.callRef === c.call_ref));
        if (faltam.length) {
          const desde = Math.min(...faltam.map((c) => Date.parse(c.iniciada_em))) - 2 * MIN;
          registros = registros.concat(await consultar({ where: { started_at: { gte: iso(desde) } }, order: 'started_at DESC', limit: 100 }));
        }
        consultou = true;
      } catch (e) {
        if (e instanceof ErroApi4com && e.status === 401) await ctx.sb.rpc('srv_token_invalido', { p_usuario: perfil.id }).catch(() => {});
      }
    }

    for (const c of abertas) {
      const reg = registros.find((r) => (c.api4com_id && String(r.id) === c.api4com_id) || r?.metadata?.callRef === c.call_ref);
      const idade = agora - Date.parse(c.iniciada_em);
      try {
        if (reg && (reg.ended_at || reg.hangup_cause)) {
          await aplicarFim(ctx, perfil.id, c.call_ref, dadosDoRegistro(reg));
          resultado.fechadas++;
        } else if (!reg && consultou && !c.api4com_id && !c.atendida_em && idade > 3 * MIN) {
          // Sem id e fora da lista da Api4Com: a ligação não chegou a sair.
          await ctx.sb.rpc('srv_desfazer_chamada', { p_chamada: c.id, p_lead_antes: {}, p_invalido: false });
          resultado.desfeitas.push(c.id);
        } else if (!c.atendida_em && ((!reg && consultou && idade > 10 * MIN) || idade > 30 * MIN)) {
          // A Api4Com aceitou, mas o fim nunca apareceu: fecha como falha.
          await aplicarFim(ctx, perfil.id, c.call_ref, { atendidaEm: null, encerradaEm: agora, duracao: 0, causa: null, gravacao: null });
          resultado.fechadas++;
        } else if (c.atendida_em && idade > 4 * HORA) {
          // Atendida há mais de 4 h sem fim: fecha no limite de 1 h de conversa.
          const atendida = Date.parse(c.atendida_em);
          await aplicarFim(ctx, perfil.id, c.call_ref, {
            atendidaEm: atendida, encerradaEm: Math.min(agora, atendida + HORA), duracao: Math.round(Math.min(agora - atendida, HORA) / 1000),
            causa: 'NORMAL_CLEARING', gravacao: null,
          });
          resultado.fechadas++;
        }
      } catch (e) {
        console.error('[conferir] falha ao fechar chamada:', e?.name, e?.status || '');
      }
    }
  }

  // Encerradas sem atendimento e sem tabulação (ex.: a tabulação automática falhou).
  for (const c of await lista()) {
    if (c.encerrada_em && !c.atendida_em && !c.popup_aberto_em) {
      try {
        await tabularPeloSistema(ctx, perfil.id, c.id);
        resultado.tabuladas++;
      } catch (e) {
        console.error('[conferir] falha na tabulação automática:', e?.name, e?.status || '');
      }
    }
  }
  const restantes = await lista();
  resultado.abertas = restantes.filter((c) => !c.encerrada_em);
  resultado.pendentes = restantes.filter((c) => c.encerrada_em);
  return resultado;
}

// ---------------------------------------------------------------------------
// Saúde do posto (token, ramal e webhook do próprio usuário)
// ---------------------------------------------------------------------------
// Webphone interno: domínio, ramal e senha SIP do próprio usuário, buscados na
// Api4Com com o token dele. Nada disso é gravado; a resposta não vai para cache.
const DOMINIO_SIP = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
export async function credenciaisWebphone(ctx, perfil) {
  const { api, motivo } = await clienteDoUsuario(ctx, perfil.id);
  if (!api) throw new ErroHttp(409, TEXTO_SEM_TOKEN[motivo] || TEXTO_SEM_TOKEN.sem_token, { codigo: 'token' });
  let sip;
  try {
    sip = await api.credenciaisSip();
  } catch (e) {
    if (e instanceof ErroApi4com && e.status === 401) {
      await ctx.sb.rpc('srv_token_invalido', { p_usuario: perfil.id }).catch(() => {});
      throw new ErroHttp(409, 'A Api4Com recusou o token (removido, vencido ou a senha foi trocada). Cadastre um token novo.', { codigo: 'token' });
    }
    throw new ErroHttp(502, `A Api4Com não respondeu ao buscar o ramal (${e?.status || 'sem resposta'}). Tente de novo em instantes.`);
  }
  if (!sip) throw new ErroHttp(409, 'Este usuário ainda não tem ramal na Api4Com (no convite com plano, o ramal só aparece depois do pagamento).', { codigo: 'ramal' });
  if (!sip.dominio || !DOMINIO_SIP.test(sip.dominio) || !sip.senha) {
    throw new ErroHttp(409, 'A Api4Com não informou o domínio ou a senha do ramal. Use a extensão Webphone Api4Com por enquanto.', { codigo: 'ramal' });
  }
  return { ramal: sip.ramal, dominio: sip.dominio.toLowerCase(), senha: sip.senha, servidor: `wss://${sip.dominio.toLowerCase()}:6443` };
}

export async function saude(ctx, perfil, urlWebhook) {
  const r = {
    token: { ok: false, texto: '' },
    ramal: { ok: false, texto: '' },
    webhook: { ok: false, texto: '' },
  };
  const { cred, api, motivo } = await clienteDoUsuario(ctx, perfil.id);
  if (!api) {
    r.token.texto = TEXTO_SEM_TOKEN[motivo] || TEXTO_SEM_TOKEN.sem_token;
    r.ramal.texto = 'Depende do token.';
    r.webhook.texto = 'Depende do token.';
    return r;
  }
  try {
    const eu = await api.eu();
    r.token = { ok: true, texto: `Token de ${eu?.name || eu?.email || 'usuário Api4Com'}.`, nome: eu?.name || null };
    await ctx.sb.rpc('srv_token_validado', { p_usuario: perfil.id, p_api4com_nome: eu?.name || eu?.email || null });
  } catch (e) {
    if (e instanceof ErroApi4com && e.status === 401) {
      await ctx.sb.rpc('srv_token_invalido', { p_usuario: perfil.id }).catch(() => {});
      r.token.texto = 'A Api4Com recusou o token (removido, vencido ou a senha foi trocada). Cadastre um token novo.';
      r.ramal.texto = 'Depende do token.';
      r.webhook.texto = 'Depende do token.';
      return r;
    }
    // A Api4Com não respondeu (rede, 429, 5xx): vale o que já foi validado antes.
    const status = e?.status || 'sem resposta';
    if (perfil.token_status === 'valido') {
      r.token = { ok: true, texto: `Token válido no último teste (a Api4Com não respondeu agora: ${status}).` };
      r.ramal = cred.ramal
        ? { ok: true, texto: `Ramal ${cred.ramal} (guardado).`, ramal: cred.ramal }
        : { ok: false, texto: 'Ramal não encontrado. Tente de novo em instantes.' };
      r.webhook = cred.integracao_id != null
        ? { ok: true, texto: 'Webhook configurado (guardado).' }
        : { ok: false, texto: 'Webhook ainda não configurado. Tente de novo em instantes.' };
    } else {
      r.token.texto = `Não foi possível validar o token agora (${status}). Tente de novo.`;
      r.ramal.texto = 'Depende do token.';
      r.webhook.texto = 'Depende do token.';
    }
    return r;
  }

  let ramal = cred.ramal || null;
  let dominio = cred.sip_dominio || null;
  try {
    const achado = await api.ramal();
    if (achado) {
      ramal = achado.ramal;
      dominio = achado.dominio;
      r.ramal = { ok: true, texto: `Ramal ${achado.ramal}.`, ramal: achado.ramal };
    } else {
      ramal = null;
      r.ramal.texto = 'O usuário ainda não tem ramal na Api4Com (no convite com plano, o ramal só aparece depois do pagamento).';
    }
  } catch (e) {
    r.ramal = { ok: Boolean(ramal), texto: ramal ? `Ramal ${ramal} (guardado; a Api4Com não respondeu agora).` : 'Não foi possível buscar o ramal agora.', ramal };
  }

  let integracaoId = cred.integracao_id ?? null;
  if (!urlWebhook) {
    r.webhook.texto = 'Endereço do site desconhecido: defina APP_URL na Vercel.';
  } else {
    try {
      const atual = await api.integracao(GATEWAY);
      const certo = atual?.webhook && atual?.metadata?.webhookUrl === urlWebhook
        && (atual?.metadata?.webhookTypes || []).includes('channel-hangup');
      if (certo) {
        integracaoId = atual.id ?? integracaoId;
      } else {
        integracaoId = await api.configurarWebhook(GATEWAY, urlWebhook);
      }
      r.webhook = { ok: integracaoId !== null, texto: integracaoId !== null ? (certo ? 'Webhook configurado.' : 'Webhook configurado agora.') : 'A Api4Com não devolveu a integração.' };
    } catch (e) {
      r.webhook = integracaoId !== null
        ? { ok: true, texto: `Webhook configurado (guardado; a Api4Com não respondeu agora: ${e?.status || 'sem resposta'}).` }
        : { ok: false, texto: `Não foi possível conferir o webhook (${e?.status || 'sem resposta'}).` };
    }
  }
  if (ramal !== cred.ramal || dominio !== cred.sip_dominio || integracaoId !== (cred.integracao_id ?? null)) {
    await ctx.sb.rpc('srv_atualizar_integracao', { p_usuario: perfil.id, p_ramal: ramal, p_sip_dominio: dominio, p_integracao_id: integracaoId });
  }
  return r;
}
