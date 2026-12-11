// Importação de base por usuário: planilha no padrão rígido de colunas ou
// leitura do CRM (Dashy, simulada). A validação roda aqui para a prévia e,
// no Marco 2, de novo no servidor (POST /api/importar).

import { html, montar, numero, uuid, baixarArquivo, telefone, agrupar, data } from '../util.js';
import { COLUNAS_IMPORTACAO, MAX_LINHAS_IMPORTACAO } from '../config.js';
import { agora } from '../relogio.js';
import { validarPlanilha, modeloCsv } from '../dominio/importacao.js';
import { Planilha } from '../vendor/planilha.js';
import { leadsDoCrm } from '../dados/semente.js';
import { icone } from './icones.js';
import { toast, aviso } from './componentes.js';

const ROTULO_STATUS = { ok: 'Válida', erro: 'Erro', duplicada: 'Duplicada no arquivo', existente: 'Já existe' };
const ORDEM_STATUS = { erro: 0, duplicada: 1, existente: 2, ok: 3 };

function baixarBlob(nome, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default {
  async montar(raiz, ctx) {
    const { repo } = ctx;
    const admin = ctx.usuario.papel === 'admin';
    const campanhas = (await repo.campanhas.listar()).filter((c) => c.ativa);
    const sdrs = (await repo.usuarios.listar()).filter((u) => u.papel === 'sdr' && u.status === 'ativo');
    let estado = null; // { origem, arquivoNome, resultado, nomeBase }

    montar(raiz, html`
      <div class="grade lado-e">
        <section class="cartao">
          <div class="cab"><h3>Padrão da planilha</h3></div>
          <div class="corpo" style="display:grid;gap:12px">
            <p class="mudo">Cabeçalho exato, nesta ordem (uma linha por lead):</p>
            <div class="colunas-padrao">${COLUNAS_IMPORTACAO.map((c) => html`<code>${c}</code>`)}</div>
            <ul class="mudo pequeno" style="margin:0;padding-left:18px;display:grid;gap:4px">
              <li><strong>telefone</strong> com DDD (10 ou 11 dígitos; o +55 é opcional)</li>
              <li><strong>campanha</strong> igual ao nome de uma campanha ativa</li>
              <li><strong>origem</strong> obrigatória (ex.: Site, Facebook Ads, Indicação)</li>
              <li><strong>email</strong> e <strong>observacao</strong> são opcionais</li>
              <li>Até ${numero(MAX_LINHAS_IMPORTACAO)} linhas por arquivo · .xlsx ou .csv</li>
              <li>Telefone repetido na mesma campanha é ignorado</li>
            </ul>
            <div class="grupo-botoes">
              <button type="button" class="btn p" data-acao="modelo-csv">${icone('download', 'p')} Modelo .csv</button>
              <button type="button" class="btn p" data-acao="modelo-xlsx">${icone('download', 'p')} Modelo .xlsx</button>
            </div>
            <div><span class="rotulo">Campanhas ativas</span><div class="bloqueios" style="margin-top:6px">${campanhas.map((c) => html`<span class="pilula">${c.nome}</span>`)}</div></div>
          </div>
        </section>
        <div class="grade" style="align-content:start">
          <section class="cartao">
            <div class="cab"><h3>1. Origem dos leads</h3></div>
            <div class="corpo" style="display:grid;gap:14px">
              ${admin ? html`<label class="rotulo">Importar para o SDR <select class="campo" data-dono>${sdrs.map((u) => html`<option value="${u.id}">${u.nome}</option>`)}</select></label>` : ''}
              <label class="soltar" data-soltar tabindex="0">
                <input type="file" accept=".csv,.xlsx,.txt" data-arquivo hidden>
                ${icone('upload', 'g')}
                <strong>Arraste a planilha aqui ou clique para escolher</strong>
                <span class="fraco pequeno">.xlsx ou .csv no padrão acima</span>
              </label>
              ${ctx.producao ? html`<p class="fraco pequeno">${icone('banco', 'p')} Leitura direta do CRM (Dashy): numa próxima etapa. Por enquanto, exporte do CRM para planilha no padrão acima.</p>` : html`<div style="display:grid;gap:8px">
                <span class="rotulo">Ou ler do CRM (Dashy)</span>
                <div class="filtros">
                  <select class="campo" data-crm-campanha>${campanhas.map((c) => html`<option value="${c.id}">${c.nome}</option>`)}</select>
                  <select class="campo" data-crm-qtd style="min-width:120px"><option value="20">20 leads</option><option value="50" selected>50 leads</option><option value="100">100 leads</option></select>
                  <button type="button" class="btn" data-acao="crm">${icone('banco', 'p')} Ler do CRM</button>
                </div>
                <p class="fraco pequeno">Simulado no MVP: gera leads de exemplo. No sistema real, a leitura passa por uma rota do servidor e a chave do Dashy fica só lá.</p>
              </div>`}
            </div>
          </section>
          <section class="cartao" data-previa hidden></section>
        </div>
      </div>`);

    const previa = raiz.querySelector('[data-previa]');
    const inputArquivo = raiz.querySelector('[data-arquivo]');
    const soltar = raiz.querySelector('[data-soltar]');

    function validar(matriz, origem, arquivoNome, nomeBase) {
      const resultado = validarPlanilha(matriz, { campanhas, existentes: repo.leads.existentes() });
      estado = { origem, arquivoNome, resultado, nomeBase };
      renderPrevia();
    }

    function renderPrevia() {
      previa.hidden = false;
      const { resultado, arquivoNome, origem } = estado;
      const r = resultado.resumo;
      if (!resultado.cabecalho.ok) {
        montar(previa, html`<div class="cab"><h3>2. Conferência</h3><span class="sub">${arquivoNome || ''}</span></div>
          <div class="corpo" style="display:grid;gap:12px">${aviso(html`<strong>Arquivo recusado.</strong> ${resultado.cabecalho.erro}`, 'critico')}
          <p class="mudo">Baixe o modelo, copie seus dados para ele e envie de novo.</p></div>`);
        return;
      }
      const linhas = [...resultado.linhas].sort((a, b) => ORDEM_STATUS[a.status] - ORDEM_STATUS[b.status] || a.n - b.n);
      montar(previa, html`<div class="cab"><h3>2. Conferência</h3><span class="sub">${origem === 'crm' ? 'Leitura do CRM (Dashy)' : arquivoNome}</span></div>
        <div class="corpo" style="display:grid;gap:14px">
          <div class="kpis">
            <div class="kpi"><span class="rotulo-kpi">Linhas</span><span class="valor num">${numero(r.total)}</span></div>
            <div class="kpi"><span class="rotulo-kpi">Válidas</span><span class="valor num">${numero(r.validas)}</span></div>
            <div class="kpi"><span class="rotulo-kpi">Com erro</span><span class="valor num">${numero(r.erros)}</span></div>
            <div class="kpi"><span class="rotulo-kpi">Duplicadas no arquivo</span><span class="valor num">${numero(r.duplicadas)}</span></div>
            <div class="kpi"><span class="rotulo-kpi">Já existem</span><span class="valor num">${numero(r.existentes)}</span></div>
          </div>
          ${r.erros ? aviso(`${r.erros} linha(s) com erro não entram. Corrija na planilha e importe de novo se precisar.`, 'atencao') : ''}
          <label class="rotulo">Nome da base <input class="campo" data-nome-base maxlength="80" value="${estado.nomeBase}"></label>
          <div class="rolagem"><table class="tabela">
            <thead><tr><th class="num">Linha</th><th>Situação</th><th>Nome</th><th>Telefone</th><th>Campanha</th><th>Origem</th><th>Problema</th></tr></thead>
            <tbody>${linhas.slice(0, 300).map((l) => html`<tr class="${l.status === 'erro' ? 'linha-erro' : l.status !== 'ok' ? 'linha-aviso' : ''}">
              <td class="num">${l.n}</td>
              <td><span class="pilula ${l.status === 'ok' ? 'bom' : l.status === 'erro' ? 'critico' : 'atencao'}">${ROTULO_STATUS[l.status]}</span></td>
              <td>${l.dados.nome}</td>
              <td class="num">${l.dados.ddd ? telefone(l.dados.telefone) : l.dados.telefone}</td>
              <td>${l.dados.campanha_nome}</td>
              <td>${l.dados.origem}</td>
              <td class="pequeno">${l.erros.join(' · ') || (l.status === 'duplicada' ? 'Telefone repetido no arquivo' : l.status === 'existente' ? 'Já está cadastrado nesta campanha' : '')}</td>
            </tr>`)}</tbody></table></div>
          ${linhas.length > 300 ? html`<p class="fraco pequeno">Mostrando 300 de ${numero(linhas.length)} linhas (erros primeiro).</p>` : ''}
          <div class="grupo-botoes" style="justify-content:flex-end">
            <button type="button" class="btn" data-acao="cancelar">Cancelar</button>
            <button type="button" class="btn primario" data-acao="importar" ${r.validas ? '' : 'disabled'}>${icone('upload', 'p')} Importar ${numero(r.validas)} lead(s)</button>
          </div>
        </div>`);
    }

    async function lerArquivo(arquivo) {
      if (!arquivo) return;
      try {
        const matriz = await Planilha.lerArquivo(arquivo);
        validar(matriz, 'arquivo', arquivo.name, arquivo.name.replace(/\.[^.]+$/, '').slice(0, 80));
      } catch (e) {
        toast(e.message || 'Não foi possível ler o arquivo.', 'critico');
      }
    }

    async function importar() {
      const validas = estado.resultado.linhas.filter((l) => l.status === 'ok');
      if (!validas.length) return;
      const nomeBase = (raiz.querySelector('[data-nome-base]').value || 'Base importada').trim().slice(0, 80);
      const donoId = admin ? raiz.querySelector('[data-dono]').value : ctx.usuario.id;
      const rejeitadas = estado.resultado.linhas.length - validas.length;
      const momento = agora();
      const grupos = agrupar(validas, (l) => l.dados.campanha_id);
      let total = 0;
      let duplicados = 0;
      let primeira = true;
      for (const [campanhaId, linhas] of grupos) {
        const campanha = campanhas.find((c) => c.id === campanhaId);
        const nome = grupos.size > 1 ? `${nomeBase} · ${campanha.nome}` : nomeBase;
        const base = {
          id: uuid(), nome, dono_id: donoId, campanha_id: campanhaId, origem: estado.origem,
          arquivo_nome: estado.origem === 'arquivo' ? estado.arquivoNome : null,
          total_linhas: linhas.length + (primeira ? rejeitadas : 0), importados: linhas.length, rejeitados: primeira ? rejeitadas : 0,
          importado_por: ctx.usuario.id, criado_em: momento,
        };
        const leads = linhas.map((l, i) => ({
          id: uuid(), base_id: base.id, campanha_id: campanhaId, dono_id: donoId, nome: l.dados.nome, telefone: l.dados.telefone, ddd: l.dados.ddd,
          email: l.dados.email, origem: l.dados.origem, observacao: l.dados.observacao, status: 'novo', travas: [], tentativas: 0,
          caixas_postais_seguidas: 0, teve_contato: false, custo_acumulado: 0, ultimo_retorno: null, ultima_tentativa_em: null,
          proxima_tentativa_em: null, agendado_para: null, criado_em: momento + i, atualizado_em: momento,
        }));
        const eventos = leads.map((l) => ({ id: uuid(), lead_id: l.id, usuario_id: ctx.usuario.id, tipo: 'importado', descricao: `Importado na base “${nome}”${estado.origem === 'crm' ? ' (CRM)' : ''}`, criado_em: momento }));
        let r;
        try {
          r = await repo.bases.criar({ base, leads, eventos });
        } catch (e) {
          toast(e.message, 'critico');
          if (total) toast(`${numero(total)} lead(s) já tinham sido importados antes do erro.`, 'atencao', 7000);
          return;
        }
        // Produção: o banco confere de novo e pula telefone que já existe na campanha.
        total += r?.importados ?? leads.length;
        duplicados += r?.duplicados || 0;
        primeira = false;
      }
      ctx.discador?.reavaliar();
      estado = null;
      montar(previa, html`<div class="corpo" style="display:grid;gap:12px">
        ${aviso(html`<strong>${numero(total)} lead(s) importado(s)</strong> em “${nomeBase}”${rejeitadas ? `; ${rejeitadas} linha(s) ficaram de fora` : ''}${duplicados ? `; ${duplicados} telefone(s) já eram leads nesta campanha e foram pulados` : ''}. Eles já entram na fila da preditiva, respeitando turnos e janelas.`, 'bom')}
        <div class="grupo-botoes">
          <a class="btn" href="#/leads">${icone('lista', 'p')} Ver os leads</a>
          ${ctx.discador ? html`<a class="btn primario" href="#/operacao">${icone('fone', 'p')} Ir para a operação</a>` : ''}
        </div></div>`);
      toast(`${numero(total)} lead(s) importado(s).`, 'bom');
    }

    raiz.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-acao]');
      if (!b) return;
      const acao = b.dataset.acao;
      if (acao === 'modelo-csv') baixarArquivo('modelo-importacao-discadora.csv', modeloCsv(campanhas));
      if (acao === 'modelo-xlsx') {
        const exemplo = campanhas[0]?.nome || 'Nome da campanha';
        baixarBlob('modelo-importacao-discadora.xlsx', Planilha.escreverXlsx([
          COLUNAS_IMPORTACAO,
          ['Maria da Silva', '(11) 98765-4321', 'maria@example.com', exemplo, 'Site', ''],
          ['João Pereira', '21 99876-5432', '', exemplo, 'Indicação', 'Pediu ligação à tarde'],
        ], 'Leads'));
      }
      if (acao === 'crm' && !ctx.producao) {
        const campanha = campanhas.find((c) => c.id === raiz.querySelector('[data-crm-campanha]').value);
        const qtd = Number(raiz.querySelector('[data-crm-qtd]').value);
        const linhas = leadsDoCrm(qtd, campanha.nome, Date.now());
        validar([COLUNAS_IMPORTACAO, ...linhas], 'crm', null, `CRM Dashy · ${campanha.nome} · ${data(agora())}`);
        toast(`${qtd} leads lidos do CRM (simulado).`, 'info');
      }
      if (acao === 'cancelar') { estado = null; previa.hidden = true; }
      if (acao === 'importar') { b.disabled = true; await importar(); }
    });
    inputArquivo.addEventListener('change', () => { lerArquivo(inputArquivo.files[0]); inputArquivo.value = ''; });
    soltar.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); inputArquivo.click(); } });
    soltar.addEventListener('dragover', (e) => { e.preventDefault(); soltar.classList.add('sobre'); });
    soltar.addEventListener('dragleave', () => soltar.classList.remove('sobre'));
    soltar.addEventListener('drop', (e) => {
      e.preventDefault();
      soltar.classList.remove('sobre');
      lerArquivo(e.dataTransfer.files[0]);
    });
    return {};
  },
};
