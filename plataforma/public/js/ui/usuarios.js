// Usuários & acesso: lista de acesso (whitelist), ramal, BINA, modo do webphone
// e o status do token da Api4Com. O token NUNCA é guardado no navegador: no MVP
// o campo só marca o status; no Marco 3 ele vai direto para o backend.

import { html, montar, telefone, normalizar, dataHora, numero } from '../util.js';
import { normalizarTelefone } from '../dominio/importacao.js';
import { icone } from './icones.js';
import { abrirModal, toast, confirmar, avatar, aviso, kpi } from './componentes.js';

const EMAIL_OK = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const TOKEN = {
  valido: { rotulo: 'Válido', classe: 'bom', icone: 'ok' },
  invalido: { rotulo: 'Inválido', classe: 'critico', icone: 'critico' },
  ausente: { rotulo: 'Sem token', classe: 'atencao', icone: 'alerta' },
};

const pilulaToken = (s) => { const t = TOKEN[s] || TOKEN.ausente; return html`<span class="pilula ${t.classe}">${icone(t.icone, 'p')} ${t.rotulo}</span>`; };

function formulario(u, eu) {
  const proprio = u.id === eu.id;
  return html`<form data-form="usuario" novalidate>
    <div class="linha-form">
      <label class="rotulo">Nome<input class="campo" name="nome" value="${u.nome}" maxlength="80" required autocomplete="off"></label>
      <label class="rotulo">E-mail (login)<input class="campo" name="email" type="email" value="${u.email}" maxlength="120" required autocomplete="off"></label>
    </div>
    <div class="linha-form">
      <label class="rotulo">Papel<select class="campo" name="papel" ${proprio ? 'disabled' : ''}>
        <option value="sdr" ${u.papel === 'sdr' ? 'selected' : ''}>SDR</option>
        <option value="admin" ${u.papel === 'admin' ? 'selected' : ''}>Administrador</option></select></label>
      <label class="rotulo">Acesso<select class="campo" name="status" ${proprio ? 'disabled' : ''}>
        <option value="ativo" ${u.status === 'ativo' ? 'selected' : ''}>Ativo</option>
        <option value="inativo" ${u.status === 'inativo' ? 'selected' : ''}>Inativo (bloqueado)</option></select></label>
      <label class="rotulo">Webphone<select class="campo" name="modo_webphone">
        <option value="embutido" ${u.modo_webphone !== 'extensao' ? 'selected' : ''}>Embutido na discadora</option>
        <option value="extensao" ${u.modo_webphone === 'extensao' ? 'selected' : ''}>Extensão da Api4Com (contingência)</option></select></label>
    </div>
    ${proprio ? html`<p class="fraco pequeno">Você não pode mudar o próprio papel nem se bloquear.</p>` : ''}
    <div class="linha-form">
      <label class="rotulo">Ramal Api4Com <span class="dica">vem do GET /integrations no Marco 3</span><input class="campo num" name="ramal" value="${u.ramal || ''}" inputmode="numeric" maxlength="6" autocomplete="off"></label>
      <label class="rotulo">BINA (número de saída)<input class="campo num" name="bina" value="${u.bina ? telefone(u.bina) : ''}" inputmode="tel" maxlength="20" autocomplete="off"></label>
    </div>
    <fieldset class="grupo"><legend>${icone('cadeado', 'p')} Token da Api4Com</legend>
      <div class="grupo-botoes">Status atual: ${pilulaToken(u.token_status)}</div>
      <label class="rotulo">Novo token <span class="dica">cole para validar; deixe vazio para manter</span>
        <input class="campo" name="token" type="password" autocomplete="new-password" spellcheck="false" maxlength="400" placeholder="••••••••••••"></label>
      ${u.token_status !== 'ausente' && u.id ? html`<label class="check"><input type="checkbox" name="remover_token"> Remover o token deste usuário</label>` : ''}
      <p class="fraco pequeno">No MVP o token <strong>não é guardado</strong>: o campo só simula a validação e marca o status. No Marco 3 ele vai direto para o backend (<code>PUT /api/usuarios/{id}/token</code>), é testado na Api4Com e gravado criptografado no servidor. Nunca volta para o navegador, para a URL nem para os logs.</p>
    </fieldset>
    <div data-erros></div>
  </form>`;
}

function ler(form, usuarios, u) {
  const fd = new FormData(form);
  const erros = [];
  const v = {
    nome: String(fd.get('nome') || '').trim(),
    email: normalizar(fd.get('email') || ''),
    modo_webphone: fd.get('modo_webphone') === 'extensao' ? 'extensao' : 'embutido',
    ramal: String(fd.get('ramal') || '').trim() || null,
  };
  if (fd.has('papel')) v.papel = fd.get('papel') === 'admin' ? 'admin' : 'sdr';
  if (fd.has('status')) v.status = fd.get('status') === 'inativo' ? 'inativo' : 'ativo';
  if (!v.nome) erros.push('Informe o nome.');
  if (!EMAIL_OK.test(v.email)) erros.push('E-mail inválido.');
  else if (usuarios.some((x) => x.id !== u.id && x.email === v.email)) erros.push('Esse e-mail já está na lista de acesso.');
  if (v.ramal && !/^\d{3,6}$/.test(v.ramal)) erros.push('O ramal tem de 3 a 6 dígitos.');
  else if (v.ramal && usuarios.some((x) => x.id !== u.id && x.ramal === v.ramal && x.status === 'ativo')) erros.push(`O ramal ${v.ramal} já é de outro usuário ativo.`);
  const binaBruta = String(fd.get('bina') || '').trim();
  if (binaBruta) {
    const n = normalizarTelefone(binaBruta);
    if (n.erro) erros.push(`BINA: ${n.erro}.`);
    else v.bina = n.e164;
  } else v.bina = null;
  if ((v.papel ?? u.papel) === 'sdr' && (v.status ?? u.status) === 'ativo' && !v.ramal) erros.push('SDR ativo precisa de ramal para discar.');
  const token = String(fd.get('token') || '');
  if (token) {
    // Simulação da validação (no Marco 3: GET /integrations com o token, no backend).
    if (token.trim().length < 20 || /\s/.test(token.trim())) v.token_status = 'invalido';
    else v.token_status = 'valido';
  } else if (fd.get('remover_token') === 'on') v.token_status = 'ausente';
  return { valores: v, erros };
}

function abrirEditor(ctx, u, usuarios, aoSalvar) {
  const novo = !u;
  const eu = ctx.usuario;
  const alvo = u || { id: null, nome: '', email: '', papel: 'sdr', status: 'ativo', ramal: '', bina: null, modo_webphone: 'embutido', token_status: 'ausente' };
  const modal = abrirModal({
    titulo: novo ? 'Adicionar à lista de acesso' : `Editar · ${alvo.nome}`,
    tamanho: 'medio',
    corpo: formulario(alvo, eu),
    rodape: html`<button type="button" class="btn" data-acao="fechar-modal">Cancelar</button>
      <button type="button" class="btn primario" data-acao="salvar">${icone('ok', 'p')} ${novo ? 'Adicionar' : 'Salvar'}</button>`,
  });
  const form = modal.el.querySelector('form');
  form.addEventListener('submit', (e) => e.preventDefault());
  modal.el.querySelector('[data-acao="salvar"]').addEventListener('click', async (e) => {
    const botao = e.currentTarget;
    const { valores, erros } = ler(form, usuarios, alvo);
    form.elements.token.value = ''; // o valor não fica em memória da tela
    const caixa = form.querySelector('[data-erros]');
    if (erros.length) {
      montar(caixa, html`<div class="aviso critico">${icone('critico')}<div><strong>Revise antes de salvar:</strong><ul class="lista-erros">${erros.map((x) => html`<li>${x}</li>`)}</ul></div></div>`);
      return;
    }
    botao.disabled = true;
    try {
      const salvo = await ctx.repo.usuarios.salvar(novo ? valores : { ...valores, id: alvo.id });
      if (alvo.status === 'ativo' && salvo.status === 'inativo') await derrubarSessao(ctx, salvo);
      if (valores.token_status === 'invalido') toast('Token recusado na validação simulada: o status ficou “Inválido”.', 'atencao', 6000);
      else toast(novo ? `${salvo.nome} entrou na lista de acesso.` : `${salvo.nome} atualizado.`, 'bom');
      modal.fechar();
      aoSalvar();
    } catch (erro) {
      botao.disabled = false;
      toast(erro.message, 'critico');
    }
  });
}

async function derrubarSessao(ctx, u) {
  const s = ctx.repo.sessoes.aberta(u.id);
  if (s) await ctx.repo.sessoes.encerrar(s.id, 'admin');
}

export default {
  async montar(raiz, ctx) {
    const { repo } = ctx;
    montar(raiz, html`<div class="grade" data-corpo></div>`);
    const corpo = raiz.querySelector('[data-corpo]');
    let usuarios = [];

    async function render() {
      usuarios = (await repo.usuarios.listar()).sort((a, b) => (a.status === b.status ? 0 : a.status === 'ativo' ? -1 : 1) || a.papel.localeCompare(b.papel) || a.nome.localeCompare(b.nome));
      const ativos = usuarios.filter((u) => u.status === 'ativo');
      const sdrsAtivos = ativos.filter((u) => u.papel === 'sdr');
      const semToken = sdrsAtivos.filter((u) => u.token_status !== 'valido');
      const online = ativos.filter((u) => repo.sessoes.aberta(u.id));
      const eu = ctx.usuario;
      montar(corpo, html`
        ${aviso(html`<strong>Uso estritamente interno.</strong> Só entra quem está nesta lista e ativo; não existe cadastro aberto. No Marco 2 a entrada é por convite do Supabase Auth e a RLS bloqueia qualquer dado para quem estiver fora da lista ou inativo.`, 'info')}
        <div class="kpis">
          ${kpi({ rotulo: 'Usuários ativos', valor: numero(ativos.length), comparacao: false, det: `${numero(usuarios.length - ativos.length)} inativo(s)` })}
          ${kpi({ rotulo: 'SDRs ativos', valor: numero(sdrsAtivos.length), comparacao: false })}
          ${kpi({ rotulo: 'Online agora', valor: numero(online.length), comparacao: false, det: 'sessão aberta' })}
          ${kpi({ rotulo: 'SDRs sem token válido', valor: numero(semToken.length), comparacao: false, det: semToken.length ? semToken.map((u) => u.nome).join(', ') : 'todos prontos para discar' })}
        </div>
        <section class="cartao"><div class="cab"><h3>Lista de acesso</h3><span class="sub">um token e um ramal Api4Com por pessoa</span>
          <div class="acoes"><button type="button" class="btn primario" data-acao="novo">${icone('mais', 'p')} Adicionar usuário</button></div></div>
          <div class="corpo"><div class="tabela-wrap"><table class="tabela">
            <thead><tr><th>Usuário</th><th>Papel</th><th>Acesso</th><th>Ramal</th><th>BINA</th><th>Webphone</th><th>Token Api4Com</th><th>Sessão</th><th></th></tr></thead>
            <tbody>${usuarios.map((u) => {
              const s = repo.sessoes.aberta(u.id);
              return html`<tr class="${u.status !== 'ativo' ? 'inativo' : ''}">
                <td><div class="celula-usuario">${avatar(u.nome)}<div><strong>${u.nome}</strong>${u.id === eu.id ? html` <span class="pilula info">você</span>` : ''}<br><small class="fraco">${u.email}</small></div></div></td>
                <td>${u.papel === 'admin' ? 'Administrador' : 'SDR'}</td>
                <td>${u.status === 'ativo' ? html`<span class="pilula bom">${icone('ok', 'p')} Ativo</span>` : html`<span class="pilula critico">${icone('cadeado', 'p')} Inativo</span>`}</td>
                <td class="num">${u.ramal || '—'}</td>
                <td class="num">${u.bina ? telefone(u.bina) : '—'}</td>
                <td>${u.modo_webphone === 'extensao' ? 'Extensão' : 'Embutido'}</td>
                <td>${pilulaToken(u.token_status)}</td>
                <td>${s ? html`<span class="pilula bom"><span class="ponto"></span>Online</span><br><small class="fraco">desde ${dataHora(s.iniciada_em)}</small>` : html`<span class="fraco">—</span>`}</td>
                <td><div class="grupo-botoes" style="flex-wrap:nowrap">
                  <button type="button" class="btn p" data-editar="${u.id}">${icone('ajustes', 'p')} Editar</button>
                  ${u.id !== eu.id ? html`<button type="button" class="btn p ${u.status === 'ativo' ? 'perigo-suave' : ''}" data-alternar="${u.id}">${u.status === 'ativo' ? 'Bloquear' : 'Reativar'}</button>` : ''}
                </div></td>
              </tr>`;
            })}</tbody></table></div></div></section>
        <section class="cartao"><div class="cab"><h3>Como o token é tratado</h3></div><div class="corpo texto-ajuda">
          <p>${icone('cadeado', 'p')} Cada SDR tem o próprio token e ramal da Api4Com. O token só existe no backend (rotas da Vercel), criptografado; o navegador recebe apenas o status (válido, inválido ou sem token).</p>
          <p>${icone('escudo', 'p')} As ligações, o desligamento e o webhook passam pelas rotas do servidor, que conferem a sessão do usuário antes de usar o token dele. O webhook da Api4Com é validado por um segredo próprio e responde 200 na hora.</p>
          <p>${icone('alerta', 'p')} Bloquear um usuário encerra a sessão aberta na hora (a aba dele mostra “sessão encerrada”) e impede um novo login.</p>
        </div></section>`);
    }

    raiz.addEventListener('click', async (e) => {
      const ed = e.target.closest('[data-editar]');
      if (ed) { abrirEditor(ctx, usuarios.find((u) => u.id === ed.dataset.editar), usuarios, render); return; }
      if (e.target.closest('[data-acao="novo"]')) { abrirEditor(ctx, null, usuarios, render); return; }
      const alt = e.target.closest('[data-alternar]');
      if (!alt) return;
      const u = usuarios.find((x) => x.id === alt.dataset.alternar);
      const bloquear = u.status === 'ativo';
      if (!bloquear && u.papel === 'sdr' && !u.ramal) { toast('Defina um ramal antes de reativar este SDR.', 'atencao'); abrirEditor(ctx, u, usuarios, render); return; }
      const ok = await confirmar({
        titulo: bloquear ? `Bloquear ${u.nome}?` : `Reativar ${u.nome}?`,
        texto: bloquear ? 'A pessoa perde o acesso agora: a sessão aberta é encerrada e um novo login é recusado.' : 'A pessoa volta a poder entrar com o e-mail da lista de acesso.',
        ok: bloquear ? 'Bloquear acesso' : 'Reativar',
        perigo: bloquear,
      });
      if (!ok) return;
      try {
        const salvo = await repo.usuarios.salvar({ id: u.id, status: bloquear ? 'inativo' : 'ativo' });
        if (bloquear) await derrubarSessao(ctx, salvo);
        toast(bloquear ? `${u.nome} bloqueado.` : `${u.nome} reativado.`, bloquear ? 'atencao' : 'bom');
        render();
      } catch (erro) { toast(erro.message, 'critico'); }
    });
    await render();
    return {
      aoMudarDados(tabelas) { if (tabelas.has('usuarios') || tabelas.has('sessoes')) render(); },
    };
  },
};
