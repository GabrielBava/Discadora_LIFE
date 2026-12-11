// Cadastro do token Api4Com de um usuário (modo produção). O token vai direto
// para o backend (/api/usuarios), é testado na Api4Com (GET /users/me), gravado
// cifrado e nunca volta ao navegador. O backend também busca o ramal e liga o
// webhook do usuário. Serve para o administrador e para o próprio SDR.

import { html } from '../util.js';
import { icone } from './icones.js';
import { abrirModal, toast, confirmar, aviso } from './componentes.js';

// Resolve com o perfil atualizado (ou null se fechou sem salvar).
export function abrirTokenApi4com(ctx, usuario) {
  return new Promise((resolver) => {
    const proprio = usuario.id === ctx.usuario.id;
    let modo = 'token';
    let resultado = null;
    const m = abrirModal({
      titulo: proprio ? 'Meu token da Api4Com' : `Token da Api4Com · ${usuario.nome}`,
      tamanho: 'medio',
      corpo: html``,
      rodape: html``,
      aoFechar: () => resolver(resultado),
    });

    function render(erro = null, avisos = []) {
      const temToken = usuario.token_status && usuario.token_status !== 'ausente';
      m.atualizarCorpo(html`
        <p class="mudo">Cada colaborador usa o próprio usuário da Api4Com (com plano e ramal). O token fica guardado cifrado no servidor da Discadora e nunca aparece de novo, nem para o administrador.</p>
        ${temToken ? aviso(html`Status atual: <strong>${usuario.token_status === 'valido' ? 'válido' : 'inválido'}</strong>${usuario.api4com_nome ? ` · usuário Api4Com “${usuario.api4com_nome}”` : ''}${usuario.ramal ? ` · ramal ${usuario.ramal}` : ''}. Para trocar, cadastre um novo abaixo.`, usuario.token_status === 'valido' ? 'bom' : 'atencao') : ''}
        <div class="segmentado" role="tablist" aria-label="Como cadastrar">
          <button type="button" class="${modo === 'token' ? 'ativo' : ''}" data-modo="token" aria-pressed="${modo === 'token'}">Colar o token</button>
          <button type="button" class="${modo === 'senha' ? 'ativo' : ''}" data-modo="senha" aria-pressed="${modo === 'senha'}">Gerar com e-mail e senha</button>
        </div>
        <form novalidate autocomplete="off" style="display:grid;gap:12px;margin-top:12px">
          ${modo === 'token'
            ? html`<label class="rotulo">Token de acesso da Api4Com
                <input class="campo" name="token" type="password" spellcheck="false" maxlength="512" autocomplete="off" placeholder="cole aqui o token permanente">
              </label>
              <p class="fraco pequeno">No portal da Api4Com: menu Tokens de acesso (ou peça ao administrador da conta). Use um token sem validade (permanente).</p>`
            : html`<label class="rotulo">E-mail do usuário na Api4Com
                <input class="campo" name="email" type="email" maxlength="200" autocomplete="off">
              </label>
              <label class="rotulo">Senha da Api4Com
                <input class="campo" name="senha" type="password" maxlength="200" autocomplete="off">
              </label>
              <p class="fraco pequeno">A senha é usada uma única vez, no servidor, para gerar um token permanente (POST /users/login e /users/accessTokens). Ela não é guardada.</p>`}
        </form>
        ${erro ? aviso(erro, 'critico') : ''}
        ${avisos.length ? html`<div class="aviso atencao">${icone('alerta')}<div><strong>Token salvo, com observações:</strong><ul class="lista-erros">${avisos.map((a) => html`<li>${a}</li>`)}</ul></div></div>` : ''}`);
      m.atualizarRodape(html`
        ${temToken ? html`<button type="button" class="btn perigo-suave" data-acao="remover">${icone('x', 'p')} Remover token</button>` : ''}
        ${temToken ? html`<button type="button" class="btn" data-acao="reconfigurar">${icone('atualizar', 'p')} Buscar ramal e refazer webhook</button>` : ''}
        <button type="button" class="btn" data-acao="fechar-modal">Fechar</button>
        <button type="button" class="btn primario" data-acao="salvar">${icone('cadeado', 'p')} Validar e salvar</button>`);
    }

    async function executar(botao, corpo, sucesso) {
      botao.disabled = true;
      try {
        const r = await ctx.api.usuarios(corpo);
        if (r.perfil) {
          usuario = ctx.banco.aplicar('usuarios', [r.perfil])[0] || usuario;
          resultado = usuario;
        }
        ctx.telefonia?.invalidarToken?.();
        const avisos = r.avisos || [];
        render(null, avisos);
        toast(sucesso(r), avisos.length ? 'atencao' : 'bom', 6000);
        if (!avisos.length && corpo.acao !== 'reconfigurar') m.fechar();
      } catch (e) {
        render(e.message);
      } finally {
        botao.disabled = false;
      }
    }

    m.el.addEventListener('click', async (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.modo) { modo = b.dataset.modo; render(); return; }
      const alvo = proprio ? {} : { usuarioId: usuario.id };
      if (b.dataset.acao === 'salvar') {
        const f = m.el.querySelector('form');
        const corpo = modo === 'token'
          ? { acao: 'token', ...alvo, token: f.token.value.trim() }
          : { acao: 'token', ...alvo, email: f.email.value.trim(), senha: f.senha.value };
        if (modo === 'token' && !corpo.token) { render('Cole o token antes de salvar.'); return; }
        if (modo === 'senha' && (!corpo.email || !corpo.senha)) { render('Informe o e-mail e a senha da Api4Com.'); return; }
        f.reset(); // o segredo não fica na tela
        await executar(b, corpo, (r) => `Token válido${r.api4com?.nome ? ` (usuário Api4Com “${r.api4com.nome}”)` : ''}${usuario.ramal ? ` · ramal ${usuario.ramal}` : ''}.`);
      }
      if (b.dataset.acao === 'reconfigurar') {
        await executar(b, { acao: 'reconfigurar', ...alvo }, () => `Pronto${usuario.ramal ? `: ramal ${usuario.ramal}` : ''}.`);
      }
      if (b.dataset.acao === 'remover') {
        const ok = await confirmar({ titulo: 'Remover o token?', texto: 'Sem token a pessoa não consegue discar. O webhook dela na Api4Com também é removido.', ok: 'Remover', perigo: true });
        if (ok) await executar(b, { acao: 'remover_token', ...alvo }, () => 'Token removido.');
      }
    });

    m.el.addEventListener('submit', (e) => e.preventDefault());
    render();
  });
}
