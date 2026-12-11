// Conexão de um usuário com a Api4Com (modo produção), em 3 passos: conta
// (e-mail e senha, que geram um token sem validade, ou o token colado), ramal e
// Webphone. O token vai direto para o backend (/api/usuarios), é testado na
// Api4Com (GET /users/me), gravado cifrado e nunca volta ao navegador. O backend
// também busca o ramal (o digitado vale se a busca não achar) e liga o webhook.
// Serve para o administrador e para o próprio usuário de ligação; no primeiro
// acesso abre sozinho (boasVindas).

import { html, primeiroNome } from '../util.js';
import { icone } from './icones.js';
import { abrirModal, toast, confirmar, aviso } from './componentes.js';

// Resolve com o perfil atualizado (ou null se fechou sem salvar).
export function abrirTokenApi4com(ctx, usuario, { boasVindas = false } = {}) {
  return new Promise((resolver) => {
    const proprio = usuario.id === ctx.usuario.id;
    let modo = 'senha';
    let ramalDigitado = usuario.ramal || '';
    let resultado = null;
    const m = abrirModal({
      titulo: proprio ? 'Conectar minha conta da Api4Com' : `Api4Com · ${usuario.nome}`,
      tamanho: 'medio',
      corpo: html``,
      rodape: html``,
      aoFechar: () => resolver(resultado),
    });

    function render(erro = null, avisos = []) {
      const temToken = usuario.token_status && usuario.token_status !== 'ausente';
      const passos = proprio
        ? [
          html`<strong>Sua conta da Api4Com.</strong> Entre com o e-mail e a senha que você usa na Api4Com: o servidor gera um token que não expira e o guarda cifrado. A senha não fica guardada. Se já tiver o token permanente, use “Já tenho o token”.`,
          html`<strong>Seu ramal.</strong> A Discadora busca o ramal na Api4Com sozinha. Se souber, digite abaixo (ex.: 1204): ele vale se a busca não achar.`,
          html`<strong>Webphone.</strong> No Chrome, abra a extensão Webphone Api4Com, entre com a mesma conta e deixe “Você está online”, em uma janela só. As ligações tocam nela.`,
        ]
        : [
          html`<strong>Conta da Api4Com da pessoa.</strong> E-mail e senha dela na Api4Com (geram um token que não expira, guardado cifrado; a senha não fica guardada) ou o token permanente dela.`,
          html`<strong>Ramal.</strong> Buscado na Api4Com; o digitado abaixo vale se a busca não achar.`,
          html`<strong>Webphone.</strong> A pessoa deixa a extensão Webphone Api4Com aberta no Chrome, mostrando “Você está online”.`,
        ];
      m.atualizarCorpo(html`
        ${boasVindas
          ? html`<p><strong>Boas-vindas, ${primeiroNome(usuario.nome)}!</strong> Antes da primeira ligação, conecte a sua conta da Api4Com. Leva 1 minuto e é feito uma vez só.</p>`
          : html`<p class="mudo">Cada pessoa liga pelo próprio usuário da Api4Com (com plano e ramal). O token fica guardado cifrado no servidor da Discadora e nunca aparece de novo, nem para o administrador.</p>`}
        <ol class="passos-conexao" style="margin:0 0 12px;padding-left:20px;display:grid;gap:6px">${passos.map((t) => html`<li>${t}</li>`)}</ol>
        ${temToken ? aviso(html`Status atual: <strong>${usuario.token_status === 'valido' ? 'válido' : 'inválido'}</strong>${usuario.api4com_nome ? ` · usuário Api4Com “${usuario.api4com_nome}”` : ''}${usuario.ramal ? ` · ramal ${usuario.ramal}` : ''}. Para trocar, cadastre um novo abaixo.`, usuario.token_status === 'valido' ? 'bom' : 'atencao') : ''}
        <div class="segmentado" role="tablist" aria-label="Como conectar">
          <button type="button" class="${modo === 'senha' ? 'ativo' : ''}" data-modo="senha" aria-pressed="${modo === 'senha'}">E-mail e senha da Api4Com</button>
          <button type="button" class="${modo === 'token' ? 'ativo' : ''}" data-modo="token" aria-pressed="${modo === 'token'}">Já tenho o token</button>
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
          <label class="rotulo"><span>Ramal <span class="dica">(opcional)</span></span>
            <input class="campo" name="ramal" inputmode="numeric" maxlength="32" autocomplete="off" placeholder="ex.: 1204" value="${ramalDigitado}">
          </label>
        </form>
        ${erro ? aviso(erro, 'critico') : ''}
        ${avisos.length ? html`<div class="aviso atencao">${icone('alerta')}<div><strong>Token salvo, com observações:</strong><ul class="lista-erros">${avisos.map((a) => html`<li>${a}</li>`)}</ul></div></div>` : ''}`);
      m.atualizarRodape(html`
        ${temToken ? html`<button type="button" class="btn perigo-suave" data-acao="remover">${icone('x', 'p')} Remover token</button>` : ''}
        ${temToken ? html`<button type="button" class="btn" data-acao="reconfigurar">${icone('atualizar', 'p')} Buscar ramal e refazer webhook</button>` : ''}
        <button type="button" class="btn" data-acao="fechar-modal">${boasVindas ? 'Agora não' : 'Fechar'}</button>
        <button type="button" class="btn primario" data-acao="salvar">${icone('cadeado', 'p')} ${proprio ? 'Conectar' : 'Validar e salvar'}</button>`);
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
      if (b.dataset.modo) {
        ramalDigitado = m.el.querySelector('form [name="ramal"]')?.value.trim() ?? ramalDigitado;
        modo = b.dataset.modo;
        render();
        return;
      }
      const alvo = proprio ? {} : { usuarioId: usuario.id };
      if (b.dataset.acao === 'salvar') {
        const f = m.el.querySelector('form');
        ramalDigitado = f.ramal.value.trim();
        const ramal = ramalDigitado ? { ramal: ramalDigitado } : {};
        const corpo = modo === 'token'
          ? { acao: 'token', ...alvo, token: f.token.value.trim(), ...ramal }
          : { acao: 'token', ...alvo, email: f.email.value.trim(), senha: f.senha.value, ...ramal };
        if (modo === 'token' && !corpo.token) { render('Cole o token antes de salvar.'); return; }
        if (modo === 'senha' && (!corpo.email || !corpo.senha)) { render('Informe o e-mail e a senha da Api4Com.'); return; }
        if (ramalDigitado && !/^[0-9A-Za-z_.-]{1,32}$/.test(ramalDigitado)) {
          const erro = m.el.querySelector('.aviso.critico');
          if (erro) erro.remove();
          f.ramal.focus();
          toast('Ramal inválido. Use só o número do ramal, ex.: 1204.', 'critico', 5000);
          return;
        }
        f.reset(); // o segredo não fica na tela
        await executar(b, corpo, (r) => `Api4Com conectada${r.api4com?.nome ? ` (usuário “${r.api4com.nome}”)` : ''}${usuario.ramal ? ` · ramal ${usuario.ramal}` : ''}.`);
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
