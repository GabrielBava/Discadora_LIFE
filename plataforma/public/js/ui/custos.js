// Custos & CAC: custo acumulado por número, CAC e o relatório
// "continuar ligando × migrar para mensagem" (curva por tentativa e ponto de corte).

import { html, montar, numero, pct, moeda, inicioDoDia, somarDias, horasMin, telefone, media } from '../util.js';
import { agora } from '../relogio.js';
import { calcular, filtrarChamadas } from '../dominio/metricas.js';
import { curvaPorTentativa, pontoDeCorte, recomendacaoLead, custoPorRespostaMensagem } from '../dominio/custos.js';
import { icone } from './icones.js';
import { kpi, segmentado, toast, vazio } from './componentes.js';
import { cartaoGrafico, barras, tabelaDados, CORES } from './graficos.js';
import { enviarParaTransbordo } from './lead.js';

export default {
  async montar(raiz, ctx) {
    const { repo } = ctx;
    const f = { dias: '30', campanha: '' };
    const campanhas = await repo.campanhas.listar();

    montar(raiz, html`
      <div class="filtros">
        ${segmentado('dias', [{ valor: '7', rotulo: '7 dias' }, { valor: '30', rotulo: '30 dias' }], f.dias, 'Período')}
        <select class="campo" data-f="campanha"><option value="">Todas as campanhas</option>${campanhas.map((c) => html`<option value="${c.id}">${c.nome}</option>`)}</select>
        <span class="fraco pequeno" style="margin-left:auto">Tarifas por campanha: tentativa, caixa postal, atendida e minuto (franquia + incremento)</span>
      </div>
      <div class="grade" data-corpo></div>`);
    const corpo = raiz.querySelector('[data-corpo]');

    async function render() {
      const t = agora();
      const desde = somarDias(inicioDoDia(t), -(Number(f.dias) - 1));
      const [todas, pausas, sessoes, config, leads, usuarios] = await Promise.all([
        repo.chamadas.listar(), repo.pausas.listar(), repo.sessoes.listar(), repo.config.obter(), repo.leads.listar(), repo.usuarios.listar(),
      ]);
      const sdrIds = new Set(usuarios.filter((u) => u.papel === 'sdr').map((u) => u.id));
      const doPeriodo = filtrarChamadas(todas, { desde }).filter((c) => !f.campanha || c.campanha_id === f.campanha);
      const k = calcular(doPeriodo, {
        pausas: pausas.filter((p) => sdrIds.has(p.usuario_id)), sessoes: sessoes.filter((s) => sdrIds.has(s.usuario_id)),
        desde, ate: t + 1, agora: t, custoHora: f.campanha ? 0 : config.custo_hora_sdr,
      });
      const camp = f.campanha ? campanhas.find((c) => c.id === f.campanha) : null;
      // Mensagem: custo por resposta da campanha (ou a média das ativas).
      const custoMsg = camp ? custoPorRespostaMensagem(camp) : media(campanhas.filter((c) => c.ativa), custoPorRespostaMensagem);
      const curva = curvaPorTentativa(doPeriodo);
      const corte = curva.find((p) => p.discagens >= 15 && (p.taxa === 0 || (p.custoMedio / (p.taxa || 1e-9)) > custoMsg));
      const custoPorContato = curva.map((p) => (p.discagens >= 15 && p.contatos ? p.custoPorContato : null));

      const porCampanha = campanhas.map((c) => {
        const lista = doPeriodo.filter((x) => x.campanha_id === c.id);
        const kc = calcular(lista, { desde, ate: t + 1, agora: t });
        const cv = curvaPorTentativa(lista);
        const pc = pontoDeCorte(cv, c);
        return { c, kc, pc, msg: custoPorRespostaMensagem(c), n: lista.length };
      }).filter((x) => x.n || !f.campanha);

      const caros = leads
        .filter((l) => ['novo', 'em_tentativa'].includes(l.status) && !l.teve_contato && l.custo_acumulado > 0 && (!f.campanha || l.campanha_id === f.campanha))
        .sort((a, b) => b.custo_acumulado - a.custo_acumulado)
        .slice(0, 10);
      const curvaTodas = curvaPorTentativa(todas);
      const campPorId = new Map(campanhas.map((c) => [c.id, c]));

      const cats = curva.map((p) => ({ rotulo: p.rotulo, dica: `${p.rotulo} tentativa · ${numero(p.discagens)} discagens` }));
      montar(corpo, html`
        <div class="kpis">
          ${kpi({ rotulo: 'Custo de telefonia', valor: moeda(k.custo), comparacao: false, det: `${numero(k.discagens)} discagens · ${moeda(k.discagens ? k.custo / k.discagens : 0)} cada` })}
          ${kpi({ rotulo: 'Custo por contato efetivo', valor: k.custoPorContato === null ? '—' : moeda(k.custoPorContato), comparacao: false, det: `${numero(k.contatos)} contatos` })}
          ${kpi({ rotulo: 'CAC (telefonia)', valor: k.cacTelefonia === null ? '—' : moeda(k.cacTelefonia), destaque: true, comparacao: false, det: `${numero(k.agendamentos)} agendamentos` })}
          ${kpi({ rotulo: 'CAC total', valor: f.campanha ? '—' : (k.cacTotal === null ? '—' : moeda(k.cacTotal)), comparacao: false, det: f.campanha ? 'horas do SDR não se dividem por campanha' : `telefonia + ${horasMin(k.logado)} × ${moeda(config.custo_hora_sdr)}/h` })}
          ${kpi({ rotulo: 'Mensagem: custo por resposta', valor: custoMsg === null ? '—' : moeda(custoMsg), comparacao: false, det: camp ? `${moeda(camp.custo_mensagem)} ÷ ${pct(camp.taxa_resposta_mensagem, 0)} de resposta` : 'média das campanhas ativas' })}
        </div>
        <div class="aviso ${corte ? 'atencao' : 'bom'}">${icone(corte ? 'alerta' : 'ok')}<div>${corte
          ? html`<strong>Ponto de corte: ${corte.rotulo} tentativa.</strong> A partir dela, cada contato por telefone custa ${moeda(corte.taxa ? corte.custoMedio / corte.taxa : NaN)} (${pct(corte.taxa)} de contato a ${moeda(corte.custoMedio)} por discagem), mais que ${moeda(custoMsg)} por resposta de mensagem. O stop-loss pode mandar esses leads para o transbordo.`
          : html`<strong>Ligar ainda compensa</strong> em todas as tentativas com amostra (≥ 15 discagens): o custo por contato fica abaixo de ${moeda(custoMsg)} por resposta de mensagem.`}</div></div>
        <div class="grade c2">
          ${cartaoGrafico({
            titulo: 'Chance de contato por tentativa',
            sub: 'contatos efetivos ÷ discagens da n-ésima tentativa',
            grafico: barras({ categorias: cats, series: [{ nome: 'Taxa de contato', cor: CORES.serie1, valores: curva.map((p) => p.taxa || 0) }], formato: (x) => pct(x, 0), destacarMaximo: false, rotuloAria: 'Taxa de contato por tentativa' }),
            tabela: tabelaDados([{ titulo: 'Tentativa' }, { titulo: 'Discagens', num: true }, { titulo: 'Contatos', num: true }, { titulo: 'Taxa', num: true }], curva.map((p) => [p.rotulo, numero(p.discagens), numero(p.contatos), pct(p.taxa)])),
          })}
          ${cartaoGrafico({
            titulo: 'Custo por contato, por tentativa',
            sub: 'linha tracejada: custo por resposta de mensagem',
            grafico: barras({ categorias: cats, series: [{ nome: 'Custo por contato', cor: CORES.serie1, valores: custoPorContato.map((v) => v || 0) }], formato: moeda, destacarMaximo: false, referencia: custoMsg ? { valor: custoMsg, rotulo: `Mensagem ${moeda(custoMsg)}` } : null, rotuloAria: 'Custo por contato por tentativa' }),
            tabela: tabelaDados([{ titulo: 'Tentativa' }, { titulo: 'Custo médio da discagem', num: true }, { titulo: 'Custo por contato', num: true }, { titulo: 'Mensagem por resposta', num: true }],
              curva.map((p, i) => [p.rotulo, p.custoMedio === null ? '—' : moeda(p.custoMedio), custoPorContato[i] === null ? 'amostra pequena' : moeda(custoPorContato[i]), custoMsg === null ? '—' : moeda(custoMsg)])),
          })}
        </div>
        <section class="cartao"><div class="cab"><h3>Ligar × mensagem por campanha</h3><span class="sub">${f.dias} dias</span></div>
          <div class="corpo"><div class="tabela-wrap"><table class="tabela">
            <thead><tr><th>Campanha</th><th class="num">Discagens</th><th class="num">Contatos</th><th class="num">Agend.</th><th class="num">Custo</th><th class="num">Custo/contato</th><th class="num">CAC tel.</th><th class="num">Msg/resposta</th><th>Recomendação</th></tr></thead>
            <tbody>${porCampanha.map(({ c, kc, pc, msg }) => html`<tr>
              <td><strong>${c.nome}</strong><br><small class="fraco">até ${c.max_tentativas} tentativas · stop-loss ${moeda(c.sl_custo_max_sem_contato)}${c.sl_usar_recomendacao ? ' · usa a recomendação' : ''}</small></td>
              <td class="num">${numero(kc.discagens)}</td><td class="num">${numero(kc.contatos)}</td><td class="num">${numero(kc.agendamentos)}</td>
              <td class="num">${moeda(kc.custo)}</td><td class="num">${kc.custoPorContato === null ? '—' : moeda(kc.custoPorContato)}</td>
              <td class="num">${kc.cacTelefonia === null ? '—' : moeda(kc.cacTelefonia)}</td><td class="num">${msg === null ? '—' : moeda(msg)}</td>
              <td>${pc.tentativa === 1
                ? html`<span class="pilula critico">${icone('mensagem', 'p')} Mensagem desde a 1ª</span>`
                : pc.tentativa
                  ? html`<span class="pilula atencao">${icone('mensagem', 'p')} Ligar até a ${pc.tentativa - 1}ª; depois mensagem</span>`
                  : html`<span class="pilula bom">${icone('fone', 'p')} Ligar compensa</span>`}</td>
            </tr>`)}</tbody></table></div></div></section>
        <section class="cartao"><div class="cab"><h3>Números mais caros sem contato</h3><span class="sub">custo acumulado por número (lead em discagem, sem contato)</span></div>
          <div class="corpo">${caros.length ? html`<div class="tabela-wrap"><table class="tabela">
            <thead><tr><th>Lead</th><th>Campanha</th><th class="num">Tentativas</th><th class="num">Custo acumulado</th><th>Próxima tentativa</th><th></th></tr></thead>
            <tbody>${caros.map((l) => {
              const c = campPorId.get(l.campanha_id);
              const rec = recomendacaoLead(l, c, curvaTodas);
              return html`<tr>
                <td class="sem-quebra"><span class="nome-lead" data-lead="${l.id}" style="cursor:pointer;text-decoration:underline dotted">${l.nome}</span><br><small class="fraco">${telefone(l.telefone)}</small></td>
                <td class="sem-quebra">${c?.nome}</td><td class="num">${l.tentativas}/${c?.max_tentativas}</td><td class="num"><strong>${moeda(l.custo_acumulado)}</strong></td>
                <td><small>${rec.texto}</small></td>
                <td><button type="button" class="btn p" data-mensagem="${l.id}">${icone('mensagem', 'p')} Mandar para mensagem</button></td>
              </tr>`;
            })}</tbody></table></div>` : vazio('Nenhum número em discagem com custo')}</div></section>`);
    }

    raiz.addEventListener('click', async (e) => {
      const lead = e.target.closest('[data-lead]');
      if (lead) { ctx.abrirLead(lead.dataset.lead); return; }
      const b = e.target.closest('button');
      if (!b) return;
      const seg = b.closest('[data-segmentado]');
      if (seg) {
        f.dias = b.dataset.valor;
        seg.querySelectorAll('button').forEach((x) => { x.classList.toggle('ativo', x === b); x.setAttribute('aria-pressed', String(x === b)); });
        render();
        return;
      }
      if (b.dataset.mensagem) {
        try {
          await enviarParaTransbordo(ctx, b.dataset.mensagem, { motivo: 'manual', texto: 'Enviado pelo gestor (custo alto sem contato).' });
          toast('Lead enviado para o transbordo.', 'bom');
          render();
        } catch (err) {
          toast(err.message, 'critico');
        }
      }
    });
    raiz.addEventListener('change', (e) => {
      if (e.target.dataset.f) { f[e.target.dataset.f] = e.target.value; render(); }
    });

    await render();
    return {};
  },
};
