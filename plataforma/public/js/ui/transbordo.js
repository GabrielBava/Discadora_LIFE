// Transbordo: leads que o stop-loss (ou o SDR) tirou da discagem para mensagem.
// O SDR copia a mensagem pronta, marca como enviada ou devolve para a discagem.

import { html, montar, telefone, moeda, dataHora, numero, DIA } from '../util.js';
import { agora } from '../relogio.js';
import { MOTIVOS_TRANSBORDO } from '../dominio/stoploss.js';
import { icone } from './icones.js';
import { toast, vazio, segmentado, kpi } from './componentes.js';

const POR_PAGINA = 50;

export default {
  async montar(raiz, ctx) {
    const { repo } = ctx;
    const admin = ctx.usuario.papel === 'admin';
    const f = { aba: 'pendente', campanha: '', dono: '', motivo: '' };
    let limite = POR_PAGINA;
    const campanhas = await repo.campanhas.listar();
    const campPorId = new Map(campanhas.map((c) => [c.id, c]));
    const sdrs = (await repo.usuarios.listar()).filter((u) => u.papel === 'sdr');
    const nomes = ctx.nomes();

    montar(raiz, html`
      <div class="kpis" data-kpis></div>
      <div class="filtros">
        ${segmentado('aba', [{ valor: 'pendente', rotulo: 'Pendentes' }, { valor: 'tratados', rotulo: 'Tratados' }], f.aba, 'Ver')}
        <select class="campo" data-f="campanha"><option value="">Todas as campanhas</option>${campanhas.map((c) => html`<option value="${c.id}">${c.nome}</option>`)}</select>
        <select class="campo" data-f="motivo"><option value="">Todos os motivos</option>${Object.entries(MOTIVOS_TRANSBORDO).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select>
        ${admin ? html`<select class="campo" data-f="dono"><option value="">Todos os SDRs</option>${sdrs.map((u) => html`<option value="${u.id}">${u.nome}</option>`)}</select>` : ''}
      </div>
      <section class="cartao"><div class="corpo" data-lista></div></section>`);

    async function render() {
      const [itens, leads] = await Promise.all([repo.transbordo.listar(), repo.leads.listar()]);
      const leadPorId = new Map(leads.map((l) => [l.id, l]));
      const t = agora();
      const semana = itens.filter((i) => i.tratado_em && i.tratado_em >= t - 7 * DIA);
      const pendentes = itens.filter((i) => i.status === 'pendente');
      montar(raiz.querySelector('[data-kpis]'), html`
        ${kpi({ rotulo: 'Pendentes', valor: numero(pendentes.length), comparacao: false, det: 'aguardando mensagem' })}
        ${kpi({ rotulo: 'Enviadas (7 dias)', valor: numero(semana.filter((i) => i.status === 'enviado').length), comparacao: false })}
        ${kpi({ rotulo: 'Devolvidas (7 dias)', valor: numero(semana.filter((i) => i.status === 'devolvido').length), comparacao: false, det: 'voltaram para a discagem' })}
        ${kpi({ rotulo: 'Custo médio na saída', valor: moeda(pendentes.length ? pendentes.reduce((s, i) => s + (i.custo_no_momento || 0), 0) / pendentes.length : 0), comparacao: false, det: 'gasto em ligações por lead pendente' })}`);
      const lista = itens.filter((i) => (f.aba === 'pendente' ? i.status === 'pendente' : i.status !== 'pendente')
        && (!f.campanha || i.campanha_id === f.campanha) && (!f.dono || i.dono_id === f.dono) && (!f.motivo || i.motivo === f.motivo));
      const alvo = raiz.querySelector('[data-lista]');
      if (!lista.length) { montar(alvo, vazio(f.aba === 'pendente' ? 'Nenhum lead aguardando mensagem' : 'Nada tratado ainda', 'O stop-loss manda para cá os leads que não compensam mais ligar.')); return; }
      montar(alvo, html`<div class="tabela-wrap"><table class="tabela">
        <thead><tr><th>Lead</th><th>Campanha</th>${admin ? html`<th>SDR</th>` : ''}<th>Motivo</th><th class="num">Tentativas</th><th class="num">Custo</th><th>Mensagem pronta</th><th>${f.aba === 'pendente' ? 'Entrou' : 'Situação'}</th><th></th></tr></thead>
        <tbody>${lista.slice(0, limite).map((i) => {
          const l = leadPorId.get(i.lead_id);
          return html`<tr>
            <td><span class="nome-lead clicavel" data-lead="${i.lead_id}" style="cursor:pointer;text-decoration:underline dotted">${l?.nome || '—'}</span><br><small class="fraco">${l ? telefone(l.telefone) : ''}</small></td>
            <td>${campPorId.get(i.campanha_id)?.nome || '—'}</td>
            ${admin ? html`<td>${nomes.get(i.dono_id) || '—'}</td>` : ''}
            <td><span class="pilula atencao">${MOTIVOS_TRANSBORDO[i.motivo] || i.motivo}</span>${i.detalhe ? html`<br><small class="fraco">${i.detalhe}</small>` : ''}</td>
            <td class="num">${i.tentativas}</td>
            <td class="num">${moeda(i.custo_no_momento)}</td>
            <td style="max-width:340px"><small>${i.mensagem}</small></td>
            <td>${f.aba === 'pendente' ? dataHora(i.criado_em) : html`<span class="pilula ${i.status === 'enviado' ? 'bom' : 'info'}">${i.status === 'enviado' ? 'Enviada' : 'Devolvida'}</span><br><small class="fraco">${dataHora(i.tratado_em)}</small>`}</td>
            <td>${i.status === 'pendente' ? html`<div class="grupo-botoes" style="flex-wrap:nowrap">
              <button type="button" class="btn p icone" data-copiar="${i.id}" title="Copiar mensagem" aria-label="Copiar mensagem">${icone('copiar', 'p')}</button>
              <button type="button" class="btn p sucesso" data-tratar="enviado" data-id="${i.id}">${icone('enviar', 'p')} Enviada</button>
              <button type="button" class="btn p" data-tratar="devolvido" data-id="${i.id}" title="Volta para a fila de discagem">${icone('desfazer', 'p')} Devolver</button>
            </div>` : ''}</td>
          </tr>`;
        })}</tbody></table></div>
        ${lista.length > limite ? html`<div class="mais-linhas"><span class="fraco pequeno">Mostrando ${numero(limite)} de ${numero(lista.length)}</span><button type="button" class="btn p" data-acao="mais">Mostrar mais ${numero(Math.min(POR_PAGINA, lista.length - limite))}</button></div>` : ''}`);
      raiz._itens = itens;
    }

    raiz.addEventListener('change', (e) => {
      const campo = e.target.dataset.f;
      if (!campo) return;
      f[campo] = e.target.value;
      limite = POR_PAGINA;
      render();
    });
    raiz.addEventListener('click', async (e) => {
      const lead = e.target.closest('[data-lead]');
      if (lead) { ctx.abrirLead(lead.dataset.lead); return; }
      const b = e.target.closest('button');
      if (!b) return;
      if (b.closest('[data-segmentado="aba"]')) {
        f.aba = b.dataset.valor;
        limite = POR_PAGINA;
        raiz.querySelectorAll('[data-segmentado="aba"] button').forEach((x) => { x.classList.toggle('ativo', x === b); x.setAttribute('aria-pressed', String(x === b)); });
        render();
        return;
      }
      if (b.dataset.acao === 'mais') { limite += POR_PAGINA; render(); return; }
      if (b.dataset.copiar) {
        const item = (raiz._itens || []).find((i) => i.id === b.dataset.copiar);
        try {
          await navigator.clipboard.writeText(item.mensagem);
          toast('Mensagem copiada.', 'bom');
        } catch {
          toast('Não foi possível copiar automaticamente. Selecione o texto da mensagem.', 'atencao');
        }
        return;
      }
      if (b.dataset.tratar) {
        try {
          await repo.transbordo.tratar(b.dataset.id, b.dataset.tratar);
          if (b.dataset.tratar === 'devolvido') ctx.discador?.reavaliar();
          toast(b.dataset.tratar === 'enviado' ? 'Marcado como enviado.' : 'Lead devolvido para a discagem.', 'bom');
          render();
        } catch (err) {
          toast(err.message, 'critico');
        }
      }
    });

    await render();
    return {
      aoMudarDados(tabelas) { if (tabelas.has('transbordo') || tabelas.has('*')) render(); },
    };
  },
};
