// Pop-up do lead no estilo CRM: abre quando a ligação é atendida (preditiva) ou
// ao discar (manual). Só fecha com a tabulação. Teclas 1 a 4 escolhem a
// tabulação e Ctrl+Enter salva.

import { html, montar, telefone, moeda, duracao, dataHora, preencherModelo, primeiroNome } from '../util.js';
import { TABULACOES, TABULACAO, RETORNOS, TURNO } from '../config.js';
import { agora } from '../relogio.js';
import { montarEsteira } from '../dominio/esteira.js';
import { recomendacaoLead } from '../dominio/custos.js';
import { icone } from './icones.js';
import { toast, avatar, aviso } from './componentes.js';
import { htmlEsteira, htmlFicha, htmlTravas, htmlRecomendacao, curvaDoUsuario } from './lead.js';

const p2 = (n) => String(n).padStart(2, '0');
function valorDataLocal(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}T${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

export function criarPopup(ctx) {
  const { discador, repo } = ctx;
  let aberto = null; // { id, veu, el, sel, sugerida }

  discador.on('mudou', sincronizar);
  discador.on('tabulada', ({ registro, lead, transbordo, por }) => {
    if (por === 'sdr') toast(`Tabulado: ${TABULACAO[registro.tabulacao]?.rotulo} · ${lead.nome}`, 'bom');
    if (transbordo) toast(`Stop-loss: ${lead.nome} saiu da discagem e foi para o transbordo. ${transbordo.detalhe}`, 'atencao', 7000);
  });
  document.addEventListener('keydown', teclas);
  sincronizar(discador.estado());

  function sincronizar(e) {
    const ch = e.chamada;
    if (!ch || !ch.popupAberto) {
      if (aberto) fechar();
      return;
    }
    if (!aberto || aberto.id !== ch.registro.id) {
      if (aberto) fechar();
      abrir(ch);
      return;
    }
    if (aberto.el) atualizar(ch);
  }

  function fechar() {
    aberto?.veu?.remove();
    aberto = null;
  }

  async function abrir(ch) {
    const id = ch.registro.id;
    aberto = { id, carregando: true, sel: null, sugerida: false };
    const lead = ch.lead;
    const [historico, eventos, bases, curva] = await Promise.all([
      repo.chamadas.doLead(lead.id), repo.eventos.doLead(lead.id), repo.bases.listar(), curvaDoUsuario(ctx),
    ]);
    if (!aberto || aberto.id !== id) return;
    const campanha = ch.campanha;
    const base = bases.find((b) => b.id === lead.base_id);
    const anteriores = historico.filter((c) => c.id !== id).sort((a, b) => b.iniciada_em - a.iniciada_em);
    const ultima = anteriores[0];
    const itens = montarEsteira({ chamadas: historico, eventos, nomes: ctx.nomes() });
    const rec = recomendacaoLead(lead, campanha, curva);
    const u = ctx.usuario;
    const script = preencherModelo(campanha.script, {
      primeiro_nome: primeiroNome(lead.nome), nome: lead.nome, sdr: primeiroNome(u.nome), campanha: campanha.nome, origem: lead.origem,
    });
    const n = ch.registro.tentativa_n;
    const max = Math.max(campanha.max_tentativas, n);
    const amanha = new Date(agora());
    amanha.setDate(amanha.getDate() + 1);
    amanha.setHours(10, 0, 0, 0);

    const veu = document.createElement('div');
    veu.className = 'veu';
    veu.dataset.popup = 'lead';
    montar(veu, html`
      <div class="popup" role="dialog" aria-modal="true" aria-label="Ligação com ${lead.nome}">
        <div class="popup-topo">
          ${avatar(lead.nome)}
          <div>
            <h2>${lead.nome}</h2>
            <div class="fone">${telefone(lead.telefone)} · ${campanha.nome}</div>
          </div>
          <div class="direita">
            <span class="pilula" data-pp="estado">—</span>
            <span class="tempo" data-pp="tempo">0:00</span>
          </div>
        </div>
        <div class="popup-corpo">
          <div class="popup-dados">
            ${htmlFicha(lead, { campanha, base })}
            <div class="contador-tentativas">
              <span class="n">${n}ª</span>
              <div class="barra">
                <strong>tentativa de ${campanha.max_tentativas}</strong>
                <div class="pontos-tent">${Array.from({ length: max }, (_, i) => html`<i class="${i < n - 1 ? 'feito' : i === n - 1 ? 'atual' : ''}"></i>`)}</div>
              </div>
            </div>
            <dl class="ficha">
              <div><dt>Último retorno</dt><dd>${ultima ? html`${RETORNOS[ultima.retorno]?.rotulo || '—'} <span class="fraco">· ${dataHora(ultima.iniciada_em)} · ${TURNO[ultima.turno]?.rotulo || 'fora do turno'}</span>` : 'Primeira tentativa'}</dd></div>
              <div><dt>Custo acumulado</dt><dd>${moeda(lead.custo_acumulado)} <span class="fraco" data-pp="custo"></span></dd></div>
              <div><dt>Modo</dt><dd>${ch.registro.modo === 'manual' ? 'Manual' : 'Preditiva'} · ramal ${ch.registro.ramal || '—'}</dd></div>
            </dl>
            ${htmlTravas(lead)}
            ${htmlRecomendacao(rec)}
          </div>
          <div class="popup-principal">
            <div class="abas" role="tablist">
              <button type="button" class="aba ativa" role="tab" data-aba="atendimento" aria-selected="true">Atendimento</button>
              <button type="button" class="aba" role="tab" data-aba="esteira" aria-selected="false">Esteira (${itens.length})</button>
            </div>
            <div data-painel="atendimento" style="display:grid;gap:14px">
              <div data-pp="avisos"></div>
              <div class="script"><small>Script · quebra-gelo da campanha</small>${script}</div>
              <div>
                <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px"><strong>Tabulação</strong><span class="fraco pequeno">teclas 1 a 4 · Ctrl+Enter salva</span></div>
                <div class="tabulacoes" role="radiogroup" aria-label="Tabulação">
                  ${TABULACOES.map((t) => html`<button type="button" class="tab-btn" role="radio" aria-checked="false" data-tab="${t.codigo}"><strong>${t.rotulo} <kbd>${t.tecla}</kbd></strong><small>${t.dica}</small></button>`)}
                </div>
              </div>
              <label class="rotulo" data-pp="agenda" hidden>Data e hora do agendamento
                <input class="campo" type="datetime-local" data-pp="data" value="${valorDataLocal(amanha.getTime())}" min="${valorDataLocal(agora())}">
              </label>
              <label class="rotulo">Observação <span class="dica">(opcional · vai para a esteira)</span>
                <textarea class="campo" data-pp="obs" maxlength="2000" placeholder="Ex.: pediu retorno à tarde, já tem plano, quer proposta para a família…"></textarea>
              </label>
            </div>
            <div data-painel="esteira" hidden>${htmlEsteira(itens)}</div>
          </div>
        </div>
        <div class="popup-rodape">
          <span class="pilula ${ch.registro.modo === 'manual' ? 'marca' : 'info'}">${ch.registro.modo === 'manual' ? 'Manual' : 'Preditiva'}</span>
          <span class="mudo pequeno" title="Tempo de resposta do pop-up: da abertura até a tabulação">TMR <strong class="num" data-desde="${ch.registro.popup_aberto_em || agora()}">0:00</strong></span>
          <div class="direita">
            <button type="button" class="btn" data-acao="caixa-postal" hidden>${icone('caixaPostal', 'p')} É caixa postal</button>
            <button type="button" class="btn perigo" data-acao="desligar" hidden>${icone('desligar', 'p')} Desligar</button>
            <button type="button" class="btn primario" data-acao="salvar">${icone('ok', 'p')} Salvar tabulação</button>
          </div>
        </div>
      </div>`);
    document.body.appendChild(veu);
    aberto = { ...aberto, carregando: false, veu, el: veu.firstElementChild };
    ligarEventos(aberto);
    atualizar(discador.estado().chamada || ch);
    requestAnimationFrame(() => aberto?.el?.querySelector('.tab-btn')?.focus());
  }

  function selecionar(codigo) {
    if (!aberto?.el) return;
    aberto.sel = codigo;
    aberto.el.querySelectorAll('.tab-btn').forEach((b) => {
      const sim = b.dataset.tab === codigo;
      b.classList.toggle('sel', sim);
      b.setAttribute('aria-checked', String(sim));
    });
    aberto.el.querySelector('[data-pp="agenda"]').hidden = codigo !== 'agendou';
  }

  function atualizar(ch) {
    const el = aberto?.el;
    if (!el || !ch) return;
    const r = ch.registro;
    const ativa = !r.encerrada_em;
    const estado = el.querySelector('[data-pp="estado"]');
    const tempo = el.querySelector('[data-pp="tempo"]');
    if (ativa && !r.atendida_em) estado.textContent = r.api4com_id ? 'Chamando…' : 'Discando…';
    else if (ativa) estado.textContent = 'Em ligação';
    else estado.textContent = `Encerrada · ${RETORNOS[r.retorno]?.rotulo || '—'}`;
    const desde = r.atendida_em || r.iniciada_em;
    tempo.dataset.desde = String(desde);
    if (r.encerrada_em) tempo.dataset.fim = String(r.encerrada_em);
    else delete tempo.dataset.fim;
    tempo.textContent = duracao(((r.encerrada_em || agora()) - desde) / 1000);
    el.querySelector('[data-pp="custo"]').textContent = r.encerrada_em ? `+ ${moeda(r.custo)} desta ligação` : '';

    // AMD do MVP: o PABX avisa caixa postal / não atendimento e o pop-up sugere a tabulação.
    const avisos = [];
    if (ch.recuperada) avisos.push(aviso('Esta ligação ficou aberta na sua última visita (a página foi fechada ou recarregada). Tabule para voltar a discar.', 'atencao'));
    if (ch.caixaPostalDetectada || (r.encerrada_em && r.retorno === 'caixa_postal')) {
      avisos.push(html`<div class="amd">${icone('caixaPostal')} Caixa postal detectada pelo PABX (${r.hangup_cause || 'NUMBER_CHANGED'}). Tabulação sugerida: Não atendeu.</div>`);
    } else if (r.encerrada_em && r.retorno && r.retorno !== 'atendida') {
      avisos.push(html`<div class="amd">${icone('alerta')} Não atendida: ${RETORNOS[r.retorno]?.rotulo}. Tabulação sugerida: Não atendeu.</div>`);
    } else if (r.encerrada_em) {
      avisos.push(aviso(html`Ligação encerrada (${duracao(r.duracao_seg)}). Tabule para ${ch.registro.modo === 'preditiva' ? 'seguir para o próximo lead (zero-wait)' : 'liberar o discador'}.`, 'info'));
    }
    if (ch.tabulacaoPendente) avisos.push(aviso('Desligando e salvando a tabulação…', 'info'));
    montar(el.querySelector('[data-pp="avisos"]'), avisos);
    if (r.encerrada_em && r.retorno !== 'atendida' && !aberto.sel && !aberto.sugerida) {
      aberto.sugerida = true;
      selecionar('nao_atendeu');
    }

    const bCaixa = el.querySelector('[data-acao="caixa-postal"]');
    const bDesligar = el.querySelector('[data-acao="desligar"]');
    const bSalvar = el.querySelector('[data-acao="salvar"]');
    bCaixa.hidden = !(ativa && r.atendida_em);
    bDesligar.hidden = !(ativa && r.api4com_id);
    bSalvar.disabled = Boolean(ch.tabulacaoPendente);
    montar(bSalvar, html`${icone('ok', 'p')} ${ch.tabulacaoPendente ? 'Encerrando…' : ativa ? 'Desligar e tabular' : 'Salvar tabulação'}`);
  }

  async function salvar() {
    if (!aberto?.el) return;
    const el = aberto.el;
    if (!aberto.sel) { toast('Escolha a tabulação (1 a 4).', 'atencao'); return; }
    let agendadoPara = null;
    if (aberto.sel === 'agendou') {
      const v = el.querySelector('[data-pp="data"]').value;
      agendadoPara = v ? new Date(v).getTime() : null;
      if (!agendadoPara) { toast('Informe a data e a hora do agendamento.', 'atencao'); return; }
    }
    try {
      await discador.tabular({ tabulacao: aberto.sel, observacao: el.querySelector('[data-pp="obs"]').value, agendadoPara });
    } catch (e) {
      toast(e.message, 'critico');
    }
  }

  function ligarEventos(a) {
    a.el.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.tab) { selecionar(b.dataset.tab); return; }
      if (b.dataset.aba) {
        a.el.querySelectorAll('.aba').forEach((x) => { x.classList.toggle('ativa', x === b); x.setAttribute('aria-selected', String(x === b)); });
        a.el.querySelectorAll('[data-painel]').forEach((p) => { p.hidden = p.dataset.painel !== b.dataset.aba; });
        return;
      }
      try {
        if (b.dataset.acao === 'salvar') await salvar();
        if (b.dataset.acao === 'desligar') await discador.desligar();
        if (b.dataset.acao === 'caixa-postal') await discador.marcarCaixaPostal();
      } catch (err) {
        toast(err.message, 'critico');
      }
    });
    a.el.addEventListener('change', async (e) => {
      const t = e.target;
      if (!t.dataset.trava) return;
      const leadId = discador.estado().chamada?.lead.id;
      if (!leadId) return;
      try {
        await repo.leads.alternarTrava(leadId, t.dataset.trava, t.checked);
        toast(t.checked ? 'Trava adicionada: o lead sai da discagem depois desta ligação.' : 'Trava removida.', 'info');
      } catch (err) {
        toast(err.message, 'critico');
      }
    });
  }

  function teclas(e) {
    if (!aberto?.el) return;
    const tag = e.target.tagName;
    const digitando = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag);
    if (!digitando && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const t = TABULACOES.find((x) => x.tecla === e.key);
      if (t) { e.preventDefault(); selecionar(t.codigo); return; }
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); salvar(); }
  }

  return { fechar };
}
