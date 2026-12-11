// Importar leads do Dashy (SDR, modo produção).
//
// Leva para a discagem os leads da leitura do Dashy da própria pessoa: eles
// entram numa base nova de fonte "Dashy" e aparecem em "Meus leads". O item
// "Importar leads" do menu só aparece (em laranja) quando a leitura trouxe
// leads novos com telefone válido que ainda não foram importados.

import { html, montar, numero, dataHora } from '../util.js';
import { icone } from './icones.js';
import { toast, aviso, vazio } from './componentes.js';

const ROTA = 'importar-dashy';
const EVENTO = 'dashy:mudou';
const quando = (iso) => (iso ? dataHora(Date.parse(iso)) : '—');

// ---------------- Item do menu (lateral) ----------------

export function montarItemImportarDashy(ctx) {
  const item = document.querySelector(`.item-nav[data-rota="${ROTA}"]`);
  if (!item || !ctx.producao || !ctx.discador) return;
  let disponiveis = 0;
  const mostrar = () => {
    // Na própria tela o item continua visível (mesmo depois de importar tudo).
    item.hidden = !disponiveis && !location.hash.startsWith(`#/${ROTA}`);
    item.classList.toggle('destaque-dashy', disponiveis > 0);
    const cont = item.querySelector(`[data-contador="${ROTA}"]`);
    if (cont) { cont.textContent = disponiveis > 999 ? '999+' : String(disponiveis); cont.hidden = !disponiveis; }
    item.title = disponiveis ? `${numero(disponiveis)} lead(s) novos lidos do Dashy para importar` : '';
  };
  async function conferir() {
    try { disponiveis = (await ctx.repo.bases.resumoDashy())?.disponiveis || 0; } catch { return; }
    mostrar();
  }
  window.addEventListener(EVENTO, conferir);
  window.addEventListener('hashchange', mostrar);
  setInterval(conferir, 5 * 60_000);
  conferir();
}

// ---------------- Tela ----------------

export const importarDashy = {
  async montar(raiz, ctx) {
    const { repo } = ctx;
    if (!ctx.producao) {
      montar(raiz, aviso('A importação dos leads do Dashy funciona só na versão em produção. Na simulação, use “Importar base → Ler do CRM (Dashy)”.', 'info'));
      return {};
    }
    const campanhas = (await repo.campanhas.listar()).filter((c) => c.ativa);
    const sel = { campanha: (campanhas.find((c) => /padr[aã]o/i.test(c.nome)) || campanhas[0])?.id || '', dono: '', desmarcadas: new Set() };
    let resumo = null;
    let importando = false;

    function etapasVisiveis() {
      const porChave = new Map();
      for (const g of resumo.grupos || []) {
        if (sel.dono && g.dono !== sel.dono) continue;
        const e = porChave.get(g.chave) || { chave: g.chave, pipeline: g.pipeline, etapa: g.etapa, n: 0 };
        e.n += g.n;
        porChave.set(g.chave, e);
      }
      return [...porChave.values()];
    }
    function responsaveis() {
      const porDono = new Map();
      for (const g of resumo.grupos || []) porDono.set(g.dono, (porDono.get(g.dono) || 0) + g.n);
      return [...porDono.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    }
    const totalSelecionado = () => etapasVisiveis().filter((e) => !sel.desmarcadas.has(e.chave)).reduce((s, e) => s + e.n, 0);

    function renderTotal() {
      const n = totalSelecionado();
      const botao = raiz.querySelector('[data-acao="importar"]');
      if (botao) {
        botao.disabled = !n || importando || !sel.campanha;
        montar(botao, html`${icone(importando ? 'atualizar' : 'upload', 'p')} ${importando ? 'Importando…' : `Importar ${numero(n)} lead(s) para Meus leads`}`);
      }
    }

    function render() {
      const r = resumo;
      const cab = html`<section class="cartao">
        <div class="cab"><div class="dashy-cab-importar"><img src="img/dashy-logo.png" alt="Dashy CRM" class="logo-dashy-p"><h3>Leitura do Dashy</h3></div>
          <div class="acoes"><a class="btn p fantasma" href="#/dashy">Ver no módulo Dashy ${icone('seta', 'p')}</a></div></div>
        <div class="corpo"><div class="kpis">
          <div class="kpi"><span class="rotulo-kpi">Última leitura</span><span class="valor num" style="font-size:18px">${quando(r.ultima_leitura_em)}</span></div>
          <div class="kpi"><span class="rotulo-kpi">Leads lidos</span><span class="valor num">${numero(r.lidos)}</span></div>
          <div class="kpi destaque-kpi"><span class="rotulo-kpi">Novos para importar</span><span class="valor num" data-disponiveis>${numero(r.disponiveis)}</span></div>
          <div class="kpi"><span class="rotulo-kpi">Sem telefone válido</span><span class="valor num">${numero(r.sem_telefone)}</span></div>
          <div class="kpi"><span class="rotulo-kpi">Já importados</span><span class="valor num">${numero(r.ja_importados)}</span></div>
        </div></div></section>`;

      if (!r.lidos) {
        montar(raiz, html`${cab}<section class="cartao"><div class="corpo">${vazio('Nenhum lead lido do Dashy ainda',
          r.conectado ? 'Atualize a leitura no módulo Dashy. Quando ela terminar, os leads novos aparecem aqui.' : 'Conecte o seu Dashy em Integrações e faça a primeira leitura.')}
          <div class="grupo-botoes" style="justify-content:center;margin-top:12px"><a class="btn" href="#/${r.conectado ? 'dashy' : 'integracoes'}">${r.conectado ? 'Ir para o módulo Dashy' : 'Ir para Integrações'}</a></div></div></section>`);
        return;
      }
      if (!r.disponiveis) {
        montar(raiz, html`${cab}<section class="cartao"><div class="corpo">${vazio('Nada novo para importar',
          'Os leads lidos do Dashy com telefone válido já estão na discagem. Quando uma nova leitura trouxer leads novos, o botão “Importar leads” volta a ficar laranja no menu.')}
          <div class="grupo-botoes" style="justify-content:center;margin-top:12px"><a class="btn" href="#/leads?fonte=dashy">${icone('lista', 'p')} Ver os leads do Dashy em Meus leads</a></div></div></section>`);
        return;
      }

      const etapas = etapasVisiveis();
      const donos = responsaveis();
      montar(raiz, html`${cab}
        <section class="cartao">
          <div class="cab"><h3>Importar para a discagem</h3><span class="sub">os leads entram numa base nova de fonte Dashy</span></div>
          <div class="corpo" style="display:grid;gap:14px">
            <div class="filtros">
              <label class="rotulo">Campanha
                <select class="campo" data-sel="campanha">${campanhas.map((c) => html`<option value="${c.id}" ${c.id === sel.campanha ? 'selected' : ''}>${c.nome}</option>`)}</select>
              </label>
              <label class="rotulo">Responsável no Dashy
                <select class="campo" data-sel="dono">
                  <option value="">Todos (${numero(r.disponiveis)})</option>
                  ${donos.map(([d, n]) => html`<option value="${d}" ${d === sel.dono ? 'selected' : ''}>${d || 'Sem responsável'}${r.meu_nome && d === r.meu_nome ? ' (você)' : ''} (${numero(n)})</option>`)}
                </select>
              </label>
            </div>
            <div>
              <div class="filtros" style="margin-bottom:6px"><span class="rotulo">Etapas do Dashy</span>
                <button type="button" class="btn p fantasma" data-acao="todas">Marcar todas</button>
                <button type="button" class="btn p fantasma" data-acao="nenhuma">Desmarcar todas</button></div>
              <div class="tabela-wrap"><table class="tabela">
                <thead><tr><th style="width:36px"></th><th>Pipeline</th><th>Etapa</th><th class="num">Leads novos</th></tr></thead>
                <tbody>${etapas.map((e) => html`<tr>
                  <td><input type="checkbox" class="caixa-marcar" data-etapa="${e.chave}" ${sel.desmarcadas.has(e.chave) ? '' : 'checked'} aria-label="Importar ${e.etapa || 'sem etapa'}"></td>
                  <td>${e.pipeline || '—'}</td><td>${e.etapa || 'Sem etapa'}</td><td class="num">${numero(e.n)}</td>
                </tr>`)}</tbody></table></div>
            </div>
            <p class="fraco pequeno">Só entram leads com telefone válido que ainda não foram importados. Telefone que já é lead na campanha fica de fora (como na planilha). Depois de importar, a preditiva liga esses leads quando a fonte da operação for <strong>Dashy</strong>.</p>
            <div class="grupo-botoes" style="justify-content:flex-end">
              <button type="button" class="btn primario" data-acao="importar"></button>
            </div>
          </div>
        </section>`);
      renderTotal();
    }

    async function carregar() {
      resumo = await repo.bases.resumoDashy();
      // Etapas que sumiram da leitura não ficam presas como desmarcadas.
      const chaves = new Set((resumo.grupos || []).map((g) => g.chave));
      for (const c of [...sel.desmarcadas]) if (!chaves.has(c)) sel.desmarcadas.delete(c);
      render();
    }

    async function importar() {
      const etapas = etapasVisiveis();
      const marcadas = etapas.filter((e) => !sel.desmarcadas.has(e.chave)).map((e) => e.chave);
      if (!marcadas.length || !sel.campanha) return;
      importando = true;
      renderTotal();
      try {
        const r = await repo.bases.importarDashy({
          campanhaId: sel.campanha,
          etapas: marcadas.length === etapas.length ? null : marcadas,
          dono: sel.dono || null,
        });
        window.dispatchEvent(new Event(EVENTO));
        if (!r.importados) {
          toast(`Nenhum lead novo: ${numero(r.duplicados)} telefone(s) já eram leads nesta campanha.`, 'atencao', 7000);
          importando = false;
          await carregar();
          return;
        }
        ctx.discador?.reavaliar();
        toast(`${numero(r.importados)} lead(s) do Dashy importado(s) para Meus leads${r.duplicados ? ` (${numero(r.duplicados)} já eram leads na campanha e ficaram de fora)` : ''}.`, 'bom', 7000);
        ctx.navegar('leads?fonte=dashy');
      } catch (e) {
        importando = false;
        renderTotal();
        toast(e.message, 'critico');
      }
    }

    raiz.addEventListener('change', (e) => {
      const t = e.target;
      if (t.dataset.sel === 'campanha') { sel.campanha = t.value; renderTotal(); }
      if (t.dataset.sel === 'dono') { sel.dono = t.value; render(); }
      if (t.dataset.etapa !== undefined) {
        if (t.checked) sel.desmarcadas.delete(t.dataset.etapa); else sel.desmarcadas.add(t.dataset.etapa);
        renderTotal();
      }
    });
    raiz.addEventListener('click', (e) => {
      const b = e.target.closest('[data-acao]');
      if (!b) return;
      if (b.dataset.acao === 'todas') { sel.desmarcadas.clear(); render(); }
      if (b.dataset.acao === 'nenhuma') { etapasVisiveis().forEach((x) => sel.desmarcadas.add(x.chave)); render(); }
      if (b.dataset.acao === 'importar' && !importando) importar();
    });
    const aoMudar = () => { if (!importando) carregar().catch(() => {}); };
    window.addEventListener(EVENTO, aoMudar);

    try {
      await carregar();
    } catch (e) {
      montar(raiz, aviso(`Não foi possível ler o resumo do Dashy: ${e.message}`, 'critico'));
    }
    return { destruir() { window.removeEventListener(EVENTO, aoMudar); } };
  },
};
