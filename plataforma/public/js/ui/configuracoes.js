// Configurações gerais: custo/hora do SDR (CAC), alertas da Saúde de Bina e
// janelas de discagem por DDD. Turnos, pausas, tabulações e limites são fixos no MVP.

import { html, montar, moeda, pct, numero, hhmmParaMin, arred } from '../util.js';
import { DDDS, TURNOS, MOTIVOS_PAUSA, TABULACOES, LIMITES_API4COM, HEARTBEAT } from '../config.js';
import { icone } from './icones.js';
import { toast, aviso } from './componentes.js';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function linhaExcecao(ddd, e, padrao) {
  return html`<tr data-ddd="${ddd}">
    <td><strong>${ddd}</strong> <span class="fraco">${DDDS[ddd]?.[0] || ''}</span></td>
    <td><label class="check"><input type="checkbox" data-campo="bloqueado" ${e.ativo === false ? 'checked' : ''}> Não ligar</label></td>
    <td><input class="campo num estreito" type="time" data-campo="inicio" value="${e.inicio || padrao.inicio}" ${e.ativo === false ? 'disabled' : ''} aria-label="Início da janela do DDD ${ddd}"></td>
    <td><input class="campo num estreito" type="time" data-campo="fim" value="${e.fim || padrao.fim}" ${e.ativo === false ? 'disabled' : ''} aria-label="Fim da janela do DDD ${ddd}"></td>
    <td><button type="button" class="btn p fantasma" data-remover="${ddd}" aria-label="Remover exceção do DDD ${ddd}">${icone('x', 'p')} Remover</button></td>
  </tr>`;
}

export default {
  async montar(raiz, ctx) {
    const { repo } = ctx;
    let config = await repo.config.obter();
    let excecoes = structuredClone(config.janelas_ddd.excecoes || {});
    let sujo = false;

    function render() {
      const j = config.janelas_ddd;
      const ddds = Object.keys(excecoes).map(Number).sort((a, b) => a - b);
      const livres = Object.keys(DDDS).map(Number).filter((d) => !excecoes[d]);
      montar(raiz, html`<form class="grade" data-form="config" novalidate>
        <section class="cartao"><div class="cab"><h3>${icone('moeda', 'p')} CAC</h3><span class="sub">entra no CAC total, junto da telefonia</span></div>
          <div class="corpo"><div class="linha-form" style="max-width:520px">
            <label class="rotulo">Custo por hora logada do SDR <span class="dica">salário + encargos ÷ horas</span>
              <span class="com-sufixo"><input class="campo num" type="number" name="custo_hora_sdr" min="0" max="1000" step="0.5" value="${config.custo_hora_sdr}" required><span>R$/h</span></span></label>
          </div>
          <p class="fraco pequeno">CAC de telefonia = custo das ligações ÷ agendamentos. CAC total = (telefonia + horas logadas × custo/hora) ÷ agendamentos.</p></div></section>

        <section class="cartao"><div class="cab"><h3>${icone('sinal', 'p')} Alertas da Saúde de Bina</h3><span class="sub">queda da taxa de atendimento humano contra o esperado pelo histórico do ramal</span></div>
          <div class="corpo"><div class="linha-form" style="max-width:760px">
            <label class="rotulo">Atenção a partir de <span class="dica">queda</span><span class="com-sufixo"><input class="campo num" type="number" name="bina_atencao" min="1" max="90" step="1" value="${arred(config.bina_alerta.atencao * 100, 1)}" required><span>%</span></span></label>
            <label class="rotulo">Crítico a partir de <span class="dica">queda</span><span class="com-sufixo"><input class="campo num" type="number" name="bina_critico" min="1" max="95" step="1" value="${arred(config.bina_alerta.critico * 100, 1)}" required><span>%</span></span></label>
            <label class="rotulo">Amostra mínima <span class="dica">discagens no dia</span><input class="campo num" type="number" name="bina_amostra" min="5" max="500" step="1" value="${config.bina_alerta.amostra_minima}" required></label>
          </div>
          <p class="fraco pequeno">O esperado usa o mesmo mix de tentativa (1ª, 2ª, 3ª, 4ª+) e turno dos 7 dias anteriores, para uma base “cansada” não parecer bina queimada.</p></div></section>

        <section class="cartao"><div class="cab"><h3>${icone('relogio', 'p')} Janelas de discagem por DDD</h3><span class="sub">sempre na hora local do lead</span></div>
          <div class="corpo" style="display:grid;gap:14px">
            <div class="linha-form" style="max-width:520px">
              <label class="rotulo">Início padrão<input class="campo num" type="time" name="janela_inicio" value="${j.inicio}" required></label>
              <label class="rotulo">Fim padrão<input class="campo num" type="time" name="janela_fim" value="${j.fim}" required></label>
            </div>
            <div>
              <h4 class="titulo-secao">Exceções por DDD</h4>
              ${ddds.length ? html`<div class="tabela-wrap"><table class="tabela compacta"><thead><tr><th>DDD</th><th>Bloqueio</th><th>Início</th><th>Fim</th><th></th></tr></thead>
                <tbody>${ddds.map((d) => linhaExcecao(d, excecoes[d], j))}</tbody></table></div>` : html`<p class="fraco">Nenhuma exceção: todos os DDDs usam a janela padrão.</p>`}
              <div class="grupo-botoes" style="margin-top:10px">
                <label class="rotulo" style="min-width:220px">Adicionar exceção<select class="campo" data-novo-ddd>
                  <option value="">Escolha o DDD…</option>
                  ${livres.map((d) => html`<option value="${d}">${d} · ${DDDS[d][0]}${DDDS[d][1] !== -180 ? ` (${(-180 - DDDS[d][1]) / 60} h atrás de Brasília)` : ''}</option>`)}
                </select></label>
                <button type="button" class="btn" data-acao="adicionar" style="align-self:end">${icone('mais', 'p')} Adicionar</button>
              </div>
            </div>
          </div></section>

        <div data-erros></div>
        <div class="barra-salvar">
          <span class="fraco pequeno" data-sujo>${sujo ? 'Há alterações não salvas.' : 'Tudo salvo.'}</span>
          <button type="button" class="btn" data-acao="descartar" ${sujo ? '' : 'disabled'}>Descartar</button>
          <button type="submit" class="btn primario" ${sujo ? '' : 'disabled'} data-acao="salvar">${icone('ok', 'p')} Salvar configurações</button>
        </div>

        <section class="cartao"><div class="cab"><h3>${icone('cadeado', 'p')} Regras fixas do MVP</h3><span class="sub">só leitura</span></div>
          <div class="corpo grade-2">
            <div><h4 class="titulo-secao">Turnos</h4><ul class="lista-simples">${TURNOS.map((t) => html`<li><strong>${t.rotulo}</strong> ${t.inicio}–${t.fim}</li>`)}</ul></div>
            <div><h4 class="titulo-secao">Motivos de pausa</h4><ul class="lista-simples">${MOTIVOS_PAUSA.map((m) => html`<li><strong>${m.rotulo}</strong> ${m.sistema ? html`<span class="fraco">automática</span>` : m.limiteMin ? html`<span class="fraco">até ${m.limiteMin} min</span>` : html`<span class="fraco">sem limite</span>`}</li>`)}</ul></div>
            <div><h4 class="titulo-secao">Tabulações</h4><ul class="lista-simples">${TABULACOES.map((t) => html`<li><kbd>${t.tecla}</kbd> <strong>${t.rotulo}</strong> <span class="fraco">${t.contato ? 'conta como contato efetivo' : 'não é contato'}</span></li>`)}</ul></div>
            <div><h4 class="titulo-secao">Api4Com e sessão</h4><ul class="lista-simples">
              ${Object.entries(LIMITES_API4COM).map(([rota, n]) => html`<li><code>${rota}</code> até ${numero(n)} por minuto, por usuário</li>`)}
              <li>Heartbeat a cada ${HEARTBEAT.intervaloSeg} s; sem sinal por ${HEARTBEAT.limiteSeg} s, a sessão é encerrada e a pausa fecha.</li>
              <li>Uma sessão por usuário: abrir em outra aba encerra a anterior.</li>
              <li>Uma ligação por vez por ramal (power dialer 1:1 com zero-wait).</li>
            </ul></div>
          </div></section>
      </form>`);
    }

    function marcarSujo() {
      sujo = true;
      raiz.querySelector('[data-sujo]').textContent = 'Há alterações não salvas.';
      raiz.querySelectorAll('[data-acao="salvar"], [data-acao="descartar"]').forEach((b) => { b.disabled = false; });
    }

    function lerExcecoesDaTela() {
      for (const tr of raiz.querySelectorAll('tr[data-ddd]')) {
        const d = Number(tr.dataset.ddd);
        const bloqueado = tr.querySelector('[data-campo="bloqueado"]').checked;
        excecoes[d] = bloqueado ? { ativo: false } : { inicio: tr.querySelector('[data-campo="inicio"]').value, fim: tr.querySelector('[data-campo="fim"]').value };
      }
    }

    function validar(form) {
      const fd = new FormData(form);
      const erros = [];
      const num = (nome) => Number(String(fd.get(nome) ?? '').replace(',', '.'));
      const custo = num('custo_hora_sdr');
      if (!Number.isFinite(custo) || custo < 0 || custo > 1000) erros.push('Custo por hora: entre R$ 0 e R$ 1.000.');
      const atencao = num('bina_atencao');
      const critico = num('bina_critico');
      const amostra = num('bina_amostra');
      if (!(atencao >= 1 && atencao <= 90)) erros.push('Alerta de atenção: entre 1% e 90%.');
      if (!(critico >= 1 && critico <= 95)) erros.push('Alerta crítico: entre 1% e 95%.');
      if (atencao >= critico) erros.push('O alerta crítico precisa ser uma queda maior que o de atenção.');
      if (!(Number.isInteger(amostra) && amostra >= 5 && amostra <= 500)) erros.push('Amostra mínima: número inteiro entre 5 e 500.');
      const inicio = String(fd.get('janela_inicio') || '');
      const fim = String(fd.get('janela_fim') || '');
      if (!HHMM.test(inicio) || !HHMM.test(fim) || hhmmParaMin(inicio) >= hhmmParaMin(fim)) erros.push('Janela padrão: o início precisa ser antes do fim.');
      lerExcecoesDaTela();
      for (const [d, e] of Object.entries(excecoes)) {
        if (e.ativo === false) continue;
        if (!HHMM.test(e.inicio || '') || !HHMM.test(e.fim || '') || hhmmParaMin(e.inicio) >= hhmmParaMin(e.fim)) erros.push(`DDD ${d}: o início precisa ser antes do fim.`);
      }
      return {
        erros,
        patch: {
          custo_hora_sdr: custo,
          bina_alerta: { atencao: arred(atencao / 100, 4), critico: arred(critico / 100, 4), amostra_minima: amostra },
          janelas_ddd: { inicio, fim, excecoes: structuredClone(excecoes) },
        },
      };
    }

    raiz.addEventListener('input', (e) => {
      if (e.target.matches('[data-novo-ddd]')) return;
      if (e.target.matches('[data-campo="bloqueado"]')) {
        const tr = e.target.closest('tr');
        tr.querySelectorAll('input[type="time"]').forEach((i) => { i.disabled = e.target.checked; });
      }
      marcarSujo();
    });

    raiz.addEventListener('click', (e) => {
      const rem = e.target.closest('[data-remover]');
      if (rem) {
        lerExcecoesDaTela();
        delete excecoes[rem.dataset.remover];
        sujo = true;
        manterCampos(render);
        return;
      }
      if (e.target.closest('[data-acao="adicionar"]')) {
        const sel = raiz.querySelector('[data-novo-ddd]');
        if (!sel.value) { toast('Escolha um DDD para adicionar.', 'atencao'); sel.focus(); return; }
        lerExcecoesDaTela();
        excecoes[Number(sel.value)] = { inicio: config.janelas_ddd.inicio, fim: config.janelas_ddd.fim };
        sujo = true;
        manterCampos(render);
        return;
      }
      if (e.target.closest('[data-acao="descartar"]')) {
        excecoes = structuredClone(config.janelas_ddd.excecoes || {});
        sujo = false;
        render();
      }
    });

    // Re-renderiza sem perder o que foi digitado nos campos de cima.
    function manterCampos(fn) {
      const form = raiz.querySelector('form');
      const valores = Object.fromEntries(new FormData(form));
      fn();
      const novo = raiz.querySelector('form');
      for (const [k, v] of Object.entries(valores)) if (novo.elements[k] && typeof v === 'string') novo.elements[k].value = v;
      marcarSujo();
    }

    raiz.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const { erros, patch } = validar(form);
      const caixa = form.querySelector('[data-erros]');
      if (erros.length) {
        montar(caixa, aviso(html`<strong>Revise antes de salvar:</strong><ul class="lista-erros">${erros.map((x) => html`<li>${x}</li>`)}</ul>`, 'critico'));
        caixa.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }
      try {
        config = await repo.config.salvar(patch);
        excecoes = structuredClone(config.janelas_ddd.excecoes || {});
        sujo = false;
        render();
        toast(`Configurações salvas. CAC com ${moeda(config.custo_hora_sdr)}/h; alerta de bina em ${pct(config.bina_alerta.atencao, 0)} e ${pct(config.bina_alerta.critico, 0)}.`, 'bom', 5000);
      } catch (erro) { toast(erro.message, 'critico'); }
    });

    render();
    return {
      async aoMudarDados(tabelas) {
        if (!tabelas.has('config') || sujo) return;
        config = await repo.config.obter();
        excecoes = structuredClone(config.janelas_ddd.excecoes || {});
        render();
      },
    };
  },
};
