// Tela de login. Só entra quem está na lista de acesso e com perfil ativo.
// Simulação: usuários de demonstração (senha "demo"). Produção: Supabase Auth
// (e-mail e senha criados pelo administrador; cadastro público desligado).

import { html, montar } from '../util.js';
import { SENHA_DEMO } from '../sessao/auth.js';
import { validarNovaSenha } from '../sessao/auth_remota.js';
import { icone, coracao } from './icones.js';
import { avatar } from './componentes.js';

function arteLogin() {
  return html`<section class="login-arte">
        <svg class="losangos" viewBox="0 0 200 200" aria-hidden="true"><g fill="#fff"><path d="M100 0l50 50-50 50-50-50z"/><path d="M150 50l50 50-50 50-50-50z"/><path d="M100 100l50 50-50 50-50-50z"/><path d="M50 50l50 50-50 50L0 100z"/></g></svg>
        <div class="marca" style="padding:0">${coracao('clipLogin')}<span class="pilula" style="background:rgba(255,255,255,.2);color:#fff">Uso interno · Grupo Life</span></div>
        <h1>Discadora <b>Life</b></h1>
        <p>Discagem preditiva e manual com Api4Com, pop-up do lead, tabulação, esteira e custo por número.</p>
        <ul>
          <li>${icone('ok', 'p')} Um token e um ramal Api4Com por colaborador, guardados só no servidor</li>
          <li>${icone('ok', 'p')} Sessão única, heartbeat e pausa automática</li>
          <li>${icone('ok', 'p')} Dashboard diário, semanal e mensal · preditiva × manual</li>
        </ul>
      </section>`;
}

export function telaLogin(raiz, { usuarios = [], entrar, abrirSimulacao, erroInicial = null, producao = false }) {
  const ordem = { admin: 0, sdr: 1 };
  const lista = producao ? [] : [...usuarios].sort((a, b) => ordem[a.papel] - ordem[b.papel] || a.nome.localeCompare(b.nome));
  montar(raiz, html`
    ${producao ? '' : html`<div class="faixa-sim" role="note">
      ${icone('laboratorio', 'p')}
      <span><strong>Simulação · Marco 1</strong> — dados de demonstração no seu navegador e Api4Com simulada: nenhuma ligação real, nenhum dado de cliente.</span>
      <button type="button" class="btn" data-acao="simulacao">${icone('ajustes', 'p')} Simulação</button>
    </div>`}
    <div class="tela-login">
      ${arteLogin()}
      <section class="login-form">
        <form novalidate>
          <div>
            <h2>Entrar</h2>
            <p class="mudo">Acesso restrito à lista de acesso da Discadora.</p>
          </div>
          <label class="rotulo">E-mail
            <input class="campo" type="email" name="email" autocomplete="username" required placeholder="nome@grupolife.com.br" autofocus>
          </label>
          <label class="rotulo">Senha
            <input class="campo" type="password" name="senha" autocomplete="current-password" required>
          </label>
          <div class="aviso critico" data-erro ${erroInicial ? '' : 'hidden'}>${icone('critico')}<div data-erro-texto>${erroInicial || ''}</div></div>
          <button type="submit" class="btn primario g">${icone('seta')} Entrar</button>
          ${producao ? html`<p class="fraco pequeno">Esqueceu a senha ou ainda não tem acesso? Fale com o administrador da Discadora.</p>` : ''}
          ${producao ? '' : html`<div class="atalhos-login">
            <span class="rotulo" style="margin-top:6px">Acesso rápido (só no MVP · senha “${SENHA_DEMO}”)</span>
            ${lista.map((u) => html`<button type="button" class="atalho-login" data-email="${u.email}">
              ${avatar(u.nome)}
              <span><strong>${u.nome}</strong><small>${u.email}${u.ramal ? ` · ramal ${u.ramal}` : ''}</small></span>
              ${u.status !== 'ativo'
                ? html`<span class="pilula critico">${icone('cadeado', 'p')} Inativo</span>`
                : html`<span class="pilula ${u.papel === 'admin' ? 'escura' : 'marca'}">${u.papel === 'admin' ? 'Admin' : 'SDR'}</span>`}
            </button>`)}
            <button type="button" class="atalho-login" data-email="visitante@example.com">
              <span class="avatar" aria-hidden="true" style="background:#8f8580">?</span>
              <span><strong>E-mail fora da lista</strong><small>visitante@example.com · testa o bloqueio de acesso externo</small></span>
            </button>
          </div>`}
        </form>
      </section>
    </div>`);

  const form = raiz.querySelector('form');
  const caixaErro = raiz.querySelector('[data-erro]');
  const textoErro = raiz.querySelector('[data-erro-texto]');
  const botao = form.querySelector('button[type="submit"]');

  async function enviar(email, senha) {
    caixaErro.hidden = true;
    botao.disabled = true;
    try {
      await entrar(email, senha);
    } catch (e) {
      textoErro.textContent = e.message;
      caixaErro.hidden = false;
      botao.disabled = false;
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    enviar(form.email.value, form.senha.value);
  });
  raiz.querySelectorAll('[data-email]').forEach((b) => b.addEventListener('click', () => {
    form.email.value = b.dataset.email;
    form.senha.value = SENHA_DEMO;
    enviar(b.dataset.email, SENHA_DEMO);
  }));
  raiz.querySelector('[data-acao="simulacao"]')?.addEventListener('click', abrirSimulacao);
}

// Primeiro acesso (senha provisória criada pelo administrador) ou senha redefinida.
export function telaTrocarSenha(raiz, { nome, trocar, sair }) {
  montar(raiz, html`
    <div class="tela-login">
      ${arteLogin()}
      <section class="login-form">
        <form novalidate>
          <div>
            <h2>Crie a sua senha</h2>
            <p class="mudo">Olá, ${nome}! Você entrou com uma senha provisória. Escolha uma senha só sua para continuar.</p>
          </div>
          <label class="rotulo">Nova senha
            <input class="campo" type="password" name="senha" autocomplete="new-password" required minlength="8" maxlength="72" autofocus>
          </label>
          <label class="rotulo">Repita a nova senha
            <input class="campo" type="password" name="confirmacao" autocomplete="new-password" required minlength="8" maxlength="72">
          </label>
          <p class="fraco pequeno">De 8 a 72 caracteres, com letras e números. Não use a mesma senha de outros sistemas.</p>
          <div class="aviso critico" data-erro hidden>${icone('critico')}<div data-erro-texto></div></div>
          <button type="submit" class="btn primario g">${icone('ok')} Salvar e continuar</button>
          <button type="button" class="btn" data-acao="sair">${icone('sair', 'p')} Sair</button>
        </form>
      </section>
    </div>`);
  const form = raiz.querySelector('form');
  const caixaErro = raiz.querySelector('[data-erro]');
  const botao = form.querySelector('button[type="submit"]');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    caixaErro.hidden = true;
    const problema = validarNovaSenha(form.senha.value, form.confirmacao.value);
    if (problema) {
      raiz.querySelector('[data-erro-texto]').textContent = problema;
      caixaErro.hidden = false;
      return;
    }
    botao.disabled = true;
    try {
      await trocar(form.senha.value);
    } catch (erro) {
      raiz.querySelector('[data-erro-texto]').textContent = erro.message;
      caixaErro.hidden = false;
      botao.disabled = false;
    }
  });
  raiz.querySelector('[data-acao="sair"]').addEventListener('click', sair);
}
