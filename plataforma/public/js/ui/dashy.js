// Integrações > Dashy CRM e o módulo Dashy (modo produção).
//
//   Integrações          cartão com o logo do Dashy: conectar com o e-mail e a senha do Dashy.
//   Dashy                4 abas: Conexão & leituras (status, última leitura e log),
//                        Painel (pipeline do Dashy, somente leitura), Registros (as 100
//                        últimas tabulações; o administrador extrai relatório) e Esteira
//                        (fila de envio ao Dashy, com "Forçar envio").
//   Sino no topo         aparece quando a leitura do Dashy passa de 6 h sem atualizar
//                        (ou a conexão precisa ser refeita).
//
// O navegador lê as tabelas dashy_* pela RLS (cada um vê o seu; o administrador
// vê todos) e pede as ações ao backend (/api/dashy). A senha do Dashy vai direto
// para o backend e nunca volta para o navegador.

import { html, montar, telefone, moeda, numero, dataHora, relativo, paraCsv, baixarArquivo, chaveDia } from '../util.js';
import { TABULACAO } from '../config.js';
import { erroAmigavel } from '../dados/nuvem.js';
import { icone } from './icones.js';
import { abrirModal, toast, confirmar, aviso, vazio, segmentado, kpi } from './componentes.js';

const HORA = 3600_000;
const ALERTA_LEITURA_MS = 6 * HORA;
const RELER_NO_NAVEGADOR_MS = 3 * HORA;
const POR_PAGINA = 50;
const LOGO = 'img/dashy-logo.png';

const ms = (iso) => (iso ? Date.parse(iso) : 0);
const quando = (iso) => (iso ? dataHora(ms(iso)) : '—');
const avisarMudanca = () => window.dispatchEvent(new Event('dashy:mudou'));

const STATUS_REGISTRO = {
  aguardando: { rotulo: 'Aguardando', classe: 'info' },
  enviando: { rotulo: 'Enviando', classe: 'marca pulsa' },
  importado: { rotulo: 'Importado', classe: 'atencao' },
  ok: { rotulo: 'OK', classe: 'bom' },
  erro: { rotulo: 'Erro', classe: 'critico' },
};
const CLASSE_TABULACAO = { conversou: 'bom', agendou: 'marca', descartar: '', nao_atendeu: 'atencao' };
const TIPO_EVENTO = { conexao: 'Conexão', desconexao: 'Desconexão', leitura: 'Leitura', envio: 'Envio', sessao: 'Sessão' };
const ORDENS = [
  { valor: 'atualizado', rotulo: 'Atualizados no Dashy' },
  { valor: 'tentativas', rotulo: 'Mais tentativas de contato' },
  { valor: 'tentativas_asc', rotulo: 'Menos tentativas de contato' },
  { valor: 'ultima_ligacao', rotulo: 'Últimas ligações' },
  { valor: 'ultima_tabulacao', rotulo: 'Última tabulação' },
  { valor: 'valor', rotulo: 'Maior valor' },
  { valor: 'nome', rotulo: 'Nome (A-Z)' },
];

const pilulaRegistro = (status) => {
  const s = STATUS_REGISTRO[status] || { rotulo: status, classe: '' };
  return html`<span class="pilula ${s.classe}">${s.classe.includes('pulsa') ? html`<span class="ponto"></span>` : ''}${s.rotulo}</span>`;
};
const pilulaTabulacao = (t) => (t ? html`<span class="pilula ${CLASSE_TABULACAO[t] ?? ''}">${TABULACAO[t]?.rotulo || t}</span>` : html`<span class="fraco">—</span>`);

// ---------------- Dados ----------------

function dados(ctx) {
  const sb = ctx.sb;
  const pedir = async (consulta) => {
    const { data, error, count } = await consulta;
    if (error) throw erroAmigavel(error);
    return count !== undefined && count !== null && data === null ? count : data;
  };
  return {
    conexao: (id) => pedir(sb.from('dashy_conexoes').select('*').eq('usuario_id', id).maybeSingle()),
    conexoes: () => pedir(sb.from('dashy_conexoes').select('*')),
    eventos: (id, limite = 60) => pedir(sb.from('dashy_eventos').select('*').eq('usuario_id', id).order('criado_em', { ascending: false }).limit(limite)),
    painel: (args) => pedir(sb.rpc('dashy_painel', args)),
    registros({ usuarioId = null, status = null, limite = 100 }) {
      let q = sb.from('dashy_registros').select('*').order('tabulado_em', { ascending: false }).limit(limite);
      if (usuarioId) q = q.eq('usuario_id', usuarioId);
      if (status) q = Array.isArray(status) ? q.in('status', status) : q.eq('status', status);
      return pedir(q);
    },
    async contagens(usuarioId = null) {
      const contar = async (status) => {
        let q = sb.from('dashy_registros').select('id', { count: 'exact', head: true });
        if (usuarioId) q = q.eq('usuario_id', usuarioId);
        q = Array.isArray(status) ? q.in('status', status) : q.eq('status', status);
        const { count, error } = await q;
        if (error) throw erroAmigavel(error);
        return count || 0;
      };
      const [aguardando, importado, ok, erro] = await Promise.all([contar(['aguardando', 'enviando']), contar('importado'), contar('ok'), contar('erro')]);
      return { aguardando, importado, ok, erro };
    },
    relatorio: (inicio, fim, usuarioId) => pedir(sb.rpc('dashy_relatorio', { p_inicio: inicio, p_fim: fim, p_usuario: usuarioId || null })),
  };
}

// Situação da conexão para o sino e os cartões.
export function situacao(con, agoraMs = Date.now()) {
  if (!con || con.status === 'desconectado') return { classe: '', rotulo: 'Não conectado', alerta: false, texto: 'Conecte o seu Dashy em Integrações.' };
  if (con.status === 'reconectar') return { classe: 'critico', rotulo: 'Reconectar', alerta: true, texto: con.ultimo_erro || 'A sessão do Dashy terminou. Conecte de novo em Integrações.' };
  if (!con.ultima_leitura_em) return { classe: 'atencao', rotulo: 'Conectado', alerta: true, texto: 'Conectado, mas ainda sem leitura do Dashy. Atualize a leitura.' };
  if (agoraMs - ms(con.ultima_leitura_em) > ALERTA_LEITURA_MS) {
    return { classe: 'atencao', rotulo: 'Conectado', alerta: true, texto: `A leitura do Dashy não é atualizada ${relativo(ms(con.ultima_leitura_em), agoraMs)}. Atualize a leitura.` };
  }
  return { classe: 'bom', rotulo: 'Conectado', alerta: false, texto: '' };
}

// Lê o Dashy em partes até concluir (cada pedido dura até ~40 s no servidor).
async function lerAteConcluir(ctx, { automatico = false, aoProgresso = null } = {}) {
  for (let i = 0; i < 40; i += 1) {
    const r = await ctx.api.dashy({ acao: 'ler', automatico });
    if (r.emAndamento) return r;
    aoProgresso?.(r.lidos || 0);
    if (r.concluida) return r;
  }
  return { concluida: false };
}

async function atualizarLeitura(ctx, { aoProgresso } = {}) {
  try {
    const r = await lerAteConcluir(ctx, { aoProgresso });
    if (r.emAndamento) toast('Já há uma leitura do Dashy em andamento. A tela atualiza quando ela terminar.', 'info');
    else if (r.concluida) toast(`Leitura do Dashy concluída: ${numero(r.lidos)} lead(s).`, 'bom');
    return r;
  } catch (e) {
    toast(e.message, 'critico', 7000);
    return null;
  } finally {
    avisarMudanca();
  }
}

// ---------------- Conectar (e-mail e senha do Dashy) ----------------

export function abrirConexaoDashy(ctx, con) {
  return new Promise((resolver) => {
    let resultado = null;
    let enviando = false;
    const guardar = con?.guarda_senha ?? true;
    const m = abrirModal({
      titulo: con && con.status !== 'desconectado' ? 'Conectar o Dashy de novo' : 'Conectar o Dashy',
      tamanho: 'medio',
      corpo: html`
        <div style="display:grid;gap:12px">
          <img src="${LOGO}" alt="Dashy CRM" class="logo-dashy-modal">
          <p class="mudo">Use o mesmo e-mail e senha com que você entra no Dashy. A Discadora entra no Dashy por você, no servidor: lê os seus leads (sem alterar nada) e registra as suas tabulações como atividades de ligação.</p>
          <form novalidate autocomplete="off" style="display:grid;gap:12px" data-form="dashy">
            <label class="rotulo">E-mail do Dashy
              <input class="campo" name="email" type="email" maxlength="160" autocomplete="off" value="${con?.email || ''}" required>
            </label>
            <label class="rotulo">Senha do Dashy
              <input class="campo" name="senha" type="password" maxlength="200" autocomplete="new-password" required>
            </label>
            <label class="caixa-marcar"><input type="checkbox" name="reconectar" ${guardar ? 'checked' : ''}>
              <span><strong>Reconectar sozinho</strong><br><span class="fraco pequeno">Guarda a senha cifrada no servidor para entrar de novo quando o Dashy encerrar a sessão (por exemplo, quando você clica em “Sair” no Dashy). Sem isso, nesses casos você precisa conectar de novo aqui.</span></span>
            </label>
            <div data-erro></div>
          </form>
          <p class="fraco pequeno">A senha vai direto para o servidor da Discadora, guardada cifrada (só com “Reconectar sozinho”), e nunca aparece de novo, nem para o administrador. “Desconectar” apaga tudo.</p>
        </div>`,
      rodape: html`<button type="button" class="btn" data-acao="fechar-modal">Cancelar</button>
        <button type="button" class="btn primario" data-acao="conectar">${icone('integracao', 'p')} Conectar</button>`,
      aoFechar: () => resolver(resultado),
    });
    const form = m.el.querySelector('[data-form="dashy"]');
    const botao = m.el.querySelector('[data-acao="conectar"]');
    async function enviar() {
      if (enviando) return;
      const email = form.email.value.trim();
      const senha = form.senha.value;
      const erroEl = m.el.querySelector('[data-erro]');
      if (!email || !senha) {
        montar(erroEl, aviso('Informe o e-mail e a senha do Dashy.', 'atencao'));
        return;
      }
      enviando = true;
      botao.disabled = true;
      montar(botao, html`${icone('atualizar', 'p')} Conectando…`);
      try {
        const r = await ctx.api.dashy({ acao: 'conectar', email, senha, reconectarSozinho: form.reconectar.checked });
        form.senha.value = '';
        resultado = r.conexao;
        toast(`Dashy conectado como ${r.conexao?.dashy_nome || email}. Lendo os seus leads em segundo plano…`, 'bom', 6000);
        m.fechar();
        avisarMudanca();
        lerAteConcluir(ctx).catch((e) => toast(`Leitura do Dashy: ${e.message}`, 'critico', 7000)).finally(avisarMudanca);
      } catch (e) {
        form.senha.value = '';
        montar(erroEl, aviso(e.message, 'critico'));
        botao.disabled = false;
        montar(botao, html`${icone('integracao', 'p')} Conectar`);
      } finally {
        enviando = false;
      }
    }
    botao.addEventListener('click', enviar);
    form.addEventListener('submit', (e) => { e.preventDefault(); enviar(); });
    form.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); enviar(); } });
  });
}

async function desconectarDashy(ctx) {
  const ok = await confirmar({
    titulo: 'Desconectar o Dashy?',
    texto: 'A Discadora apaga a sessão, a senha guardada e a cópia dos seus leads do Dashy. Tabulações novas continuam na Esteira e são enviadas quando você conectar de novo.',
    ok: 'Desconectar', perigo: true,
  });
  if (!ok) return false;
  try {
    await ctx.api.dashy({ acao: 'desconectar' });
    toast('Dashy desconectado.', 'bom');
    return true;
  } catch (e) {
    toast(e.message, 'critico');
    return false;
  } finally {
    avisarMudanca();
  }
}

// ---------------- Tela Integrações ----------------

export const integracoes = {
  async montar(raiz, ctx) {
    async function render() {
      if (!ctx.producao || !ctx.sb) {
        montar(raiz, html`<div class="integracoes">
          <section class="cartao integracao"><div class="corpo">
            <img src="${LOGO}" alt="Dashy CRM" class="logo-integracao">
            ${aviso('A conexão com o Dashy funciona no site publicado (modo produção). Aqui na simulação ela só aparece de exemplo.', 'info')}
          </div></section></div>`);
        return;
      }
      let con = null;
      try { con = await dados(ctx).conexao(ctx.usuario.id); } catch (e) { toast(e.message, 'critico'); }
      const s = situacao(con);
      const conectado = con && con.status !== 'desconectado';
      montar(raiz, html`<div class="integracoes">
        <section class="cartao integracao">
          <div class="corpo">
            <img src="${LOGO}" alt="Dashy CRM" class="logo-integracao">
            <div class="integracao-status">
              <span class="pilula ${s.classe}"><span class="ponto"></span>${s.rotulo}</span>
              ${conectado ? html`<span class="mudo pequeno">${con.dashy_nome || ''}${con.email ? ` · ${con.email}` : ''}</span>` : ''}
            </div>
            ${conectado ? html`<div class="fraco pequeno">Última leitura: ${con.ultima_leitura_em ? `${quando(con.ultima_leitura_em)} (${numero(con.leads_lidos)} leads)` : 'ainda não'}</div>` : ''}
            ${s.alerta ? aviso(s.texto, s.classe === 'critico' ? 'critico' : 'atencao') : ''}
            <div class="grupo-botoes">
              ${con?.status === 'conectado'
                ? html`<a class="btn primario" href="#/dashy">${icone('dashy', 'p')} Abrir o módulo Dashy</a>
                    <button type="button" class="btn" data-acao="conectar">Trocar conta</button>
                    <button type="button" class="btn fantasma" data-acao="desconectar">Desconectar</button>`
                : html`<button type="button" class="btn primario" data-acao="conectar">${icone('integracao', 'p')} ${con?.status === 'reconectar' ? 'Conectar de novo' : 'Conectar com e-mail e senha do Dashy'}</button>
                    ${con?.status === 'reconectar' ? html`<button type="button" class="btn fantasma" data-acao="desconectar">Desconectar</button>` : ''}`}
            </div>
          </div>
        </section>
      </div>`);
      raiz._con = con;
    }
    raiz.addEventListener('click', async (e) => {
      const b = e.target.closest('button[data-acao]');
      if (!b) return;
      if (b.dataset.acao === 'conectar') { await abrirConexaoDashy(ctx, raiz._con); render(); }
      if (b.dataset.acao === 'desconectar' && await desconectarDashy(ctx)) render();
    });
    const aoMudar = () => render();
    window.addEventListener('dashy:mudou', aoMudar);
    await render();
    return { destruir() { window.removeEventListener('dashy:mudou', aoMudar); } };
  },
};

// ---------------- Módulo Dashy ----------------

export const moduloDashy = {
  async montar(raiz, ctx) {
    if (!ctx.producao || !ctx.sb) {
      montar(raiz, html`<section class="cartao"><div class="corpo" style="display:grid;gap:14px">
        <img src="${LOGO}" alt="Dashy CRM" class="logo-dashy-p">
        ${aviso('O módulo Dashy (conexão, leituras, painel, registros e esteira) funciona no site publicado (modo produção).', 'info')}
      </div></section>`);
      return {};
    }
    const admin = ctx.usuario.papel === 'admin';
    const eu = ctx.usuario.id;
    const usuarios = admin ? (await ctx.repo.usuarios.listar()).filter((u) => u.status === 'ativo').sort((a, b) => a.nome.localeCompare(b.nome)) : [ctx.usuario];
    const nomeDe = new Map(usuarios.map((u) => [u.id, u.nome]));
    const ABAS = [
      { id: 'conexao', rotulo: 'Conexão & leituras' },
      { id: 'painel', rotulo: 'Painel (pipeline)' },
      { id: 'registros', rotulo: 'Registros' },
      { id: 'esteira', rotulo: 'Esteira' },
    ];
    const estado = {
      aba: 'conexao',
      alvo: eu, // administrador: um usuário ou '*' (equipe)
      painel: { nome: '', telefone: '', etapa: '', origem: '', vmin: '', vmax: '', ordem: 'atualizado', pagina: 0 },
      esteira: 'aguardando',
    };
    let lendo = null; // progresso da leitura pedida nesta tela
    let geracao = 0;
    const d = dados(ctx);

    montar(raiz, html`
      <div class="dashy-cab">
        <img src="${LOGO}" alt="Dashy CRM" class="logo-dashy-p">
        <div class="abas" role="tablist" aria-label="Módulo Dashy">${ABAS.map((a) => html`<button type="button" class="aba ${a.id === estado.aba ? 'ativa' : ''}" role="tab" aria-selected="${a.id === estado.aba}" data-aba="${a.id}">${a.rotulo}</button>`)}</div>
        ${admin ? html`<label class="dashy-alvo"><span class="fraco pequeno">Usuário</span>
          <select class="campo" data-alvo>
            <option value="${eu}">Eu (${ctx.usuario.nome})</option>
            ${usuarios.filter((u) => u.id !== eu).map((u) => html`<option value="${u.id}">${u.nome}</option>`)}
            <option value="*">Equipe toda</option>
          </select></label>` : ''}
      </div>
      <div class="dashy-conteudo" data-conteudo></div>`);
    const conteudo = raiz.querySelector('[data-conteudo]');
    const alvoUsuario = () => (estado.alvo === '*' ? null : estado.alvo);

    // ----- Aba: Conexão & leituras -----
    async function renderConexao() {
      if (estado.alvo === '*') return renderEquipe();
      const g = geracao;
      const [con, eventos] = await Promise.all([d.conexao(estado.alvo), d.eventos(estado.alvo)]);
      if (g !== geracao) return;
      const s = situacao(con);
      const proprio = estado.alvo === eu;
      const conectado = con && con.status !== 'desconectado';
      const emLeitura = lendo !== null || con?.ultima_leitura_status === 'em_andamento';
      montar(conteudo, html`
        <div class="grade c2">
          <section class="cartao">
            <div class="cab"><h2>Conexão</h2><div class="acoes"><span class="pilula ${s.classe}"><span class="ponto"></span>${s.rotulo}</span></div></div>
            <div class="corpo" style="display:grid;gap:10px">
              ${conectado ? html`<dl class="dashy-dados">
                  <dt>Conta do Dashy</dt><dd>${con.dashy_nome || '—'}${con.email ? html`<br><small class="fraco">${con.email}</small>` : ''}</dd>
                  <dt>Perfil no Dashy</dt><dd>${con.dashy_papel || '—'}</dd>
                  <dt>Conectado em</dt><dd>${quando(con.conectado_em)}</dd>
                  <dt>Reconexão automática</dt><dd>${con.guarda_senha ? 'Ligada (senha guardada cifrada)' : 'Desligada'}</dd>
                </dl>`
                : html`<p class="mudo">${proprio ? 'Você ainda não conectou o seu Dashy.' : 'Este usuário ainda não conectou o Dashy.'}</p>`}
              ${con?.status === 'reconectar' ? aviso(con.ultimo_erro || 'A sessão do Dashy terminou. Conecte de novo.', 'critico') : ''}
              ${proprio ? html`<div class="grupo-botoes">
                <button type="button" class="btn ${con?.status === 'conectado' ? '' : 'primario'}" data-acao="conectar">${icone('integracao', 'p')} ${con?.status === 'conectado' ? 'Trocar conta' : con?.status === 'reconectar' ? 'Conectar de novo' : 'Conectar'}</button>
                ${conectado ? html`<button type="button" class="btn fantasma" data-acao="desconectar">Desconectar</button>` : ''}
              </div>` : ''}
            </div>
          </section>
          <section class="cartao">
            <div class="cab"><h2>Leitura do Dashy</h2>
              <div class="acoes">${con?.ultima_leitura_status === 'erro' ? html`<span class="pilula critico">Última tentativa falhou</span>` : ''}</div></div>
            <div class="corpo" style="display:grid;gap:10px">
              <dl class="dashy-dados">
                <dt>Última leitura</dt><dd>${con?.ultima_leitura_em ? html`${quando(con.ultima_leitura_em)} <small class="fraco">(${relativo(ms(con.ultima_leitura_em), Date.now())})</small>` : 'ainda não'}</dd>
                <dt>Leads lidos</dt><dd>${numero(con?.leads_lidos || 0)}</dd>
                <dt>Atualização automática</dt><dd>A cada 3 h, em segundo plano (07h às 22h)</dd>
              </dl>
              ${emLeitura ? aviso(html`Lendo o Dashy… ${lendo ? `${numero(lendo)} lead(s) até agora` : '(em segundo plano)'}`, 'info') : ''}
              ${s.alerta && con?.status === 'conectado' && !emLeitura ? aviso(s.texto, 'atencao') : ''}
              ${con?.ultima_leitura_status === 'erro' && con.ultimo_erro ? aviso(con.ultimo_erro, 'critico') : ''}
              ${proprio && con?.status === 'conectado' ? html`<div class="grupo-botoes">
                <button type="button" class="btn primario" data-acao="ler" ${emLeitura ? 'disabled' : ''}>${icone('atualizar', 'p')} Atualizar leitura</button>
              </div>` : ''}
            </div>
          </section>
        </div>
        <section class="cartao" style="margin-top:20px">
          <div class="cab"><h2>Log de conexões, leituras e envios</h2><div class="sub">últimos ${eventos.length} eventos · guardados por 90 dias</div></div>
          <div class="corpo">${eventos.length ? html`<div class="tabela-wrap"><table class="tabela">
            <thead><tr><th>Quando</th><th>Tipo</th><th>Origem</th><th>Resultado</th><th>Detalhe</th><th class="num">Qtd.</th><th class="num">Duração</th></tr></thead>
            <tbody>${eventos.map((ev) => html`<tr>
              <td>${quando(ev.criado_em)}</td>
              <td>${TIPO_EVENTO[ev.tipo] || ev.tipo}</td>
              <td>${ev.origem === 'automatico' ? 'Automático' : 'Usuário'}</td>
              <td><span class="pilula ${ev.status === 'ok' ? 'bom' : ev.status === 'erro' ? 'critico' : 'info'}">${ev.status === 'ok' ? 'OK' : ev.status === 'erro' ? 'Erro' : 'Aviso'}</span></td>
              <td style="max-width:460px"><small>${ev.mensagem}</small></td>
              <td class="num">${ev.quantidade ?? ''}</td>
              <td class="num">${ev.duracao_ms ? `${(ev.duracao_ms / 1000).toFixed(1)} s` : ''}</td>
            </tr>`)}</tbody></table></div>` : vazio('Nenhum evento ainda', 'Conexões, leituras e envios aparecem aqui.')}</div>
        </section>`);
    }

    // Administrador > Equipe toda: situação de cada usuário.
    async function renderEquipe() {
      const g = geracao;
      const [conexoes, fila] = await Promise.all([d.conexoes(), d.registros({ status: ['aguardando', 'enviando', 'erro'], limite: 5000 })]);
      if (g !== geracao) return;
      const porUsuario = new Map(conexoes.map((c) => [c.usuario_id, c]));
      const pendentes = new Map();
      fila.forEach((r) => pendentes.set(r.usuario_id, (pendentes.get(r.usuario_id) || 0) + 1));
      montar(conteudo, html`<section class="cartao">
        <div class="cab"><h2>Conexões da equipe</h2><div class="sub">alerta quando a leitura passa de 6 h</div></div>
        <div class="corpo"><div class="tabela-wrap"><table class="tabela">
          <thead><tr><th>Usuário</th><th>Situação</th><th>Conta do Dashy</th><th>Última leitura</th><th class="num">Leads</th><th class="num">Na fila / erro</th><th>Último envio</th></tr></thead>
          <tbody>${usuarios.map((u) => {
            const c = porUsuario.get(u.id);
            const s = situacao(c);
            return html`<tr>
              <td><strong>${u.nome}</strong><br><small class="fraco">${u.papel === 'admin' ? 'Administrador' : 'SDR'}</small></td>
              <td><span class="pilula ${s.classe}"><span class="ponto"></span>${s.rotulo}</span>${s.alerta && c?.status === 'conectado' ? html`<br><small class="fraco">${icone('sino', 'p')} leitura atrasada</small>` : ''}</td>
              <td>${c?.dashy_nome || '—'}${c?.email ? html`<br><small class="fraco">${c.email}</small>` : ''}</td>
              <td>${c?.ultima_leitura_em ? html`${quando(c.ultima_leitura_em)}<br><small class="fraco">${relativo(ms(c.ultima_leitura_em), Date.now())}</small>` : '—'}</td>
              <td class="num">${numero(c?.leads_lidos || 0)}</td>
              <td class="num">${numero(pendentes.get(u.id) || 0)}</td>
              <td>${quando(c?.ultimo_envio_em)}</td>
            </tr>`;
          })}</tbody></table></div></div></section>`);
    }

    // ----- Aba: Painel (somente leitura) -----
    async function renderPainel() {
      if (estado.alvo === '*') {
        montar(conteudo, vazio('Escolha um usuário', 'O painel mostra o pipeline do Dashy de um usuário por vez (o que ele enxerga no Dashy).'));
        return;
      }
      const g = geracao;
      const con = await d.conexao(estado.alvo);
      if (g !== geracao) return;
      if (!con || con.status === 'desconectado' || (!con.ultima_leitura_em && !con.leads_lidos)) {
        montar(conteudo, vazio(con && con.status !== 'desconectado' ? 'Ainda sem leitura do Dashy' : 'Dashy não conectado',
          con && con.status !== 'desconectado' ? 'A primeira leitura está em andamento ou ainda não foi feita (aba Conexão & leituras).' : 'Conecte o Dashy em Integrações para ver o pipeline aqui.'));
        return;
      }
      const p = estado.painel;
      montar(conteudo, html`
        <div class="dashy-linha-info">
          <span class="pilula">${icone('cadeado', 'p')} Somente leitura</span>
          <span class="fraco pequeno">Leitura de ${quando(con.ultima_leitura_em)} · ${numero(con.leads_lidos)} leads · alterações são feitas no próprio Dashy</span>
          ${estado.alvo === eu && con.status === 'conectado' ? html`<button type="button" class="btn p" data-acao="ler" ${lendo !== null ? 'disabled' : ''}>${icone('atualizar', 'p')} Atualizar leitura</button>` : ''}
        </div>
        <div class="filtros" data-filtros-painel>
          <input class="campo" data-p="nome" type="search" placeholder="Nome ou empresa" value="${p.nome}" aria-label="Filtrar por nome">
          <input class="campo" data-p="telefone" type="search" inputmode="tel" placeholder="Telefone" value="${p.telefone}" aria-label="Filtrar por telefone">
          <select class="campo" data-p="etapa" aria-label="Etapa"><option value="">Todas as etapas</option></select>
          <select class="campo" data-p="origem" aria-label="Origem"><option value="">Todas as origens</option></select>
          <input class="campo campo-valor" data-p="vmin" type="number" min="0" step="any" placeholder="Valor mín." value="${p.vmin}" aria-label="Valor mínimo">
          <input class="campo campo-valor" data-p="vmax" type="number" min="0" step="any" placeholder="Valor máx." value="${p.vmax}" aria-label="Valor máximo">
          <select class="campo" data-p="ordem" aria-label="Ordenar por">${ORDENS.map((o) => html`<option value="${o.valor}" ${o.valor === p.ordem ? 'selected' : ''}>${o.rotulo}</option>`)}</select>
        </div>
        <section class="cartao" style="margin-top:14px"><div class="corpo" data-tabela-painel>${vazio('Carregando…')}</div></section>`);
      await carregarPainel(true);
    }

    async function carregarPainel(preencherFiltros = false) {
      const p = estado.painel;
      const g = geracao;
      const alvo = raiz.querySelector('[data-tabela-painel]');
      if (!alvo) return;
      let r;
      try {
        r = await d.painel({
          p_usuario: estado.alvo, p_nome: p.nome || null, p_telefone: p.telefone || null, p_etapa: p.etapa || null,
          p_origem: p.origem || null, p_valor_min: p.vmin === '' ? null : Number(p.vmin), p_valor_max: p.vmax === '' ? null : Number(p.vmax),
          p_ordem: p.ordem, p_limite: POR_PAGINA, p_offset: p.pagina * POR_PAGINA,
        });
      } catch (e) {
        montar(alvo, aviso(e.message, 'critico'));
        return;
      }
      if (g !== geracao || !raiz.contains(alvo)) return;
      if (preencherFiltros) {
        const preencher = (campo, lista, atual) => {
          const sel = raiz.querySelector(`[data-p="${campo}"]`);
          if (!sel) return;
          montar(sel, html`<option value="">${campo === 'etapa' ? 'Todas as etapas' : 'Todas as origens'}</option>${(lista || []).map((v) => html`<option value="${v}" ${v === atual ? 'selected' : ''}>${v}</option>`)}`);
        };
        preencher('etapa', r.etapas, p.etapa);
        preencher('origem', r.origens, p.origem);
      }
      const linhas = r.linhas || [];
      const de = p.pagina * POR_PAGINA;
      if (!linhas.length) {
        montar(alvo, vazio('Nenhum lead com esses filtros', 'Limpe os filtros ou atualize a leitura do Dashy.'));
        return;
      }
      montar(alvo, html`<div class="tabela-wrap"><table class="tabela tabela-dashy">
        <thead><tr><th>Nome do lead</th><th>Empresa</th><th>Telefone</th><th>E-mail</th><th>Origem</th><th>Etapa</th><th class="num">Valor</th><th class="num">Tentativas</th><th>Última ligação</th><th>Última tabulação</th></tr></thead>
        <tbody>${linhas.map((l) => html`<tr>
          <td><span class="nome-lead">${l.nome || '—'}</span>${l.dono ? html`<br><small class="fraco">${l.dono}</small>` : ''}</td>
          <td>${l.empresa || '—'}</td>
          <td class="nao-quebra">${l.telefone ? telefone(l.telefone) : (l.telefone_bruto || '—')}</td>
          <td>${l.email ? html`<small>${l.email}</small>` : '—'}</td>
          <td>${l.origem || '—'}</td>
          <td>${l.etapa ? html`<span class="pilula">${l.etapa}</span>` : '—'}${l.pipeline ? html`<br><small class="fraco">${l.pipeline}</small>` : ''}</td>
          <td class="num">${l.valor ? moeda(l.valor) : '—'}</td>
          <td class="num">${numero(l.tentativas)}</td>
          <td class="nao-quebra">${quando(l.ultima_ligacao)}</td>
          <td>${pilulaTabulacao(l.ultima_tabulacao)}${l.ultima_tabulacao_em ? html`<br><small class="fraco">${quando(l.ultima_tabulacao_em)}</small>` : ''}</td>
        </tr>`)}</tbody></table></div>
        <div class="mais-linhas">
          <span class="fraco pequeno">${numero(de + 1)}–${numero(de + linhas.length)} de ${numero(r.total)} lead(s)</span>
          <div class="grupo-botoes">
            <button type="button" class="btn p" data-pagina="-1" ${p.pagina === 0 ? 'disabled' : ''}>Anterior</button>
            <button type="button" class="btn p" data-pagina="1" ${de + linhas.length >= r.total ? 'disabled' : ''}>Próxima</button>
          </div>
        </div>`);
    }

    // ----- Aba: Registros (100 últimas tabulações) -----
    async function renderRegistros() {
      const g = geracao;
      const registros = await d.registros({ usuarioId: alvoUsuario(), limite: 100 });
      if (g !== geracao) return;
      const equipe = estado.alvo === '*';
      const hoje = chaveDia(Date.now());
      const inicioMes = `${hoje.slice(0, 8)}01`;
      montar(conteudo, html`
        ${admin ? html`<section class="cartao" style="margin-bottom:20px">
          <div class="cab"><h2>Relatório de registros</h2><div class="sub">todas as tabulações do período, com a situação no Dashy (CSV para Excel)</div></div>
          <div class="corpo"><form class="filtros" data-form="relatorio" novalidate>
            <label class="rotulo">De <input class="campo" type="date" name="inicio" value="${inicioMes}" max="${hoje}" required></label>
            <label class="rotulo">Até <input class="campo" type="date" name="fim" value="${hoje}" max="${hoje}" required></label>
            <label class="rotulo">Usuário <select class="campo" name="usuario">
              <option value="">Equipe toda</option>
              ${usuarios.map((u) => html`<option value="${u.id}" ${u.id === estado.alvo ? 'selected' : ''}>${u.nome}</option>`)}
            </select></label>
            <button type="submit" class="btn primario" style="align-self:end">${icone('download', 'p')} Extrair relatório</button>
          </form></div>
        </section>` : ''}
        <section class="cartao">
          <div class="cab"><h2>Últimas 100 tabulações</h2><div class="sub">${admin ? (equipe ? 'equipe toda' : nomeDe.get(estado.alvo) || '') : 'somente visualização'}</div></div>
          <div class="corpo">${registros.length ? html`<div class="tabela-wrap"><table class="tabela">
            <thead><tr><th>Tabulado em</th>${equipe ? html`<th>Usuário</th>` : ''}<th>Lead</th><th>Telefone</th><th>Tabulação</th><th>Modo</th><th>Observação</th><th>Dashy</th></tr></thead>
            <tbody>${registros.map((r) => html`<tr>
              <td class="nao-quebra">${quando(r.tabulado_em)}</td>
              ${equipe ? html`<td>${nomeDe.get(r.usuario_id) || '—'}</td>` : ''}
              <td><span class="nome-lead">${r.lead_nome || '—'}</span>${r.dashy_lead_nome && r.dashy_lead_nome !== r.lead_nome ? html`<br><small class="fraco">no Dashy: ${r.dashy_lead_nome}</small>` : ''}</td>
              <td class="nao-quebra">${telefone(r.telefone)}</td>
              <td>${pilulaTabulacao(r.tabulacao)}${r.tabulado_por === 'sistema' ? html`<br><small class="fraco">automática</small>` : ''}</td>
              <td>${r.modo === 'preditiva' ? 'Preditiva' : 'Manual'}</td>
              <td style="max-width:320px"><small>${r.observacao || ''}${r.agendado_para ? ` Reunião: ${quando(r.agendado_para)}.` : ''}</small></td>
              <td>${pilulaRegistro(r.status)}</td>
            </tr>`)}</tbody></table></div>` : vazio('Nenhuma tabulação ainda', 'Cada tabulação (manual ou preditiva) aparece aqui e entra na Esteira do Dashy.')}</div>
        </section>`);
    }

    async function extrairRelatorio(form) {
      const inicio = form.inicio.value;
      const fim = form.fim.value;
      if (!inicio || !fim || fim < inicio) { toast('Escolha um período válido.', 'atencao'); return; }
      const botao = form.querySelector('[type="submit"]');
      botao.disabled = true;
      try {
        const linhas = await d.relatorio(inicio, fim, form.usuario.value || null);
        if (!linhas.length) { toast('Nenhum registro nesse período.', 'info'); return; }
        const csv = paraCsv([
          ['Tabulado em', 'Usuário', 'Lead', 'Telefone', 'Tabulação', 'Modo', 'Tabulado por', 'Observação', 'Reunião', 'Duração (s)', 'Situação no Dashy', 'Erro', 'Lead no Dashy', 'Enviado ao Dashy em', 'Tentativas de envio'],
          ...linhas.map((r) => [quando(r.tabulado_em), r.usuario, r.lead_nome, telefone(r.telefone), TABULACAO[r.tabulacao]?.rotulo || r.tabulacao,
            r.modo === 'preditiva' ? 'Preditiva' : 'Manual', r.tabulado_por === 'sistema' ? 'Sistema' : 'SDR', r.observacao || '',
            r.agendado_para ? quando(r.agendado_para) : '', r.duracao_seg ?? '', STATUS_REGISTRO[r.status]?.rotulo || r.status,
            r.ultimo_erro || '', r.dashy_lead_nome || '', r.enviado_em ? quando(r.enviado_em) : '', r.tentativas]),
        ]);
        const quem = form.usuario.value ? (nomeDe.get(form.usuario.value) || 'usuario').replace(/\s+/g, '-').toLowerCase() : 'equipe';
        baixarArquivo(`registros-dashy-${quem}-${inicio}-a-${fim}.csv`, csv);
        toast(`Relatório com ${numero(linhas.length)} registro(s) baixado.`, 'bom');
      } catch (e) {
        toast(e.message, 'critico');
      } finally {
        botao.disabled = false;
      }
    }

    // ----- Aba: Esteira (fila de envio) -----
    async function renderEsteira() {
      const g = geracao;
      const filtros = { aguardando: ['aguardando', 'enviando'], erro: 'erro', importado: 'importado', ok: 'ok' };
      const [cont, registros, con] = await Promise.all([
        d.contagens(alvoUsuario()),
        d.registros({ usuarioId: alvoUsuario(), status: filtros[estado.esteira], limite: 100 }),
        estado.alvo === '*' ? null : d.conexao(estado.alvo),
      ]);
      if (g !== geracao) return;
      const equipe = estado.alvo === '*';
      const podeEnviar = (r) => r.status !== 'ok' && r.status !== 'enviando' && (r.usuario_id === eu || admin);
      const hora = new Date().getHours();
      const janela = hora >= 20 && hora < 22 ? 'agora (envio automático em andamento até as 22h)' : hora < 20 ? 'hoje às 20h' : 'amanhã às 20h';
      montar(conteudo, html`
        <div class="kpis">
          ${kpi({ rotulo: 'Aguardando', valor: numero(cont.aguardando), comparacao: false, det: 'na fila para o Dashy' })}
          ${kpi({ rotulo: 'Importados', valor: numero(cont.importado), comparacao: false, det: 'enviados, aguardando conferência' })}
          ${kpi({ rotulo: 'OK', valor: numero(cont.ok), comparacao: false, det: 'registrados e conferidos no Dashy' })}
          ${kpi({ rotulo: 'Com erro', valor: numero(cont.erro), comparacao: false, det: 'veja o motivo e force o envio', destaque: cont.erro > 0 })}
        </div>
        ${aviso(html`<strong>Envio automático:</strong> todos os dias das 20h às 22h, um registro por vez, direto no Dashy de cada usuário, pelo servidor (ninguém precisa deixar o Dashy aberto). Próximo: ${janela}. Registros com erro são tentados de novo nas noites seguintes (até 3 vezes); “Forçar envio” registra na hora.`, 'info')}
        ${!equipe && (!con || con.status !== 'conectado') ? aviso(con?.status === 'reconectar' ? 'A conexão com o Dashy precisa ser refeita: a fila fica parada até conectar de novo em Integrações.' : 'Dashy não conectado: a fila fica guardada e é enviada quando o Dashy for conectado em Integrações.', 'atencao') : ''}
        <div class="filtros" style="margin:14px 0">
          ${segmentado('esteira', [{ valor: 'aguardando', rotulo: 'Aguardando' }, { valor: 'erro', rotulo: 'Com erro' }, { valor: 'importado', rotulo: 'Importados' }, { valor: 'ok', rotulo: 'OK' }], estado.esteira, 'Situação')}
          ${estado.alvo === eu && con?.status === 'conectado' && (cont.aguardando || cont.erro) ? html`<button type="button" class="btn primario" data-acao="enviar-fila" style="margin-left:auto">${icone('enviar', 'p')} Enviar a minha fila agora</button>` : ''}
        </div>
        <section class="cartao"><div class="corpo">${registros.length ? html`<div class="tabela-wrap"><table class="tabela">
          <thead><tr><th>Tabulado em</th>${equipe ? html`<th>Usuário</th>` : ''}<th>Lead</th><th>Telefone</th><th>Tabulação</th><th>Situação</th><th>Detalhe</th><th></th></tr></thead>
          <tbody>${registros.map((r) => html`<tr>
            <td class="nao-quebra">${quando(r.tabulado_em)}</td>
            ${equipe ? html`<td>${nomeDe.get(r.usuario_id) || '—'}</td>` : ''}
            <td><span class="nome-lead">${r.lead_nome || '—'}</span></td>
            <td class="nao-quebra">${telefone(r.telefone)}</td>
            <td>${pilulaTabulacao(r.tabulacao)}<br><small class="fraco">${r.modo === 'preditiva' ? 'Preditiva' : 'Manual'}</small></td>
            <td>${pilulaRegistro(r.status)}${r.tentativas ? html`<br><small class="fraco">${r.tentativas} tentativa(s)</small>` : ''}</td>
            <td style="max-width:380px"><small>${r.status === 'erro' || (r.status === 'importado' && r.ultimo_erro) ? html`<span class="texto-critico">${r.ultimo_erro || 'Erro sem detalhe.'}</span>`
              : r.enviado_em ? html`Lead no Dashy: <strong>${r.dashy_lead_nome || '—'}</strong> · enviado ${quando(r.enviado_em)}${r.origem_envio === 'forcado' ? ' (forçado)' : ''}`
              : 'Na fila para o próximo envio.'}</small></td>
            <td>${podeEnviar(r) ? html`<button type="button" class="btn p" data-forcar="${r.id}" title="Registrar agora no Dashy">${icone('enviar', 'p')} Forçar envio</button>` : ''}</td>
          </tr>`)}</tbody></table></div>` : vazio({ aguardando: 'Nada aguardando envio', erro: 'Nenhum registro com erro', importado: 'Nenhum registro só importado', ok: 'Nenhum registro conferido ainda' }[estado.esteira], 'Cada tabulação da Discadora entra aqui e vai para o Dashy.')}</div></section>`);
    }

    // ----- Navegação e ações -----
    const RENDER = { conexao: renderConexao, painel: renderPainel, registros: renderRegistros, esteira: renderEsteira };
    async function render() {
      geracao += 1;
      try {
        await RENDER[estado.aba]();
      } catch (e) {
        montar(conteudo, aviso(e.message, 'critico'));
      }
    }

    async function lerAgora() {
      lendo = 0;
      render();
      await atualizarLeitura(ctx, {
        aoProgresso: (n) => {
          lendo = n;
          if (estado.aba === 'conexao') render();
        },
      });
      lendo = null;
      render();
    }

    let atraso = null;
    raiz.addEventListener('input', (e) => {
      const campo = e.target.dataset.p;
      if (!campo || !['nome', 'telefone', 'vmin', 'vmax'].includes(campo)) return;
      estado.painel[campo] = e.target.value.trim();
      estado.painel.pagina = 0;
      clearTimeout(atraso);
      atraso = setTimeout(() => carregarPainel(), 350);
    });
    raiz.addEventListener('change', (e) => {
      if (e.target.matches('[data-alvo]')) {
        estado.alvo = e.target.value;
        estado.painel.pagina = 0;
        render();
        return;
      }
      const campo = e.target.dataset.p;
      if (campo && ['etapa', 'origem', 'ordem'].includes(campo)) {
        estado.painel[campo] = e.target.value;
        estado.painel.pagina = 0;
        carregarPainel();
      }
    });
    raiz.addEventListener('submit', (e) => {
      if (e.target.matches('[data-form="relatorio"]')) { e.preventDefault(); extrairRelatorio(e.target); }
    });
    raiz.addEventListener('click', async (e) => {
      const aba = e.target.closest('[data-aba]');
      if (aba) {
        estado.aba = aba.dataset.aba;
        raiz.querySelectorAll('[data-aba]').forEach((b) => { b.classList.toggle('ativa', b === aba); b.setAttribute('aria-selected', String(b === aba)); });
        render();
        return;
      }
      const seg = e.target.closest('[data-segmentado="esteira"] button');
      if (seg) { estado.esteira = seg.dataset.valor; render(); return; }
      const pag = e.target.closest('[data-pagina]');
      if (pag) { estado.painel.pagina = Math.max(0, estado.painel.pagina + Number(pag.dataset.pagina)); carregarPainel(); return; }
      const forcar = e.target.closest('[data-forcar]');
      if (forcar) {
        forcar.disabled = true;
        montar(forcar, html`${icone('atualizar', 'p')} Enviando…`);
        try {
          const r = await ctx.api.dashy({ acao: 'enviar', registroId: forcar.dataset.forcar });
          if (r.jaRegistrado) toast('Este registro já estava no Dashy.', 'info');
          else if (r.ok) toast('Registrado no Dashy e conferido.', 'bom');
          else if (r.importado) toast('Enviado ao Dashy (a conferência ainda não encontrou a atividade).', 'atencao');
          else toast('Não foi possível registrar: veja o motivo na Esteira.', 'critico', 6000);
        } catch (err) {
          toast(err.message, 'critico', 7000);
        }
        render();
        return;
      }
      const b = e.target.closest('button[data-acao]');
      if (!b) return;
      if (b.dataset.acao === 'conectar') { await abrirConexaoDashy(ctx, await d.conexao(eu).catch(() => null)); render(); }
      if (b.dataset.acao === 'desconectar' && await desconectarDashy(ctx)) render();
      if (b.dataset.acao === 'ler') lerAgora();
      if (b.dataset.acao === 'enviar-fila') {
        b.disabled = true;
        montar(b, html`${icone('atualizar', 'p')} Enviando…`);
        try {
          const r = await ctx.api.dashy({ acao: 'enviar_fila' });
          const feitos = r.ok + r.importado;
          toast(`${numero(feitos)} registro(s) enviado(s) ao Dashy${r.erro ? `, ${numero(r.erro)} com erro` : ''}${r.restantes ? ` · ${numero(r.restantes)} ainda na fila (clique de novo)` : ''}.`, r.erro ? 'atencao' : 'bom', 6000);
        } catch (err) {
          toast(err.message, 'critico', 7000);
        }
        render();
      }
    });

    const aoMudar = () => { if (estado.aba === 'conexao' || estado.aba === 'painel') render(); };
    window.addEventListener('dashy:mudou', aoMudar);
    // Esteira e log mudam sozinhos (envio automático, leituras em segundo plano).
    const timer = setInterval(() => {
      if (document.hidden || lendo !== null) return;
      if (estado.aba === 'conexao' || estado.aba === 'esteira') render();
    }, 30_000);
    await render();
    return {
      destruir() {
        clearInterval(timer);
        clearTimeout(atraso);
        window.removeEventListener('dashy:mudou', aoMudar);
      },
    };
  },
};

// ---------------- Sino de alerta (topo) e leitura em segundo plano ----------------

export function montarAlertaDashy(ctx) {
  const el = document.getElementById('alerta-dashy');
  if (!el || !ctx.producao || !ctx.sb) return;
  let lendo = false;
  async function conferir() {
    let con;
    try { con = await dados(ctx).conexao(ctx.usuario.id); } catch { return; }
    const s = situacao(con);
    el.hidden = !s.alerta;
    el.classList.toggle('critico', con?.status === 'reconectar');
    el.title = s.texto;
    el.setAttribute('aria-label', `Dashy: ${s.texto}`);
    // Leitura oculta: com a Discadora aberta, relê o Dashy quando passa de 3 h.
    const livre = !con?.trava_ate || ms(con.trava_ate) < Date.now();
    if (con?.status === 'conectado' && livre && !lendo && (!con.ultima_leitura_em || Date.now() - ms(con.ultima_leitura_em) > RELER_NO_NAVEGADOR_MS)) {
      lendo = true;
      lerAteConcluir(ctx, { automatico: true }).catch(() => {}).finally(() => { lendo = false; avisarMudanca(); });
    }
  }
  el.addEventListener('click', () => ctx.navegar('dashy'));
  window.addEventListener('dashy:mudou', conferir);
  setInterval(conferir, 5 * 60_000);
  conferir();
}
