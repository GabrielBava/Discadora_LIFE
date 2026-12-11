// Verificação do posto (health check): no login ("Ficar online") e a cada Play.
// No login o botão "Ficar online" é o gesto do usuário que o navegador exige
// para liberar o microfone (e, no Marco 3, o áudio do webphone).

import { html, montar } from '../util.js';
import { ITENS_SAUDE, verificarPosto } from '../sessao/saude.js';
import { icone } from './icones.js';
import { abrirModal, toast } from './componentes.js';
import { configSim, salvarConfigSim } from './simulacao.js';
import { abrirTokenApi4com } from './token_api4com.js';

// Produção: telefonia do servidor; simulação: o simulador do navegador.
const telefoniaDe = (ctx) => ctx.telefonia || ctx.simulador;

function itemHtml(def, r) {
  const estado = r?.estado || 'pendente';
  const ico = { ok: 'ok', falha: 'x', verificando: 'atualizar', pendente: { token: 'cadeado', webphone: 'headset', audio: 'microfone' }[def.codigo] }[estado];
  return html`<div class="item-check ${estado}" data-item="${def.codigo}">
    <span class="icone-estado">${icone(ico)}</span>
    <span><strong>${def.rotulo}</strong><small>${r?.detalhe || 'Aguardando'}</small></span>
    <span class="pilula ${estado === 'ok' ? 'bom' : estado === 'falha' ? 'critico' : ''}">${{ ok: 'OK', falha: 'Falhou', verificando: 'Verificando', pendente: '—' }[estado]}</span>
  </div>`;
}

// Roda a verificação sem modal (Play). Guarda o resultado em ctx.posto.
export async function verificarSilencioso(ctx) {
  const r = await verificarPosto({ usuario: ctx.usuario, telefonia: telefoniaDe(ctx), modoAudio: configSim().audio });
  ctx.posto = { verificado: true, ok: r.ok, itens: r.itens, em: Date.now() };
  document.dispatchEvent(new CustomEvent('dpl:posto'));
  return r;
}

// motivo: 'login' | 'play' | 'manual'. Resolve true se o posto ficou OK.
export function abrirSaude(ctx, { motivo = 'login', resultado = null } = {}) {
  return new Promise((resolver) => {
    let itens = resultado?.itens || {};
    let rodando = false;
    let ok = Boolean(resultado?.ok);
    let concluido = Boolean(resultado);

    const intro = {
      login: ctx.producao
        ? `Antes de ficar online, conferimos no servidor o seu token da Api4Com, o ramal e o webhook. ${ctx.usuario.modo_webphone === 'extensao' ? 'As ligações tocam na extensão Webphone da Api4Com.' : 'Depois, o ramal fica online aqui no webphone da Discadora.'}`
        : 'Antes de ficar online, conferimos o seu token da Api4Com (no servidor), o ramal no webphone e o seu áudio.',
      play: 'O posto precisa estar OK para discar. Veja o que falhou:',
      manual: ctx.producao ? 'Conferindo token, ramal, webhook, webphone e áudio.' : 'Conferindo token, webphone e áudio.',
    }[motivo];

    const m = abrirModal({
      titulo: 'Verificação do posto',
      tamanho: 'medio',
      fechavel: true,
      corpo: html``,
      rodape: html``,
      aoFechar: () => resolver(ok),
    });

    function render() {
      const falhaWebphone = itens.webphone?.estado === 'falha' && itens.webphone.podeUsarExtensao;
      const falhaAudio = itens.audio?.estado === 'falha' && !ctx.producao;
      const falhaToken = itens.token?.estado === 'falha' && ctx.producao;
      m.atualizarCorpo(html`
        <p class="mudo">${intro}</p>
        <div class="checklist">${ITENS_SAUDE.map((d) => itemHtml(d, itens[d.codigo]))}</div>
        ${concluido && ok ? html`<div class="aviso bom">${icone('ok')}<div><strong>Posto pronto.</strong> ${motivo === 'login' ? 'Você entra em pausa (“Aguardando Play”). Dê Play na tela de Operação para começar.' : 'Tudo certo.'}</div></div>` : ''}
        ${concluido && !ok ? html`<div class="aviso critico">${icone('critico')}<div><strong>O posto não está pronto para discar.</strong> Corrija o item que falhou e tente de novo.${falhaWebphone ? ' Se o webphone da Discadora não conectar (rede da empresa bloqueando a porta 6443, por exemplo), use a extensão Webphone Api4Com.' : ''}</div></div>` : ''}
        ${ctx.producao ? (ctx.usuario.modo_webphone === 'extensao'
          ? html`<p class="fraco pequeno">${icone('headset', 'p')} Deixe a extensão <strong>Webphone Api4Com</strong> aberta em uma única janela do Chrome, mostrando “Você está online”. Com ela fechada, a Api4Com recusa a ligação (erro 424).</p>`
          : html`<p class="fraco pequeno">${icone('headset', 'p')} O ramal fica online aqui mesmo, no <strong>webphone da Discadora</strong> (use fone com microfone). Não abra a extensão da Api4Com ao mesmo tempo: o ramal tocaria nos dois.</p>`) : ''}
        <p class="fraco pequeno">${icone('escudo', 'p')} O token da Api4Com nunca chega ao navegador: ${ctx.producao ? 'ele fica guardado cifrado no servidor, que faz a conferência.' : 'no sistema real a conferência é feita no servidor.'}</p>`);
      m.atualizarRodape(html`
        ${concluido && !ok && falhaAudio ? html`<button type="button" class="btn" data-acao="simular-audio">${icone('laboratorio', 'p')} Simular áudio OK</button>` : ''}
        ${concluido && !ok && falhaToken ? html`<button type="button" class="btn" data-acao="cadastrar-token">${icone('cadeado', 'p')} ${ctx.usuario.token_status === 'ausente' ? 'Cadastrar meu token' : 'Trocar meu token'}</button>` : ''}
        ${concluido && !ok && falhaWebphone ? html`<button type="button" class="btn" data-acao="usar-extensao">${icone('headset', 'p')} Usar a extensão Api4Com</button>` : ''}
        ${!concluido && motivo === 'login' && !rodando ? html`<button type="button" class="btn" data-acao="fechar-modal">Agora não</button>` : ''}
        ${concluido && ok
          ? html`<button type="button" class="btn primario" data-acao="fechar-modal">${icone('ok', 'p')} Continuar</button>`
          : concluido
            ? html`<button type="button" class="btn" data-acao="fechar-modal">Fechar</button><button type="button" class="btn primario" data-acao="verificar">${icone('atualizar', 'p')} Tentar de novo</button>`
            : html`<button type="button" class="btn primario g" data-acao="verificar" ${rodando ? 'disabled' : ''}>${icone('headset')} ${rodando ? 'Verificando…' : 'Ficar online'}</button>`}`);
    }

    async function verificar() {
      if (rodando) return;
      rodando = true;
      concluido = false;
      itens = {};
      render();
      const r = await verificarPosto({
        usuario: ctx.usuario,
        telefonia: telefoniaDe(ctx),
        modoAudio: configSim().audio,
        aoItem: (codigo, valor) => {
          itens = { ...itens, [codigo]: valor };
          const el = m.el.querySelector(`[data-item="${codigo}"]`);
          if (el) el.outerHTML = String(itemHtml(ITENS_SAUDE.find((d) => d.codigo === codigo), valor));
        },
      });
      ctx.posto = { verificado: true, ok: r.ok, itens: r.itens, em: Date.now() };
      document.dispatchEvent(new CustomEvent('dpl:posto'));
      itens = r.itens;
      ok = r.ok;
      rodando = false;
      concluido = true;
      render();
      if (ok && motivo === 'play') setTimeout(() => m.fechar(), 700);
    }

    m.el.addEventListener('click', async (e) => {
      const acao = e.target.closest('[data-acao]')?.dataset.acao;
      if (acao === 'verificar') verificar();
      if (acao === 'simular-audio') {
        salvarConfigSim({ audio: 'ok' });
        toast('Simulação: áudio do health check marcado como OK.', 'info');
        verificar();
      }
      if (acao === 'cadastrar-token') {
        const perfil = await abrirTokenApi4com(ctx, ctx.usuario);
        if (perfil) verificar();
      }
      if (acao === 'usar-extensao') {
        await ctx.repo.usuarios.definirModoWebphone('extensao');
        ctx.telefonia?.webphone?.parar(); // o ramal fica só na extensão
        toast('Modo do webphone: extensão Api4Com.', 'info');
        verificar();
      }
    });

    render();
    if (motivo !== 'login' && !resultado) verificar();
  });
}

// Pequeno resumo do posto para o cartão do webphone.
export function resumoPosto(ctx) {
  if (!ctx.posto?.verificado) return { classe: '', texto: 'Não verificado' };
  return ctx.posto.ok ? { classe: 'bom', texto: 'Online' } : { classe: 'critico', texto: 'Com problema' };
}

export function montarResumo(el, ctx) {
  const r = resumoPosto(ctx);
  montar(el, html`<span class="pilula ${r.classe}"><span class="ponto"></span>${r.texto}</span>`);
}
