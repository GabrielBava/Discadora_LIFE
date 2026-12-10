// Fechamento do dia: fotografia por SDR e consolidada (preditiva × manual),
// com histórico e exportação em CSV.

import { html, montar, numero, pct, moeda, duracao, horasMin, chaveDia, diaDeChave, dataHora, dataCompleta, diaSemana, paraCsv, baixarArquivo, arred } from '../util.js';
import { agora } from '../relogio.js';
import { fechamentoDia } from '../dominio/metricas.js';
import { resumoFechamento } from '../dados/semente.js';
import { icone } from './icones.js';
import { kpi, toast, aviso, vazio } from './componentes.js';

const COLUNAS_CSV = ['SDR', 'Discagens', 'Preditiva', 'Manual', 'Contatos efetivos', 'Taxa de contato', 'Agendamentos', 'TMA (s)', 'TMR (s)', 'Tempo falado (s)', 'Logado (s)', 'Pausa (s)', 'Custo (R$)', 'CAC telefonia (R$)', 'CAC total (R$)'];
const n2 = (v) => (v === null || v === undefined ? '' : arred(v, 2).toLocaleString('pt-BR'));
const linhaCsv = (nome, k) => [nome, k.discagens, k.preditiva ?? '', k.manual ?? '', k.contatos, n2((k.taxaContato || 0) * 100) + '%', k.agendamentos,
  n2(k.tma), n2(k.tmr), Math.round(k.tempoFalado || 0), Math.round(k.logado || 0), Math.round(k.pausa || 0), n2(k.custo), n2(k.cacTelefonia), n2(k.cacTotal)];

export default {
  async montar(raiz, ctx) {
    const { repo } = ctx;
    let dia = chaveDia(agora());
    const usuarios = await repo.usuarios.listar();
    const sdrs = usuarios.filter((u) => u.papel === 'sdr');
    const nomes = ctx.nomes();

    montar(raiz, html`
      <div class="filtros">
        <label class="rotulo" style="grid-auto-flow:column;align-items:center">Dia <input class="campo" type="date" data-dia value="${dia}" max="${chaveDia(agora())}"></label>
        <button type="button" class="btn primario" data-acao="fechar">${icone('fechamento', 'p')} Fechar o dia</button>
        <button type="button" class="btn" data-acao="csv">${icone('download', 'p')} Exportar CSV</button>
      </div>
      <div class="grade" data-corpo></div>
      <section class="cartao"><div class="cab"><h3>Histórico de fechamentos</h3></div><div class="corpo" data-historico></div></section>`);

    async function calcularDia() {
      const [chamadas, pausas, sessoes, config] = await Promise.all([repo.chamadas.listar(), repo.pausas.listar(), repo.sessoes.listar(), repo.config.obter()]);
      return fechamentoDia(diaDeChave(dia), { chamadas, pausas, sessoes, usuarios: sdrs, custoHora: config.custo_hora_sdr, agora: agora() });
    }

    async function render() {
      const f = await calcularDia();
      const c = f.consolidado;
      const fechamentos = await repo.fechamentos.listar();
      const jaFechado = fechamentos.find((x) => x.dia === f.dia && !x.usuario_id);
      const linhas = f.linhas.filter((l) => l.discagens || l.logado).sort((a, b) => b.agendamentos - a.agendamentos);
      const hoje = dia === chaveDia(agora());
      montar(raiz.querySelector('[data-corpo]'), html`
        ${jaFechado ? aviso(html`Dia fechado por <strong>${nomes.get(jaFechado.fechado_por) || '—'}</strong> em ${dataHora(jaFechado.fechado_em)}. Fechar de novo atualiza a fotografia.`, 'bom') : hoje ? aviso('O dia ainda está em andamento: o fechamento guarda a fotografia de agora e pode ser refeito no fim do expediente.', 'info') : ''}
        <div class="kpis">
          ${kpi({ rotulo: 'Agendamentos', valor: numero(c.agendamentos), destaque: true, comparacao: false, det: `conversão de ${pct(c.conversaoContato)}` })}
          ${kpi({ rotulo: 'Discagens', valor: numero(c.discagens), comparacao: false, det: `${numero(c.preditiva.discagens)} preditiva · ${numero(c.manual.discagens)} manual` })}
          ${kpi({ rotulo: 'Contatos efetivos', valor: numero(c.contatos), comparacao: false, det: `taxa ${pct(c.taxaContato)}` })}
          ${kpi({ rotulo: 'TMA · TMR', valor: `${duracao(c.tma)} · ${duracao(c.tmr)}`, comparacao: false })}
          ${kpi({ rotulo: 'Tempo logado', valor: horasMin(c.logado), comparacao: false, det: `${pct(c.pausaPct)} em pausa` })}
          ${kpi({ rotulo: 'Custo de telefonia', valor: moeda(c.custo), comparacao: false, det: `CAC ${c.cacTelefonia === null ? '—' : moeda(c.cacTelefonia)} · com horas ${c.cacTotal === null ? '—' : moeda(c.cacTotal)}` })}
        </div>
        <section class="cartao"><div class="cab"><h3>${diaSemana(f.dia)} ${dataCompleta(f.dia)} · por SDR</h3></div>
          <div class="corpo">${linhas.length ? html`<div class="tabela-wrap"><table class="tabela">
            <thead><tr><th>SDR</th><th class="num">Discagens</th><th class="num">Preditiva · Manual</th><th class="num">Contatos</th><th class="num">Taxa</th><th class="num">Agend.</th><th class="num">TMA</th><th class="num">TMR</th><th class="num">Falado</th><th class="num">Logado</th><th class="num">Pausa</th><th class="num">Custo</th><th class="num">CAC tel.</th></tr></thead>
            <tbody>${linhas.map((l) => html`<tr>
              <td><strong>${l.usuario.nome}</strong></td><td class="num">${numero(l.discagens)}</td><td class="num">${numero(l.preditiva)} · ${numero(l.manual)}</td>
              <td class="num">${numero(l.contatos)}</td><td class="num">${pct(l.taxaContato)}</td><td class="num"><strong>${numero(l.agendamentos)}</strong></td>
              <td class="num">${duracao(l.tma)}</td><td class="num">${duracao(l.tmr)}</td><td class="num">${horasMin(l.tempoFalado)}</td>
              <td class="num">${horasMin(l.logado)}</td><td class="num">${horasMin(l.pausa)}</td><td class="num">${moeda(l.custo)}</td><td class="num">${l.cacTelefonia === null ? '—' : moeda(l.cacTelefonia)}</td>
            </tr>`)}</tbody>
            <tfoot><tr><td>Consolidado</td><td class="num">${numero(c.discagens)}</td><td class="num">${numero(c.preditiva.discagens)} · ${numero(c.manual.discagens)}</td><td class="num">${numero(c.contatos)}</td><td class="num">${pct(c.taxaContato)}</td><td class="num">${numero(c.agendamentos)}</td><td class="num">${duracao(c.tma)}</td><td class="num">${duracao(c.tmr)}</td><td class="num">${horasMin(c.tempoFalado)}</td><td class="num">${horasMin(c.logado)}</td><td class="num">${horasMin(c.pausa)}</td><td class="num">${moeda(c.custo)}</td><td class="num">${c.cacTelefonia === null ? '—' : moeda(c.cacTelefonia)}</td></tr></tfoot>
          </table></div>` : vazio('Sem operação neste dia')}</div></section>
        <section class="cartao"><div class="cab"><h3>Preditiva × Manual no dia</h3></div><div class="corpo"><div class="tabela-wrap"><table class="tabela">
          <thead><tr><th>Modo</th><th class="num">Discagens</th><th class="num">Contatos</th><th class="num">Taxa</th><th class="num">Agend.</th><th class="num">TMA</th><th class="num">Custo</th><th class="num">CAC tel.</th></tr></thead>
          <tbody>${[['Preditiva', c.preditiva], ['Manual', c.manual]].map(([nome, k]) => html`<tr><td>${nome}</td><td class="num">${numero(k.discagens)}</td><td class="num">${numero(k.contatos)}</td><td class="num">${pct(k.taxaContato)}</td><td class="num">${numero(k.agendamentos)}</td><td class="num">${duracao(k.tma)}</td><td class="num">${moeda(k.custo)}</td><td class="num">${k.cacTelefonia === null ? '—' : moeda(k.cacTelefonia)}</td></tr>`)}</tbody>
        </table></div></div></section>`);

      const lista = fechamentos.filter((x) => !x.usuario_id);
      montar(raiz.querySelector('[data-historico]'), lista.length ? html`<div class="tabela-wrap"><table class="tabela">
        <thead><tr><th>Dia</th><th>Fechado por</th><th>Em</th><th class="num">Discagens</th><th class="num">Contatos</th><th class="num">Agend.</th><th class="num">Custo</th><th class="num">CAC tel.</th><th></th></tr></thead>
        <tbody>${lista.map((x) => {
          const m = x.metricas.consolidado;
          return html`<tr>
            <td>${diaSemana(x.dia)} ${dataCompleta(x.dia)}</td><td>${nomes.get(x.fechado_por) || '—'}</td><td>${dataHora(x.fechado_em)}</td>
            <td class="num">${numero(m.discagens)}</td><td class="num">${numero(m.contatos)}</td><td class="num">${numero(m.agendamentos)}</td>
            <td class="num">${moeda(m.custo)}</td><td class="num">${m.cacTelefonia === null || m.cacTelefonia === undefined ? '—' : moeda(m.cacTelefonia)}</td>
            <td><div class="grupo-botoes"><button type="button" class="btn p" data-ver="${chaveDia(x.dia)}">Ver</button><button type="button" class="btn p" data-csv-fechamento="${x.id}">${icone('download', 'p')} CSV</button></div></td>
          </tr>`;
        })}</tbody></table></div>` : vazio('Nenhum dia fechado ainda'));
      raiz._dados = { f, fechamentos };
    }

    function exportar(dados, diaMs, nomeArquivo) {
      const linhas = [COLUNAS_CSV, ...dados.porUsuario.map((u) => linhaCsv(u.nome, u)), linhaCsv('Consolidado', dados.consolidado)];
      baixarArquivo(nomeArquivo || `fechamento-${chaveDia(diaMs)}.csv`, paraCsv(linhas));
    }

    raiz.addEventListener('change', (e) => {
      if (e.target.matches('[data-dia]') && e.target.value) { dia = e.target.value; render(); }
    });
    raiz.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const { f, fechamentos } = raiz._dados || {};
      try {
        if (b.dataset.acao === 'fechar') {
          await repo.fechamentos.salvar({ dia: f.dia, usuario_id: null, metricas: resumoFechamento(f) });
          toast(`Dia ${dataCompleta(f.dia)} fechado.`, 'bom');
          render();
        }
        if (b.dataset.acao === 'csv') exportar(resumoFechamento(f), f.dia);
        if (b.dataset.ver) {
          dia = b.dataset.ver;
          raiz.querySelector('[data-dia]').value = dia;
          render();
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }
        if (b.dataset.csvFechamento) {
          const x = fechamentos.find((y) => y.id === b.dataset.csvFechamento);
          exportar(x.metricas, x.dia, `fechamento-${chaveDia(x.dia)}-fotografia.csv`);
        }
      } catch (err) {
        toast(err.message, 'critico');
      }
    });

    await render();
    return {};
  },
};
