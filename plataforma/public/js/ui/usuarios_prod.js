// Usuários & acesso no modo produção. O administrador cadastra cada pessoa com
// uma senha provisória (Supabase Auth, pela rota /api/usuarios), bloqueia,
// reativa, redefine a senha e cadastra o token Api4Com de cada um. Não existe
// cadastro aberto: só entra quem foi cadastrado aqui e está ativo.

import { html, montar, telefone, normalizar, dataHora, numero } from '../util.js';
import { normalizarTelefone } from '../dominio/importacao.js';
import { icone } from './icones.js';
import { abrirModal, toast, confirmar, avatar, aviso, kpi } from './componentes.js';
import { abrirTokenApi4com } from './token_api4com.js';

const EMAIL_OK = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const TOKEN = {
  valido: { rotulo: 'Válido', classe: 'bom', icone: 'ok' },
  invalido: { rotulo: 'Inválido', classe: 'critico', icone: 'critico' },
  ausente: { rotulo: 'Sem token', classe: 'atencao', icone: 'alerta' },
};
const pilulaToken = (s) => { const t = TOKEN[s] || TOKEN.ausente; return html`<span class="pilula ${t.classe}">${icone(t.icone, 'p')} ${t.rotulo}</span>`; };

// Senha provisória legível (sem 0/O, 1/l/I), sempre com letras e números.
export function gerarSenhaProvisoria() {
  const letras = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
  const digitos = '23456789';
  const todos = letras + digitos;
  const n = new Uint32Array(12);
  crypto.getRandomValues(n);
  const s = [...n].map((x, i) => (i === 3 ? digitos : i === 7 ? letras : todos)[x % (i === 3 ? digitos.length : i === 7 ? letras.length : todos.length)]);
  return `${s.slice(0, 4).join('')}-${s.slice(4, 8).join('')}-${s.slice(8).join('')}`;
}

function lerBina(valor, erros) {
  const bruta = String(valor || '').trim();
  if (!bruta) return null;
  const n = normalizarTelefone(bruta);
  if (n.erro) { erros.push(`BINA: ${n.erro}.`); return null; }
  return n.e164;
}

function mostrarSenha(titulo, email, senha, texto) {
  const m = abrirModal({
    titulo,
    corpo: html`<p class="mudo">${texto}</p>
      <div class="cartao" style="padding:14px;display:grid;gap:6px">
        <div><span class="fraco pequeno">E-mail de acesso</span><br><strong>${email}</strong></div>
        <div><span class="fraco pequeno">Senha provisória</span><br><strong class="num" style="font-size:20px;letter-spacing:1px" data-senha>${senha}</strong></div>
      </div>
      <p class="fraco pequeno">${icone('cadeado', 'p')} No primeiro acesso a pessoa cria a própria senha. Entregue a provisória por um canal seguro (pessoalmente ou mensagem direta), nunca em grupo.</p>`,
    rodape: html`<button type="button" class="btn" data-acao="copiar">${icone('copiar', 'p')} Copiar</button><button type="button" class="btn primario" data-acao="fechar-modal">Pronto</button>`,
  });
  m.el.querySelector('[data-acao="copiar"]').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(`Discadora Life\nE-mail: ${email}\nSenha provisória: ${senha}\nEndereço: ${location.origin}`);
      toast('Copiado.', 'bom');
    } catch {
      toast('Não foi possível copiar: selecione e copie a senha.', 'atencao');
    }
  });
}

function abrirNovo(ctx, usuarios, aoSalvar) {
  let senha = gerarSenhaProvisoria();
  const m = abrirModal({
    titulo: 'Novo usuário',
    tamanho: 'medio',
    corpo: html`<form novalidate autocomplete="off" style="display:grid;gap:12px">
      <div class="linha-form">
        <label class="rotulo">Nome<input class="campo" name="nome" maxlength="120" required autofocus></label>
        <label class="rotulo">E-mail (login)<input class="campo" name="email" type="email" maxlength="200" required placeholder="nome@grupolife.com.br"></label>
      </div>
      <div class="linha-form">
        <label class="rotulo">Papel<select class="campo" name="papel"><option value="sdr">SDR</option><option value="admin">Administrador</option></select></label>
        <label class="rotulo">BINA (número de saída) <span class="dica">opcional</span><input class="campo num" name="bina" inputmode="tel" maxlength="20"></label>
      </div>
      <label class="rotulo">Senha provisória
        <div class="grupo-botoes" style="flex-wrap:nowrap"><input class="campo num" name="senha" value="${senha}" maxlength="72" spellcheck="false"><button type="button" class="btn" data-acao="gerar">${icone('atualizar', 'p')} Gerar outra</button></div>
      </label>
      <p class="fraco pequeno">O ramal e o token da Api4Com vêm depois: cadastre o token desta pessoa (ou ela mesma cadastra em “Verificar posto”) e o ramal é buscado sozinho na Api4Com.</p>
      <div data-erros></div>
    </form>`,
    rodape: html`<button type="button" class="btn" data-acao="fechar-modal">Cancelar</button>
      <button type="button" class="btn primario" data-acao="criar">${icone('mais', 'p')} Cadastrar</button>`,
  });
  const form = m.el.querySelector('form');
  form.addEventListener('submit', (e) => e.preventDefault());
  m.el.querySelector('[data-acao="gerar"]').addEventListener('click', () => { senha = gerarSenhaProvisoria(); form.senha.value = senha; });
  m.el.querySelector('[data-acao="criar"]').addEventListener('click', async (e) => {
    const botao = e.currentTarget;
    const erros = [];
    const dados = {
      acao: 'criar',
      nome: form.nome.value.trim(),
      email: normalizar(form.email.value),
      papel: form.papel.value === 'admin' ? 'admin' : 'sdr',
      senha: form.senha.value.trim(),
    };
    dados.bina = lerBina(form.bina.value, erros);
    if (dados.nome.length < 2) erros.push('Informe o nome.');
    if (!EMAIL_OK.test(dados.email)) erros.push('E-mail inválido.');
    else if (usuarios.some((u) => u.email === dados.email)) erros.push('Este e-mail já tem cadastro. Use “Editar” ou “Reativar”.');
    if (!/^(?=.*[A-Za-z])(?=.*\d).{8,72}$/.test(dados.senha)) erros.push('A senha provisória precisa ter de 8 a 72 caracteres, com letras e números.');
    const caixa = form.querySelector('[data-erros]');
    if (erros.length) {
      montar(caixa, html`<div class="aviso critico">${icone('critico')}<div><ul class="lista-erros">${erros.map((x) => html`<li>${x}</li>`)}</ul></div></div>`);
      return;
    }
    botao.disabled = true;
    try {
      const r = await ctx.api.usuarios(dados);
      ctx.banco.aplicar('usuarios', [r.perfil]);
      m.fechar();
      aoSalvar();
      mostrarSenha('Usuário cadastrado', dados.email, dados.senha, `${dados.nome} já pode entrar na Discadora com o e-mail e a senha provisória abaixo.`);
    } catch (erro) {
      botao.disabled = false;
      montar(caixa, aviso(erro.message, 'critico'));
    }
  });
}

function abrirEditor(ctx, u, aoSalvar) {
  const proprio = u.id === ctx.usuario.id;
  const m = abrirModal({
    titulo: `Editar · ${u.nome}`,
    tamanho: 'medio',
    corpo: html`<form novalidate autocomplete="off" style="display:grid;gap:12px">
      <div class="linha-form">
        <label class="rotulo">Nome<input class="campo" name="nome" value="${u.nome}" maxlength="120" required></label>
        <label class="rotulo">E-mail (login)<input class="campo" value="${u.email}" disabled></label>
      </div>
      <div class="linha-form">
        <label class="rotulo">Papel<select class="campo" name="papel" ${proprio ? 'disabled' : ''}>
          <option value="sdr" ${u.papel === 'sdr' ? 'selected' : ''}>SDR</option>
          <option value="admin" ${u.papel === 'admin' ? 'selected' : ''}>Administrador</option></select></label>
        <label class="rotulo">BINA (número de saída)<input class="campo num" name="bina" value="${u.bina ? telefone(u.bina) : ''}" inputmode="tel" maxlength="20"></label>
      </div>
      <label class="rotulo">Ramal Api4Com <span class="dica">vem da Api4Com junto com o token</span><input class="campo num" value="${u.ramal || '—'}" disabled></label>
      ${proprio ? html`<p class="fraco pequeno">Você não pode mudar o próprio papel nem se bloquear.</p>` : ''}
      <p class="fraco pequeno">O e-mail de login não muda por aqui. Para trocar, bloqueie este acesso e cadastre o e-mail novo.</p>
      <div data-erros></div>
    </form>`,
    rodape: html`<button type="button" class="btn" data-acao="fechar-modal">Cancelar</button>
      <button type="button" class="btn primario" data-acao="salvar">${icone('ok', 'p')} Salvar</button>`,
  });
  const form = m.el.querySelector('form');
  form.addEventListener('submit', (e) => e.preventDefault());
  m.el.querySelector('[data-acao="salvar"]').addEventListener('click', async (e) => {
    const botao = e.currentTarget;
    const erros = [];
    const dados = { acao: 'atualizar', id: u.id, nome: form.nome.value.trim(), bina: lerBina(form.bina.value, erros) };
    if (!proprio) dados.papel = form.papel.value === 'admin' ? 'admin' : 'sdr';
    if (dados.nome.length < 2) erros.push('Informe o nome.');
    const caixa = form.querySelector('[data-erros]');
    if (erros.length) { montar(caixa, aviso(erros.join(' '), 'critico')); return; }
    botao.disabled = true;
    try {
      const r = await ctx.api.usuarios(dados);
      ctx.banco.aplicar('usuarios', [r.perfil]);
      toast(`${r.perfil.nome} atualizado.`, 'bom');
      m.fechar();
      aoSalvar();
    } catch (erro) {
      botao.disabled = false;
      montar(caixa, aviso(erro.message, 'critico'));
    }
  });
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
        ${aviso(html`<strong>Uso estritamente interno.</strong> Só entra quem foi cadastrado aqui e está ativo: não existe cadastro aberto. Bloquear encerra a sessão da pessoa na hora e impede um novo login.`, 'info')}
        <div class="kpis">
          ${kpi({ rotulo: 'Usuários ativos', valor: numero(ativos.length), comparacao: false, det: `${numero(usuarios.length - ativos.length)} inativo(s)` })}
          ${kpi({ rotulo: 'SDRs ativos', valor: numero(sdrsAtivos.length), comparacao: false })}
          ${kpi({ rotulo: 'Online agora', valor: numero(online.length), comparacao: false, det: 'sessão aberta' })}
          ${kpi({ rotulo: 'SDRs sem token válido', valor: numero(semToken.length), comparacao: false, det: semToken.length ? semToken.map((u) => u.nome).join(', ') : 'todos prontos para discar' })}
        </div>
        <section class="cartao"><div class="cab"><h3>Usuários</h3><span class="sub">um usuário, um token e um ramal Api4Com por pessoa</span>
          <div class="acoes"><button type="button" class="btn primario" data-acao="novo">${icone('mais', 'p')} Novo usuário</button></div></div>
          <div class="corpo"><div class="tabela-wrap"><table class="tabela">
            <thead><tr><th>Usuário</th><th>Papel</th><th>Acesso</th><th>Ramal</th><th>BINA</th><th>Token Api4Com</th><th>Sessão</th><th></th></tr></thead>
            <tbody>${usuarios.map((u) => {
              const s = repo.sessoes.aberta(u.id);
              return html`<tr class="${u.status !== 'ativo' ? 'inativo' : ''}">
                <td><div class="celula-usuario">${avatar(u.nome)}<div><strong>${u.nome}</strong>${u.id === eu.id ? html` <span class="pilula info">você</span>` : ''}${u.deve_trocar_senha ? html` <span class="pilula atencao" title="Ainda não trocou a senha provisória">senha provisória</span>` : ''}<br><small class="fraco">${u.email}</small></div></div></td>
                <td>${u.papel === 'admin' ? 'Administrador' : 'SDR'}</td>
                <td>${u.status === 'ativo' ? html`<span class="pilula bom">${icone('ok', 'p')} Ativo</span>` : html`<span class="pilula critico">${icone('cadeado', 'p')} Inativo</span>`}</td>
                <td class="num">${u.ramal || '—'}</td>
                <td class="num">${u.bina ? telefone(u.bina) : '—'}</td>
                <td>${pilulaToken(u.token_status)}${u.api4com_nome ? html`<br><small class="fraco">${u.api4com_nome}</small>` : ''}</td>
                <td>${s ? html`<span class="pilula bom"><span class="ponto"></span>Online</span><br><small class="fraco">desde ${dataHora(s.iniciada_em)}</small>` : html`<span class="fraco">—</span>`}</td>
                <td style="min-width:200px"><div class="grupo-botoes">
                  <button type="button" class="btn p" data-editar="${u.id}">${icone('ajustes', 'p')} Editar</button>
                  <button type="button" class="btn p" data-token="${u.id}">${icone('cadeado', 'p')} Token</button>
                  <button type="button" class="btn p" data-senha="${u.id}" title="Gera uma senha provisória nova">${icone('atualizar', 'p')} Senha</button>
                  ${s && u.id !== eu.id ? html`<button type="button" class="btn p" data-derrubar="${u.id}" title="Encerra a sessão aberta (a pessoa pode entrar de novo)">${icone('sair', 'p')} Sessão</button>` : ''}
                  ${u.id !== eu.id ? html`<button type="button" class="btn p ${u.status === 'ativo' ? 'perigo-suave' : ''}" data-alternar="${u.id}">${u.status === 'ativo' ? 'Bloquear' : 'Reativar'}</button>` : ''}
                </div></td>
              </tr>`;
            })}</tbody></table></div></div></section>
        <section class="cartao"><div class="cab"><h3>Como funciona</h3></div><div class="corpo texto-ajuda">
          <p>${icone('usuario', 'p')} <strong>Cadastro:</strong> “Novo usuário” cria o acesso com uma senha provisória. No primeiro login a pessoa cria a própria senha. Esqueceu? Use “Senha” para gerar outra provisória.</p>
          <p>${icone('cadeado', 'p')} <strong>Token Api4Com:</strong> cada pessoa tem o próprio usuário na Api4Com (com plano e ramal). O token é testado na Api4Com, guardado cifrado no servidor e nunca volta para o navegador. Ao salvar, o ramal é buscado e o webhook da pessoa é configurado sozinho.</p>
          <p>${icone('headset', 'p')} <strong>Webphone:</strong> as ligações tocam na extensão Webphone da Api4Com, aberta no Chrome da pessoa (uma janela só, mostrando “Você está online”).</p>
        </div></section>`);
    }

    raiz.addEventListener('click', async (e) => {
      const alvo = (attr) => { const b = e.target.closest(`[data-${attr}]`); return b ? usuarios.find((u) => u.id === b.dataset[attr]) : null; };
      if (e.target.closest('[data-acao="novo"]')) { abrirNovo(ctx, usuarios, render); return; }
      const ed = alvo('editar');
      if (ed) { abrirEditor(ctx, ed, render); return; }
      const tk = alvo('token');
      if (tk) { await abrirTokenApi4com(ctx, tk); render(); return; }
      const se = alvo('senha');
      if (se) {
        const ok = await confirmar({ titulo: `Nova senha provisória para ${se.nome}?`, texto: 'A senha atual deixa de valer. No próximo login a pessoa cria uma senha nova.', ok: 'Gerar senha' });
        if (!ok) return;
        const senha = gerarSenhaProvisoria();
        try {
          const r = await ctx.api.usuarios({ acao: 'redefinir_senha', id: se.id, senha });
          ctx.banco.aplicar('usuarios', [r.perfil]);
          mostrarSenha('Senha redefinida', se.email, senha, `Entregue a nova senha provisória a ${se.nome}.`);
          render();
        } catch (erro) { toast(erro.message, 'critico'); }
        return;
      }
      const de = alvo('derrubar');
      if (de) {
        const s = repo.sessoes.aberta(de.id);
        if (!s) return;
        const ok = await confirmar({ titulo: `Encerrar a sessão de ${de.nome}?`, texto: 'A aba da pessoa mostra “sessão encerrada”. Ela pode entrar de novo (volta em pausa).', ok: 'Encerrar sessão', perigo: true });
        if (!ok) return;
        try {
          await repo.sessoes.encerrar(s.id, 'admin');
          toast('Sessão encerrada.', 'info');
          render();
        } catch (erro) { toast(erro.message, 'critico'); }
        return;
      }
      const alt = alvo('alternar');
      if (!alt) return;
      const bloquear = alt.status === 'ativo';
      const ok = await confirmar({
        titulo: bloquear ? `Bloquear ${alt.nome}?` : `Reativar ${alt.nome}?`,
        texto: bloquear ? 'A pessoa perde o acesso agora: a sessão aberta é encerrada e um novo login é recusado.' : 'A pessoa volta a poder entrar com o e-mail e a senha dela.',
        ok: bloquear ? 'Bloquear acesso' : 'Reativar',
        perigo: bloquear,
      });
      if (!ok) return;
      try {
        const r = await ctx.api.usuarios({ acao: 'atualizar', id: alt.id, status: bloquear ? 'inativo' : 'ativo' });
        ctx.banco.aplicar('usuarios', [r.perfil]);
        toast(bloquear ? `${alt.nome} bloqueado.` : `${alt.nome} reativado.`, bloquear ? 'atencao' : 'bom');
        render();
      } catch (erro) { toast(erro.message, 'critico'); }
    });
    await render();
    return {
      aoMudarDados(tabelas) { if (tabelas.has('usuarios') || tabelas.has('sessoes')) render(); },
    };
  },
};
