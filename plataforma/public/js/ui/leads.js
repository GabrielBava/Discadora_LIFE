// Meus leads (SDR) / Leads & bases (admin): busca, filtros, status, tentativas,
// custo acumulado, travas e acesso à ficha com a esteira.

import { html, montar, telefone, moeda, hora, dataHora, normalizar, numero, data } from '../util.js';
import { STATUS_LEAD, RETORNOS, TRAVAS, DDDS } from '../config.js';
import { agora } from '../relogio.js';
import { icone } from './icones.js';
import { pilulaStatus, vazio, toast, segmentado } from './componentes.js';

const POR_PAGINA = 100;

export default {
  async montar(raiz, ctx) {
    const { repo } = ctx;
    const admin = ctx.usuario.papel === 'admin';
    const f = { aba: 'leads', busca: '', campanha: '', status: '', dono: '', limite: POR_PAGINA };
    const [campanhas, usuarios] = await Promise.all([repo.campanhas.listar(), repo.usuarios.listar()]);
    const sdrs = usuarios.filter((u) => u.papel === 'sdr');
    const nomes = ctx.nomes();
    const campPorId = new Map(campanhas.map((c) => [c.id, c]));

    montar(raiz, html`
      <div class="filtros">
        ${segmentado('aba', [{ valor: 'leads', rotulo: 'Leads' }, { valor: 'bases', rotulo: 'Bases' }], f.aba, 'Ver')}
        <input class="campo" type="search" data-f="busca" placeholder="Buscar nome, telefone ou e-mail" style="min-width:260px">
        <select class="campo" data-f="campanha"><option value="">Todas as campanhas</option>${campanhas.map((c) => html`<option value="${c.id}">${c.nome}</option>`)}</select>
        <select class="campo" data-f="status"><option value="">Todos os status</option>${Object.entries(STATUS_LEAD).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select>
        ${admin ? html`<select class="campo" data-f="dono"><option value="">Todos os SDRs</option>${sdrs.map((u) => html`<option value="${u.id}">${u.nome}</option>`)}</select>` : ''}
        <span class="fraco pequeno" data-contagem style="margin-left:auto"></span>
      </div>
      <section class="cartao"><div class="corpo" data-lista></div></section>`);

    const lista = raiz.querySelector('[data-lista]');

    async function renderLeads() {
      const todos = await repo.leads.listar({ campanhaId: f.campanha || undefined, status: f.status || undefined, donoId: f.dono || undefined });
      const termo = normalizar(f.busca);
      const digitos = f.busca.replace(/\D/g, '');
      const filtrados = todos
        .filter((l) => !termo || normalizar(l.nome).includes(termo) || (l.email && normalizar(l.email).includes(termo)) || (digitos.length >= 3 && l.telefone.includes(digitos)))
        .sort((a, b) => (b.atualizado_em || 0) - (a.atualizado_em || 0));
      montar(raiz.querySelector('[data-contagem]'), html`${numero(filtrados.length)} lead(s)`);
      if (!filtrados.length) { montar(lista, vazio('Nenhum lead encontrado', 'Ajuste os filtros ou importe uma base.')); return; }
      const t = agora();
      const pagina = filtrados.slice(0, f.limite);
      montar(lista, html`<div class="tabela-wrap"><table class="tabela">
        <thead><tr>
          <th>Lead</th><th>Telefone</th><th>Campanha</th>${admin ? html`<th>SDR</th>` : ''}<th>Status</th>
          <th class="num">Tentativas</th><th>Último retorno</th><th class="num">Custo acum.</th><th>Próxima</th><th>Travas</th>${ctx.discador ? html`<th></th>` : ''}
        </tr></thead>
        <tbody>${pagina.map((l) => {
          const c = campPorId.get(l.campanha_id);
          const travado = (l.travas || []).length > 0;
          const ativo = ['novo', 'em_tentativa'].includes(l.status);
          return html`<tr class="clicavel" data-lead="${l.id}">
            <td><span class="nome-lead">${l.nome}</span>${l.email ? html`<br><small class="fraco">${l.email}</small>` : ''}</td>
            <td class="num">${telefone(l.telefone)}<br><small class="fraco">DDD ${l.ddd} ${DDDS[l.ddd]?.[0] || ''}</small></td>
            <td>${c?.nome || '—'}<br><small class="fraco">${l.origem}</small></td>
            ${admin ? html`<td>${nomes.get(l.dono_id) || '—'}</td>` : ''}
            <td>${pilulaStatus(l.status)}${l.agendado_para ? html`<br><small class="fraco">${dataHora(l.agendado_para)}</small>` : ''}</td>
            <td class="num">${l.tentativas || 0}/${c?.max_tentativas ?? '—'}</td>
            <td>${RETORNOS[l.ultimo_retorno]?.curto || '—'}${l.ultima_tentativa_em ? html`<br><small class="fraco">${data(l.ultima_tentativa_em)} ${hora(l.ultima_tentativa_em)}</small>` : ''}</td>
            <td class="num">${moeda(l.custo_acumulado)}</td>
            <td>${ativo && l.proxima_tentativa_em && l.proxima_tentativa_em > t ? hora(l.proxima_tentativa_em) : ativo ? 'liberado' : '—'}</td>
            <td>${(l.travas || []).map((x) => html`<span class="pilula critico" style="margin:1px">${TRAVAS[x] || x}</span>`)}</td>
            ${ctx.discador ? html`<td>${ativo ? html`<button type="button" class="btn p sucesso" data-ligar="${l.id}" title="${travado ? 'Lead com trava de discagem' : ''}" ${travado ? 'disabled' : ''}>${icone('fone', 'p')} Ligar</button>` : ''}</td>` : ''}
          </tr>`;
        })}</tbody></table></div>
        ${filtrados.length > f.limite ? html`<div style="display:flex;justify-content:center;margin-top:12px"><button type="button" class="btn" data-acao="mais">Mostrar mais ${numero(Math.min(POR_PAGINA, filtrados.length - f.limite))}</button></div>` : ''}`);
    }

    async function renderBases() {
      const [bases, leads] = await Promise.all([repo.bases.listar(), repo.leads.listar()]);
      const porBase = new Map();
      for (const l of leads) {
        const b = porBase.get(l.base_id) || { total: 0, discagem: 0, contato: 0, agendados: 0, transbordo: 0 };
        b.total++;
        if (['novo', 'em_tentativa'].includes(l.status)) b.discagem++;
        if (l.teve_contato) b.contato++;
        if (l.status === 'agendado') b.agendados++;
        if (l.status === 'transbordo') b.transbordo++;
        porBase.set(l.base_id, b);
      }
      const filtradas = bases.filter((b) => (!f.campanha || b.campanha_id === f.campanha) && (!f.dono || b.dono_id === f.dono) && (!f.busca || normalizar(b.nome).includes(normalizar(f.busca))));
      montar(raiz.querySelector('[data-contagem]'), html`${numero(filtradas.length)} base(s)`);
      if (!filtradas.length) { montar(lista, vazio('Nenhuma base', 'Importe uma planilha ou leia do CRM.')); return; }
      montar(lista, html`<div class="tabela-wrap"><table class="tabela">
        <thead><tr><th>Base</th><th>Campanha</th><th>Origem</th>${admin ? html`<th>SDR</th>` : ''}<th>Importada</th><th class="num">Leads</th><th class="num">Rejeitadas</th><th class="num">Em discagem</th><th class="num">Com contato</th><th class="num">Agendados</th><th class="num">Transbordo</th></tr></thead>
        <tbody>${filtradas.map((b) => {
          const s = porBase.get(b.id) || { total: 0, discagem: 0, contato: 0, agendados: 0, transbordo: 0 };
          return html`<tr>
            <td class="nome-lead">${b.nome}${b.arquivo_nome ? html`<br><small class="fraco">${b.arquivo_nome}</small>` : ''}</td>
            <td>${campPorId.get(b.campanha_id)?.nome || '—'}</td>
            <td>${{ arquivo: 'Planilha', crm: 'CRM (Dashy)', manual: 'Discagem avulsa' }[b.origem] || b.origem}</td>
            ${admin ? html`<td>${nomes.get(b.dono_id) || '—'}</td>` : ''}
            <td class="num">${dataHora(b.criado_em)}</td>
            <td class="num">${numero(s.total)}</td>
            <td class="num">${numero(b.rejeitados)}</td>
            <td class="num">${numero(s.discagem)}</td>
            <td class="num">${numero(s.contato)}</td>
            <td class="num">${numero(s.agendados)}</td>
            <td class="num">${numero(s.transbordo)}</td>
          </tr>`;
        })}</tbody></table></div>`);
    }

    const render = () => (f.aba === 'leads' ? renderLeads() : renderBases());

    let timer = null;
    raiz.addEventListener('input', (e) => {
      const campo = e.target.dataset.f;
      if (!campo) return;
      f[campo] = e.target.value;
      f.limite = POR_PAGINA;
      clearTimeout(timer);
      timer = setTimeout(render, campo === 'busca' ? 200 : 0);
    });
    raiz.addEventListener('click', async (e) => {
      const b = e.target.closest('button, tr[data-lead]');
      if (!b) return;
      if (b.closest('[data-segmentado="aba"]')) {
        f.aba = b.dataset.valor;
        raiz.querySelectorAll('[data-segmentado="aba"] button').forEach((x) => { x.classList.toggle('ativo', x === b); x.setAttribute('aria-pressed', String(x === b)); });
        raiz.querySelector('[data-f="status"]').hidden = f.aba === 'bases';
        render();
        return;
      }
      if (b.dataset.ligar) {
        e.stopPropagation();
        try { await ctx.discador.discarManual(b.dataset.ligar); } catch (err) { toast(err.message, 'atencao'); }
        return;
      }
      if (b.dataset.acao === 'mais') { f.limite += POR_PAGINA; render(); return; }
      if (b.matches('tr[data-lead]')) ctx.abrirLead(b.dataset.lead);
    });

    await render();
    return {
      aoMudarDados(tabelas) {
        if (tabelas.has('leads') || tabelas.has('bases') || tabelas.has('*')) {
          if (!raiz.contains(document.activeElement) || document.activeElement.tagName !== 'INPUT') render();
        }
      },
      destruir() { clearTimeout(timer); },
    };
  },
};
