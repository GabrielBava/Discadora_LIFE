// Painel (admin) e Meu desempenho (SDR): diário, semanal e mensal, preditiva ×
// manual, por usuário e consolidado, com a equipe em tempo real.

import { html, montar, numero, pct, moeda, duracao, horasMin, chaveDia, diaDeChave } from '../util.js';
import { agora } from '../relogio.js';
import { intervalo, filtrarChamadas, calcular, serie, distribuicaoRetornos, distribuicaoTabulacoes, pausasPorMotivo, porUsuario, saudeBina, variacao } from '../dominio/metricas.js';
import { icone } from './icones.js';
import { kpi, segmentado, pilulaEstado, estadoBina, avatar, toast, confirmar, vazio } from './componentes.js';
import { cartaoGrafico, barras, linhas, barrasH, funil, legenda, tabelaDados, CORES } from './graficos.js';

const PERIODO_OPCOES = [{ valor: 'diario', rotulo: 'Diário' }, { valor: 'semanal', rotulo: 'Semanal' }, { valor: 'mensal', rotulo: 'Mensal' }];
const MODO_OPCOES = [{ valor: 'todos', rotulo: 'Todos' }, { valor: 'preditiva', rotulo: 'Preditiva' }, { valor: 'manual', rotulo: 'Manual' }, { valor: 'comparar', rotulo: 'Comparar' }];

function criarTela({ soMeu }) {
  return {
    async montar(raiz, ctx) {
      const { repo } = ctx;
      const f = { periodo: 'diario', ref: chaveDia(agora()), modo: 'todos', usuarioId: soMeu ? ctx.usuario.id : 'todos' };
      const usuarios = await repo.usuarios.listar();
      const sdrs = usuarios.filter((u) => u.papel === 'sdr');

      montar(raiz, html`
        <div class="filtros" role="toolbar" aria-label="Filtros do painel">
          ${segmentado('periodo', PERIODO_OPCOES, f.periodo, 'Período')}
          <input class="campo" type="date" data-f="ref" value="${f.ref}" max="${chaveDia(agora())}" aria-label="Dia de referência" style="min-width:150px">
          ${segmentado('modo', MODO_OPCOES, f.modo, 'Modo de discagem')}
          ${soMeu ? '' : html`<select class="campo" data-f="usuarioId" aria-label="Usuário"><option value="todos">Equipe toda (consolidado)</option>${sdrs.map((u) => html`<option value="${u.id}">${u.nome}${u.status !== 'ativo' ? ' (inativo)' : ''}</option>`)}</select>`}
          <span class="fraco pequeno" data-comparacao style="margin-left:auto"></span>
        </div>
        <div class="grade" data-corpo></div>`);
      const corpo = raiz.querySelector('[data-corpo]');

      async function carregar() {
        const [chamadas, pausas, sessoes, estados, config] = await Promise.all([
          repo.chamadas.listar(), repo.pausas.listar(), repo.sessoes.listar(), repo.estado.listar(), repo.config.obter(),
        ]);
        const ids = new Set(sdrs.map((u) => u.id));
        return {
          chamadas,
          pausas: pausas.filter((p) => ids.has(p.usuario_id)),
          sessoes: sessoes.filter((s) => ids.has(s.usuario_id)),
          estados,
          config,
        };
      }

      async function render() {
        const d = await carregar();
        const t = agora();
        const iv = intervalo(f.periodo, diaDeChave(f.ref), t);
        const modoFiltro = f.modo === 'comparar' ? 'todos' : f.modo;
        const uid = f.usuarioId;
        const doUsuario = (lista) => (uid === 'todos' ? lista : lista.filter((x) => x.usuario_id === uid));
        const pausasU = doUsuario(d.pausas);
        const sessoesU = doUsuario(d.sessoes);
        const custoHora = d.config.custo_hora_sdr;
        const atual = filtrarChamadas(d.chamadas, { desde: iv.desde, ate: iv.ate, modo: modoFiltro, usuarioId: uid });
        const anterior = filtrarChamadas(d.chamadas, { desde: iv.anteriorDesde, ate: iv.anteriorAte, modo: modoFiltro, usuarioId: uid });
        const k = calcular(atual, { pausas: pausasU, sessoes: sessoesU, desde: iv.desde, ate: iv.ate, agora: t, custoHora });
        const kA = calcular(anterior, { pausas: pausasU, sessoes: sessoesU, desde: iv.anteriorDesde, ate: iv.anteriorAte, agora: t, custoHora });
        const v = (campo) => variacao(k[campo], kA[campo]);
        montar(raiz.querySelector('[data-comparacao]'), html`Variação contra ${iv.rotuloAnterior}`);

        const gran = f.periodo === 'diario' ? 'hora' : 'dia';
        const s = serie(atual, { desde: iv.desde, ate: iv.ate, granularidade: gran });
        const cats = s.map((b) => ({ rotulo: b.rotulo, dica: gran === 'hora' ? `Das ${b.chave}h às ${b.chave + 1}h` : b.dica }));
        const modos = [];
        if (modoFiltro !== 'manual') modos.push({ chave: 'preditiva', nome: 'Preditiva', cor: CORES.preditiva });
        if (modoFiltro !== 'preditiva') modos.push({ chave: 'manual', nome: 'Manual', cor: CORES.manual });
        const serieDiscagens = modos.map((m) => ({ nome: m.nome, cor: m.cor, valores: s.map((b) => b[m.chave].discagens) }));
        const taxa = (o) => (o.discagens >= 3 ? o.contatos / o.discagens : null);
        const serieTaxa = modos.map((m) => ({ nome: m.nome, cor: m.cor, valores: s.map((b) => taxa(b[m.chave])) }));
        const semDados = !atual.length;

        const kpis = html`<div class="kpis">
          ${kpi({ rotulo: 'Agendamentos', valor: numero(k.agendamentos), delta: v('agendamentos'), destaque: true, det: `conversão de ${pct(k.conversaoContato)} dos contatos` })}
          ${kpi({ rotulo: 'Discagens', valor: numero(k.discagens), delta: v('discagens'), det: k.discagensPorHora ? `${numero(k.discagensPorHora)} por hora produtiva` : 'sem tempo produtivo' })}
          ${kpi({ rotulo: 'Contatos efetivos', valor: numero(k.contatos), delta: v('contatos'), det: `taxa de contato ${pct(k.taxaContato)}` })}
          ${kpi({ rotulo: 'Tempo falado', valor: horasMin(k.tempoFalado), delta: v('tempoFalado'), det: `TMA ${duracao(k.tma)}` })}
          ${kpi({ rotulo: 'TMR do pop-up', valor: duracao(k.tmr), delta: v('tmr'), melhor: 'menor', det: `pós-atendimento ${duracao(k.posAtendimento)}` })}
          ${kpi({ rotulo: 'Tempo logado', valor: horasMin(k.logado), delta: v('logado'), melhor: null, det: `${pct(k.pausaPct)} em pausa (${horasMin(k.pausa)})` })}
          ${kpi({ rotulo: 'Custo de telefonia', valor: moeda(k.custo), delta: v('custo'), melhor: null, det: `${k.custoPorContato === null ? '—' : moeda(k.custoPorContato)} por contato` })}
          ${kpi({ rotulo: 'CAC (telefonia)', valor: k.cacTelefonia === null ? '—' : moeda(k.cacTelefonia), delta: v('cacTelefonia'), melhor: 'menor', det: `com horas do SDR: ${k.cacTotal === null ? '—' : moeda(k.cacTotal)}` })}
          ${kpi({ rotulo: 'Quedas de conexão', valor: numero(k.quedas), delta: v('quedas'), melhor: 'menor', det: 'abas fechadas, sem sinal e quedas' })}
        </div>`;

        // Comparar: preditiva × manual lado a lado.
        let comparar = '';
        if (f.modo === 'comparar') {
          const kp = calcular(atual.filter((c) => c.modo === 'preditiva'), { desde: iv.desde, ate: iv.ate, agora: t });
          const km = calcular(atual.filter((c) => c.modo === 'manual'), { desde: iv.desde, ate: iv.ate, agora: t });
          const ou = (x, fmt) => (x === null || x === undefined ? '—' : fmt(x));
          const linhasC = [
            ['Discagens', numero(kp.discagens), numero(km.discagens)],
            ['Contatos efetivos', numero(kp.contatos), numero(km.contatos)],
            ['Taxa de contato', pct(kp.taxaContato), pct(km.taxaContato)],
            ['Agendamentos', numero(kp.agendamentos), numero(km.agendamentos)],
            ['Conversão (agendamentos ÷ contatos)', pct(kp.conversaoContato), pct(km.conversaoContato)],
            ['TMA', duracao(kp.tma), duracao(km.tma)],
            ['TMR do pop-up', duracao(kp.tmr), duracao(km.tmr)],
            ['Pós-atendimento', duracao(kp.posAtendimento), duracao(km.posAtendimento)],
            ['Custo de telefonia', moeda(kp.custo), moeda(km.custo)],
            ['Custo por contato', ou(kp.custoPorContato, moeda), ou(km.custoPorContato, moeda)],
            ['CAC (telefonia)', ou(kp.cacTelefonia, moeda), ou(km.cacTelefonia, moeda)],
          ];
          comparar = html`<section class="cartao"><div class="cab"><h3>Preditiva × Manual</h3><span class="sub">mesmo período e mesmas pessoas; tempo logado e pausas não se dividem por modo</span></div>
            <div class="corpo"><div class="tabela-wrap"><table class="tabela">
              <thead><tr><th>Indicador</th><th class="num"><span class="amostra-ink" style="background:${CORES.preditiva}"></span>Preditiva</th><th class="num"><span class="amostra-ink" style="background:${CORES.manual}"></span>Manual</th></tr></thead>
              <tbody>${linhasC.map((l) => html`<tr><td>${l[0]}</td><td class="num">${l[1]}</td><td class="num">${l[2]}</td></tr>`)}</tbody>
            </table></div></div></section>`;
        }

        const graficoDiscagens = cartaoGrafico({
          titulo: `Discagens por ${gran === 'hora' ? 'hora' : 'dia'}`,
          sub: modos.length > 1 ? 'empilhado por modo' : `só ${modos[0].nome.toLowerCase()}`,
          legenda: legenda(serieDiscagens),
          grafico: barras({ categorias: cats, series: serieDiscagens, rotuloAria: 'Discagens por período e modo' }),
          tabela: tabelaDados([{ titulo: gran === 'hora' ? 'Hora' : 'Dia' }, ...serieDiscagens.map((x) => ({ titulo: x.nome, num: true })), { titulo: 'Total', num: true }],
            s.map((b, i) => [cats[i].dica, ...serieDiscagens.map((x) => numero(x.valores[i])), numero(serieDiscagens.reduce((t2, x) => t2 + x.valores[i], 0))])),
        });
        const graficoTaxa = cartaoGrafico({
          titulo: 'Taxa de contato efetivo',
          sub: 'contatos efetivos ÷ discagens · sem ponto quando há menos de 3 discagens',
          legenda: legenda(serieTaxa, 'linha'),
          grafico: linhas({ categorias: cats, series: serieTaxa, formato: (x) => pct(x, 0), rotuloAria: 'Taxa de contato efetivo por período' }),
          tabela: tabelaDados([{ titulo: gran === 'hora' ? 'Hora' : 'Dia' }, ...modos.map((m) => ({ titulo: `${m.nome}: contatos/discagens`, num: true }))],
            s.map((b, i) => [cats[i].dica, ...modos.map((m) => `${numero(b[m.chave].contatos)}/${numero(b[m.chave].discagens)} (${pct(dividirSeguro(b[m.chave].contatos, b[m.chave].discagens))})`)])),
        });

        const etapas = [
          { rotulo: 'Discagens', valor: k.discagens },
          { rotulo: 'Atendidas por pessoa', valor: k.humanas },
          { rotulo: 'Contatos efetivos', valor: k.contatos },
          { rotulo: 'Agendamentos', valor: k.agendamentos },
        ];
        const retornos = distribuicaoRetornos(atual);
        const tabs = distribuicaoTabulacoes(atual);
        const pausas = pausasPorMotivo(pausasU, { desde: iv.desde, ate: iv.ate, agora: t });

        const cartaoFunil = cartaoGrafico({
          titulo: 'Funil do período',
          grafico: funil(etapas),
          tabela: tabelaDados([{ titulo: 'Etapa' }, { titulo: 'Quantidade', num: true }, { titulo: '% da anterior', num: true }],
            etapas.map((e, i) => [e.rotulo, numero(e.valor), i ? pct(dividirSeguro(e.valor, etapas[i - 1].valor)) : '—'])),
        });
        const cartaoRetornos = cartaoGrafico({
          titulo: 'Retorno do PABX',
          sub: 'hangupCause da Api4Com',
          grafico: retornos.length ? barrasH({ itens: retornos.map((r) => ({ rotulo: r.rotulo, valor: r.qtd, detalhe: `${pct(r.pct)} das discagens` })), rotuloDica: 'ligações' }) : vazio('Sem ligações no período'),
          tabela: tabelaDados([{ titulo: 'Retorno' }, { titulo: 'Ligações', num: true }, { titulo: '%', num: true }], retornos.map((r) => [r.rotulo, numero(r.qtd), pct(r.pct)])),
        });
        const cartaoTabs = cartaoGrafico({
          titulo: 'Tabulações',
          sub: 'inclui as automáticas de não atendidas',
          grafico: barrasH({ itens: tabs.map((x) => ({ rotulo: x.rotulo, valor: x.qtd, detalhe: `${pct(x.pct)} das tabuladas` })), rotuloDica: 'ligações' }),
          tabela: tabelaDados([{ titulo: 'Tabulação' }, { titulo: 'Ligações', num: true }, { titulo: '%', num: true }], tabs.map((x) => [x.rotulo, numero(x.qtd), pct(x.pct)])),
        });
        const cartaoPausas = cartaoGrafico({
          titulo: 'Tempo em pausa por motivo',
          sub: `${horasMin(k.logado)} logado · ${horasMin(k.produtivo)} produtivo · ${pct(k.pausaPct)} em pausa`,
          grafico: pausas.length ? barrasH({ itens: pausas.map((p) => ({ rotulo: `${p.rotulo}${p.automatica ? ' (automática)' : ''}`, valor: p.seg, detalhe: `${p.qtd} pausa(s)` })), formato: horasMin, rotuloDica: 'em pausa' }) : vazio('Sem pausas no período'),
          tabela: tabelaDados([{ titulo: 'Motivo' }, { titulo: 'Tempo', num: true }, { titulo: 'Pausas', num: true }], pausas.map((p) => [p.rotulo, horasMin(p.seg), numero(p.qtd)])),
        });

        // Por SDR (admin, equipe toda).
        let porSdr = '';
        if (!soMeu && uid === 'todos') {
          const chamadasPeriodo = filtrarChamadas(d.chamadas, { desde: iv.desde, ate: iv.ate, modo: modoFiltro });
          const linhasU = porUsuario(sdrs, { chamadas: chamadasPeriodo, pausas: d.pausas, sessoes: d.sessoes, desde: iv.desde, ate: iv.ate, agora: t, custoHora })
            .filter((l) => l.usuario.status === 'ativo' || l.discagens)
            .sort((a, b) => b.agendamentos - a.agendamentos || b.contatos - a.contatos);
          const bina = new Map(saudeBina(d.chamadas, sdrs, { agora: t, alerta: d.config.bina_alerta }).map((b) => [b.usuario.id, b]));
          porSdr = html`<section class="cartao"><div class="cab"><h3>Por SDR</h3><span class="sub">ordenado por agendamentos · clique para filtrar</span></div>
            <div class="corpo"><div class="tabela-wrap"><table class="tabela">
              <thead><tr><th>SDR</th><th class="num">Discagens</th><th class="num">Preditiva · Manual</th><th class="num">Contatos</th><th class="num">Taxa</th><th class="num">Agend.</th><th class="num">Conversão</th><th class="num">TMA</th><th class="num">TMR</th><th class="num">Logado</th><th class="num">Pausa</th><th class="num">Custo</th><th class="num">CAC tel.</th><th>Bina</th></tr></thead>
              <tbody>${linhasU.map((l) => html`<tr class="clicavel" data-filtrar-usuario="${l.usuario.id}">
                <td><span style="display:inline-flex;gap:8px;align-items:center">${avatar(l.usuario.nome)}<span><strong>${l.usuario.nome}</strong><br><small class="fraco">ramal ${l.usuario.ramal || '—'}</small></span></span></td>
                <td class="num">${numero(l.discagens)}</td>
                <td class="num">${numero(l.preditiva)} · ${numero(l.manual)}</td>
                <td class="num">${numero(l.contatos)}</td>
                <td class="num">${pct(l.taxaContato)}</td>
                <td class="num"><strong>${numero(l.agendamentos)}</strong></td>
                <td class="num">${pct(l.conversaoContato)}</td>
                <td class="num">${duracao(l.tma)}</td>
                <td class="num">${duracao(l.tmr)}</td>
                <td class="num">${horasMin(l.logado)}</td>
                <td class="num">${pct(l.pausaPct, 0)}</td>
                <td class="num">${moeda(l.custo)}</td>
                <td class="num">${l.cacTelefonia === null ? '—' : moeda(l.cacTelefonia)}</td>
                <td>${bina.get(l.usuario.id) ? estadoBina(bina.get(l.usuario.id).status) : '—'}</td>
              </tr>`)}</tbody></table></div></div></section>`;
        }

        // Equipe agora (admin, hoje).
        let equipe = '';
        if (!soMeu && f.ref === chaveDia(t)) {
          const hoje = filtrarChamadas(d.chamadas, { desde: diaDeChave(chaveDia(t)) });
          const estadoPor = new Map(d.estados.map((e) => [e.usuario_id, e]));
          const ativos = sdrs.filter((u) => u.status === 'ativo');
          const online = ativos.filter((u) => (estadoPor.get(u.id)?.estado || 'offline') !== 'offline').length;
          equipe = html`<section class="cartao"><div class="cab"><h3>Equipe agora</h3><span class="pilula ${online ? 'bom' : ''}"><span class="ponto"></span>${online} de ${ativos.length} online</span><span class="sub">tempo real (Realtime no Marco 2)</span></div>
            <div class="corpo"><div class="tabela-wrap"><table class="tabela">
              <thead><tr><th>SDR</th><th>Estado</th><th class="num">Há</th><th>Modo</th><th class="num">Discagens hoje</th><th class="num">Agendamentos hoje</th><th></th></tr></thead>
              <tbody>${ativos.map((u) => {
                const e = estadoPor.get(u.id) || { estado: 'offline' };
                const minhas = hoje.filter((c) => c.usuario_id === u.id);
                return html`<tr>
                  <td><span style="display:inline-flex;gap:8px;align-items:center">${avatar(u.nome)}<span><strong>${u.nome}</strong><br><small class="fraco">ramal ${u.ramal || '—'}</small></span></span></td>
                  <td>${pilulaEstado(e.estado, e.motivo_pausa)}</td>
                  <td class="num">${e.estado !== 'offline' && e.desde ? html`<span data-desde="${e.desde}">${duracao((t - e.desde) / 1000)}</span>` : '—'}</td>
                  <td>${e.estado !== 'offline' ? (e.modo === 'manual' ? 'Manual' : 'Preditiva') : '—'}</td>
                  <td class="num">${numero(minhas.length)}</td>
                  <td class="num">${numero(minhas.filter((c) => c.tabulacao === 'agendou').length)}</td>
                  <td>${e.estado !== 'offline' && e.sessao_id ? html`<button type="button" class="btn p" data-encerrar="${e.sessao_id}" data-nome="${u.nome}">${icone('sair', 'p')} Encerrar sessão</button>` : ''}</td>
                </tr>`;
              })}</tbody></table></div></div></section>`;
        }

        montar(corpo, html`
          ${equipe}
          ${semDados ? html`<div class="aviso info">${icone('info')}<div>Sem ligações neste recorte${iv.emAndamento ? ' até agora' : ''}. ${soMeu ? 'Dê Play na Operação para começar.' : 'Escolha outro período ou usuário.'}</div></div>` : ''}
          ${kpis}
          ${comparar}
          <div class="grade c2">${graficoDiscagens}${graficoTaxa}</div>
          <div class="grade c3">${cartaoFunil}${cartaoRetornos}${cartaoTabs}</div>
          ${porSdr}
          ${cartaoPausas}`);
      }

      raiz.addEventListener('click', async (e) => {
        const b = e.target.closest('button, tr[data-filtrar-usuario]');
        if (!b) return;
        const seg = b.closest('[data-segmentado]');
        if (seg) {
          f[seg.dataset.segmentado] = b.dataset.valor;
          seg.querySelectorAll('button').forEach((x) => { x.classList.toggle('ativo', x === b); x.setAttribute('aria-pressed', String(x === b)); });
          render();
          return;
        }
        if (b.dataset.filtrarUsuario) {
          f.usuarioId = b.dataset.filtrarUsuario;
          raiz.querySelector('[data-f="usuarioId"]').value = f.usuarioId;
          render();
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
        if (b.dataset.encerrar) {
          const ok = await confirmar({ titulo: `Encerrar a sessão de ${b.dataset.nome}?`, texto: 'A pessoa é desconectada (e pausada) e precisa entrar de novo. Use em caso de posto abandonado.', ok: 'Encerrar sessão', perigo: true });
          if (!ok) return;
          try {
            await repo.sessoes.encerrar(b.dataset.encerrar, 'admin');
            toast(`Sessão de ${b.dataset.nome} encerrada.`, 'bom');
            render();
          } catch (err) {
            toast(err.message, 'critico');
          }
        }
      });
      raiz.addEventListener('change', (e) => {
        const campo = e.target.dataset.f;
        if (!campo) return;
        if (campo === 'ref' && !e.target.value) return;
        f[campo] = e.target.value;
        render();
      });

      await render();
      let ultima = Date.now();
      let pendente = null;
      return {
        aoMudarDados() {
          // No máximo uma atualização a cada 2,5 s (a outra aba pode estar discando a 20x).
          clearTimeout(pendente);
          const espera = Math.max(0, 2500 - (Date.now() - ultima));
          pendente = setTimeout(() => { ultima = Date.now(); render(); }, espera);
        },
        destruir() { clearTimeout(pendente); },
      };
    },
  };
}

function dividirSeguro(a, b) { return b ? a / b : null; }

export default criarTela({ soMeu: false });
export const desempenho = criarTela({ soMeu: true });
