// Segundo plano da extensão Discadora LIFE.
// 1) Clicar no ícone abre o painel lateral.
// 2) Ponte com a Planilha Google: a cada 30 s, busca os pedidos (atividades; tarefas e notas das
//    versões antigas) da aba "Fila Dashy" (pelo link /exec da Discadora do Google, com a conta
//    Google deste Chrome), registra cada um na aba do Dashy e devolve o resultado para a planilha.

importScripts('dashy-conexao.js');

chrome.sidePanel
  .setPanelBehavior({ openPanelOnActionClick: true })
  .catch((erro) => console.error(erro));

const ALARME = 'ponte-dashy';
const TITULO_TAREFA = 'Ligação - Nova Tentativa';
// Link de app da Web do Apps Script (conta pessoal, /u/N/ ou conta de empresa /a/macros/dominio/)
const LINK_DISCADORA = /^https:\/\/script\.google\.com\/(a\/macros\/[^/]+|macros(\/u\/\d+)?)\/s\/[\w-]+\/exec$/;

chrome.alarms.get(ALARME, (alarme) => {
  if (!alarme) chrome.alarms.create(ALARME, { periodInMinutes: 0.5 });
});
chrome.alarms.onAlarm.addListener((alarme) => {
  if (alarme.name === ALARME) verificarPonte();
});

chrome.runtime.onMessage.addListener((msg, _remetente, responder) => {
  if (msg?.tipo === 'ponte:url') {
    guardarLinkDaPonte(msg.url).then(responder);
    return true;
  }
  if (msg?.tipo === 'ponte:agora') {
    ponteDesligadaAte = 0;
    verificarPonte().then(responder);
    return true;
  }
  return false;
});

// Chama a Discadora do Google (?acao=...). A resposta vem em JSON; se vier uma página
// (ex.: tela de login), a conta Google deste Chrome não é a dona da planilha.
async function chamarPlanilha(link, parametros) {
  const url = `${link}${link.includes('?') ? '&' : '?'}${new URLSearchParams(parametros)}`;
  const resposta = await fetch(url, { credentials: 'include', redirect: 'follow', cache: 'no-store' });
  const texto = await resposta.text();
  try {
    return JSON.parse(texto);
  } catch {
    throw new Error('não consegui acessar a Discadora do Google. Este Chrome precisa estar logado na conta Google dona da planilha.');
  }
}

// Link capturado quando o usuário abre a Discadora do Google neste Chrome (ponte-captura.js)
async function guardarLinkDaPonte(url) {
  const link = String(url || '').replace(/[?#].*$/, '');
  if (!LINK_DISCADORA.test(link)) return { ok: false };
  const { config = {} } = await chrome.storage.local.get('config');
  if (config.ponteUrl === link) return { ok: true, igual: true };
  try {
    const r = await chamarPlanilha(link, { acao: 'ping' });
    if (!r?.discadora) return { ok: false };
  } catch {
    return { ok: false };
  }
  await chrome.storage.local.set({ config: { ...config, ponteUrl: link } });
  verificarPonte();
  return { ok: true };
}

let verificando = false;
let ponteDesligadaAte = 0; // ponte desligada na planilha: consulta menos (a cada 5 min)

async function verificarPonte() {
  if (verificando) return { ok: false, motivo: 'ocupada' };
  if (Date.now() < ponteDesligadaAte) return { ok: false, motivo: 'ponte desligada na planilha' };
  verificando = true;
  const hoje = new Date().toDateString();
  const { config = {}, ponteStatus = {} } = await chrome.storage.local.get(['config', 'ponteStatus']);
  const status = { quando: Date.now(), dia: hoje, feitas: ponteStatus.dia === hoje ? ponteStatus.feitas || 0 : 0, mensagem: '' };
  try {
    if (!config.ponteUrl) return { ok: false, motivo: 'sem link' };
    const aba = await acharAbaDashy();
    if (!aba) {
      // Sem o Dashy aberto, não pega os pedidos (ficam na fila); só avisa a planilha
      await chamarPlanilha(config.ponteUrl, { acao: 'fila', max: 0, semDashy: 1 });
      status.mensagem = 'abra o Dashy neste Chrome para registrar os pedidos';
      return { ok: false, motivo: 'sem aba do Dashy' };
    }
    const r = await chamarPlanilha(config.ponteUrl, { acao: 'fila', max: 5 });
    if (!r.ok) throw new Error(r.erro || 'a Discadora do Google recusou o pedido.');
    ponteDesligadaAte = r.ativa === false && !r.tarefas.length ? Date.now() + 5 * 60000 : 0;
    if (r.ativa === false && !r.tarefas.length) {
      status.mensagem = 'ponte desligada na Discadora do Google';
      return { ok: true, tarefas: 0 };
    }
    if (!r.tarefas.length) {
      status.mensagem = 'nenhum pedido na fila';
      return { ok: true, tarefas: 0 };
    }
    let feitas = 0;
    for (const t of r.tarefas) {
      let resultado;
      const lead = { nome: t.nome, telefone: t.telefone, numero: t.numero };
      try {
        resultado = await conversarComDashy(aba, t.tipo === 'atividade'
          ? { tipo: 'criarAtividade', titulo: t.titulo, detalhes: t.texto, canal: t.canal, proxima: t.proxima, lead }
          : t.tipo === 'nota'
            ? { tipo: 'criarNota', titulo: t.titulo, texto: t.texto, lead, xp: config.dashyXpNota || {} }
            : { tipo: 'criarTarefa', titulo: t.titulo || TITULO_TAREFA, lead, quando: t.quando });
      } catch (erro) {
        resultado = { ok: false, erro: erro.message };
      }
      const oQue = t.tipo === 'nota' ? 'nota' : t.tipo === 'atividade' ? 'atividade' : 'tarefa';
      const msg = resultado.ok
        ? (resultado.confirmado ? `${oQue} criada no Dashy` : `${oQue} criada no Dashy (sem confirmação na tela)`)
        : `${resultado.erro}${resultado.passo ? ` (passo: ${resultado.passo})` : ''}`;
      await chamarPlanilha(config.ponteUrl, { acao: 'concluir', id: t.id, ok: resultado.ok ? 1 : 0, msg });
      if (resultado.ok) feitas++;
      else status.mensagem = `erro: ${msg}`;
    }
    status.feitas += feitas;
    if (!status.mensagem) status.mensagem = `${feitas} registrado(s) agora`;
    return { ok: true, tarefas: r.tarefas.length, feitas };
  } catch (erro) {
    status.mensagem = erro.message;
    return { ok: false, motivo: erro.message };
  } finally {
    if (config.ponteUrl) await chrome.storage.local.set({ ponteStatus: status });
    verificando = false;
  }
}
