// Ficha do lead (gaveta) e a esteira cronológica, usadas também pelo pop-up.

import { html, dataHora, diaSemana, telefone, moeda, duracao, hora } from '../util.js';
import { TRAVAS, DDDS, RETORNOS } from '../config.js';
import { montarEsteira } from '../dominio/esteira.js';
import { curvaPorTentativa, recomendacaoLead } from '../dominio/custos.js';
import { criarItemTransbordo } from '../dominio/stoploss.js';
import { textoHoraLocal } from '../dominio/turnos.js';
import { agora } from '../relogio.js';
import { icone } from './icones.js';
import { abrirGaveta, toast, pilulaStatus, aviso, confirmar } from './componentes.js';

// ---------- Esteira ----------

export function htmlEsteira(itens) {
  if (!itens.length) return html`<p class="fraco">Sem histórico ainda.</p>`;
  return html`<ol class="esteira">${itens.map((i) => {
    if (i.tipo === 'ligacao') {
      const contato = i.duracao !== null && ['conversou', 'agendou', 'descartar'].includes(i.tabulacaoCodigo);
      return html`<li class="${contato ? 'contato' : 'lig'}">
        <div class="quando">${diaSemana(i.momento)} ${dataHora(i.momento)} · ${i.turno}</div>
        <div class="titulo">${i.tentativa}ª tentativa · ${i.modo} · ${i.retorno}${i.caixaPostal && i.retorno !== 'Caixa postal' ? ' (caixa postal)' : ''}</div>
        <div class="meta">
          <span>${icone('usuario', 'p')} ${i.operador}</span>
          ${i.duracao !== null ? html`<span>Falou ${duracao(i.duracao)}</span>` : ''}
          <span>Custo ${moeda(i.custo)}</span>
          ${i.tabulacao ? html`<span>Tabulação: <strong>${i.tabulacao}</strong>${i.porSistema ? ' (sistema)' : ''}</span>` : html`<span class="pilula atencao">Sem tabulação</span>`}
          ${i.agendadoPara ? html`<span>${icone('calendario', 'p')} ${dataHora(i.agendadoPara)}</span>` : ''}
          ${i.causa ? html`<span class="fraco">PABX: ${i.causa}</span>` : ''}
        </div>
        ${i.observacao ? html`<div class="obs">${i.observacao}</div>` : ''}
      </li>`;
    }
    return html`<li class="evento"><div class="quando">${diaSemana(i.momento)} ${dataHora(i.momento)} · ${i.operador}</div><div class="titulo">${i.descricao}</div></li>`;
  })}</ol>`;
}

// ---------- Curva de tentativas (cache de 1 min) ----------

let cacheCurva = { em: 0, dono: null, valor: [] };
export async function curvaDoUsuario(ctx) {
  if (Date.now() - cacheCurva.em > 60000 || cacheCurva.dono !== ctx.usuario.id) {
    cacheCurva = { em: Date.now(), dono: ctx.usuario.id, valor: curvaPorTentativa(await ctx.repo.chamadas.listar()) };
  }
  return cacheCurva.valor;
}

export function htmlRecomendacao(rec) {
  if (rec.custoEsperado === null) return aviso(html`<strong>Ligar × mensagem:</strong> ${rec.texto}`, 'info');
  return aviso(html`<strong>${rec.migrar ? 'Mensagem sai mais barato' : 'Ligar ainda compensa'}:</strong> ${rec.texto}`, rec.migrar ? 'atencao' : 'bom');
}

export function htmlFicha(lead, { campanha, base, dono }) {
  const uf = DDDS[lead.ddd]?.[0] || '';
  return html`<dl class="ficha">
    <div><dt>Telefone</dt><dd>${telefone(lead.telefone)} <span class="fraco">· DDD ${lead.ddd} ${uf} · lá ${textoHoraLocal(agora(), lead.ddd)}</span></dd></div>
    <div><dt>E-mail</dt><dd>${lead.email || '—'}</dd></div>
    <div><dt>Campanha</dt><dd>${campanha?.nome || '—'}</dd></div>
    <div><dt>Origem</dt><dd>${lead.origem || '—'}</dd></div>
    <div><dt>Base</dt><dd>${base?.nome || '—'}</dd></div>
    ${dono ? html`<div><dt>Dono</dt><dd>${dono}</dd></div>` : ''}
    ${lead.observacao ? html`<div><dt>Observação</dt><dd>${lead.observacao}</dd></div>` : ''}
    <div><dt>Entrou em</dt><dd>${dataHora(lead.criado_em)}</dd></div>
  </dl>`;
}

export function htmlTravas(lead, { desabilitar = false } = {}) {
  return html`<div style="display:grid;gap:8px">
    <span class="rotulo">Travas de discagem</span>
    <label class="check"><input type="checkbox" data-trava="nao_ligar" ${(lead.travas || []).includes('nao_ligar') ? 'checked' : ''} ${desabilitar ? 'disabled' : ''}> ${TRAVAS.nao_ligar}</label>
    <label class="check"><input type="checkbox" data-trava="nao_perturbe" ${(lead.travas || []).includes('nao_perturbe') ? 'checked' : ''} ${desabilitar ? 'disabled' : ''}> ${TRAVAS.nao_perturbe}</label>
    ${(lead.travas || []).includes('numero_invalido') ? html`<span class="pilula critico">${icone('alerta', 'p')} ${TRAVAS.numero_invalido} (PABX)</span>` : ''}
  </div>`;
}

// ---------- Gaveta do lead ----------

export async function abrirLead(ctx, leadId) {
  const { repo } = ctx;
  const g = abrirGaveta({ titulo: 'Lead', corpo: html`<p class="fraco">Carregando…</p>`, larga: true });

  async function render() {
    const lead = await repo.leads.obter(leadId);
    if (!lead) { g.atualizar(aviso('Lead não encontrado ou sem permissão (RLS).', 'critico')); return; }
    const [campanha, bases, chamadas, eventos, transbordos] = await Promise.all([
      repo.campanhas.obter(lead.campanha_id), repo.bases.listar(), repo.chamadas.doLead(lead.id), repo.eventos.doLead(lead.id), repo.transbordo.listar(),
    ]);
    const nomes = ctx.nomes();
    const base = bases.find((b) => b.id === lead.base_id);
    const pendente = transbordos.find((t) => t.lead_id === lead.id && t.status === 'pendente');
    const emDiscagem = ['novo', 'em_tentativa'].includes(lead.status);
    const rec = emDiscagem && campanha ? recomendacaoLead(lead, campanha, await curvaDoUsuario(ctx)) : null;
    const itens = montarEsteira({ chamadas, eventos, nomes });
    const sdr = Boolean(ctx.discador);
    const travado = (lead.travas || []).length > 0;
    const ultima = [...chamadas].sort((a, b) => b.iniciada_em - a.iniciada_em)[0];

    g.el.querySelector('.cab h2').textContent = lead.nome;
    g.atualizar(html`
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        ${pilulaStatus(lead.status)}
        ${lead.agendado_para ? html`<span class="pilula bom">${icone('calendario', 'p')} ${dataHora(lead.agendado_para)}</span>` : ''}
        ${travado ? html`<span class="pilula critico">${icone('cadeado', 'p')} Com trava</span>` : ''}
      </div>
      ${htmlFicha(lead, { campanha, base, dono: ctx.usuario.papel === 'admin' ? nomes.get(lead.dono_id) : null })}
      <div class="kpis" style="grid-template-columns:repeat(3,minmax(0,1fr))">
        <div class="kpi"><span class="rotulo-kpi">Tentativas</span><span class="valor num">${lead.tentativas || 0}<span class="fraco" style="font-size:15px"> / ${campanha?.max_tentativas ?? '—'}</span></span><span class="det">${lead.caixas_postais_seguidas ? `${lead.caixas_postais_seguidas} caixa(s) postal(is) seguida(s)` : 'desde a importação'}</span></div>
        <div class="kpi"><span class="rotulo-kpi">Custo acumulado</span><span class="valor num">${moeda(lead.custo_acumulado)}</span><span class="det">${lead.teve_contato ? 'já teve contato' : 'sem contato até agora'}</span></div>
        <div class="kpi"><span class="rotulo-kpi">Último retorno do PABX</span><span class="valor" style="font-size:18px">${RETORNOS[lead.ultimo_retorno]?.rotulo || '—'}</span><span class="det">${ultima ? dataHora(ultima.iniciada_em) : 'nunca discado'}${lead.proxima_tentativa_em && lead.proxima_tentativa_em > agora() ? ` · próxima após ${hora(lead.proxima_tentativa_em)}` : ''}</span></div>
      </div>
      ${rec ? htmlRecomendacao(rec) : ''}
      ${pendente ? aviso(html`<strong>No transbordo:</strong> ${pendente.detalhe || ''} A mensagem está na fila de transbordo.`, 'atencao') : ''}
      ${htmlTravas(lead)}
      <div class="grupo-botoes">
        ${sdr && emDiscagem ? html`<button type="button" class="btn sucesso" data-acao="ligar" ${travado ? 'disabled' : ''}>${icone('fone', 'p')} Ligar agora (manual)</button>` : ''}
        ${emDiscagem && !pendente ? html`<button type="button" class="btn" data-acao="transbordo">${icone('mensagem', 'p')} Enviar para mensagem</button>` : ''}
        ${pendente ? html`<button type="button" class="btn" data-acao="devolver" data-id="${pendente.id}">${icone('desfazer', 'p')} Devolver para a discagem</button>` : ''}
      </div>
      <div>
        <h3 style="font-size:15px;margin-bottom:10px">Esteira <span class="fraco">(${itens.length})</span></h3>
        ${htmlEsteira(itens)}
      </div>`);
  }

  g.el.addEventListener('change', async (e) => {
    const t = e.target;
    if (!t.dataset.trava) return;
    try {
      await repo.leads.alternarTrava(leadId, t.dataset.trava, t.checked);
      toast(t.checked ? `Trava “${TRAVAS[t.dataset.trava]}” adicionada.` : `Trava “${TRAVAS[t.dataset.trava]}” removida.`, 'info');
      render();
    } catch (err) {
      toast(err.message, 'critico');
      render();
    }
  });

  g.el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-acao]');
    if (!b) return;
    try {
      if (b.dataset.acao === 'ligar') {
        g.fechar();
        await ctx.discador.discarManual(leadId);
      }
      if (b.dataset.acao === 'transbordo') {
        const ok = await confirmar({ titulo: 'Enviar para mensagem?', texto: 'O lead sai da discagem e entra na fila de transbordo, com a mensagem da campanha.', ok: 'Enviar' });
        if (!ok) return;
        await enviarParaTransbordo(ctx, leadId);
        toast('Lead enviado para o transbordo.', 'bom');
        render();
      }
      if (b.dataset.acao === 'devolver') {
        await repo.transbordo.tratar(b.dataset.id, 'devolvido');
        ctx.discador?.reavaliar();
        toast('Lead devolvido para a discagem.', 'bom');
        render();
      }
    } catch (err) {
      toast(err.message, 'atencao');
    }
  });

  render();
  return g;
}

export async function enviarParaTransbordo(ctx, leadId, regra = { motivo: 'manual', texto: 'Enviado manualmente para mensagem.' }) {
  const { repo } = ctx;
  const lead = await repo.leads.obter(leadId);
  const campanha = await repo.campanhas.obter(lead.campanha_id);
  const ja = (await repo.transbordo.listar()).some((t) => t.lead_id === leadId && t.status === 'pendente');
  if (ja) throw new Error('Este lead já está na fila de transbordo.');
  const dono = ctx.nomes().get(lead.dono_id) || ctx.usuario.nome;
  const item = criarItemTransbordo({ lead, campanha, regra, sdrNome: dono, agora: agora() });
  await repo.transbordo.criar(item);
  await repo.leads.atualizar(lead.id, { status: 'transbordo', proxima_tentativa_em: null });
  await repo.eventos.criar({ lead_id: lead.id, tipo: 'transbordo', descricao: `Enviado para mensagem: ${regra.texto}` });
  return item;
}

