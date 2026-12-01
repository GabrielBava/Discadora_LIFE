// Conexão com a aba do Dashy (usada pelo painel lateral e pela ponte em segundo plano).
// O trabalho na tela do Dashy é feito pelo dashy.js, que roda dentro da aba.

const ABA_DASHY = /^https:\/\/([^/]+\.)?dashycrm\.com\.br\//;

// A aba do Dashy: de preferência a que está na frente da janela em uso
async function acharAbaDashy() {
  const abas = await chrome.tabs.query({ url: 'https://*.dashycrm.com.br/*' });
  if (!abas.length) return null;
  let janela = null;
  try { janela = await chrome.windows.getLastFocused(); } catch { /* sem janela em foco */ }
  return abas.find((a) => a.active && a.windowId === janela?.id) || abas.find((a) => a.active) || abas[0];
}

// O Chrome "congela" abas em segundo plano (animações e relógios param), e a tela do Dashy
// não responde direito assim. Enquanto a Discadora trabalha, a aba do Dashy fica na frente;
// depois, volta a aba (e a janela) que estavam antes.
async function comAbaNaFrente(aba, acao) {
  let antes = null;
  let janelaAntes = null;
  let janela = null;
  try {
    [antes] = await chrome.tabs.query({ active: true, windowId: aba.windowId });
    janelaAntes = await chrome.windows.getLastFocused().catch(() => null);
    janela = await chrome.windows.get(aba.windowId).catch(() => null);
    if (janela?.state === 'minimized') await chrome.windows.update(aba.windowId, { state: 'normal' });
    if (antes?.id !== aba.id) await chrome.tabs.update(aba.id, { active: true });
    if (janela && !janela.focused) await chrome.windows.update(aba.windowId, { focused: true });
    await new Promise((r) => setTimeout(r, 400)); // a aba "acorda"
  } catch { /* segue mesmo assim */ }
  try {
    return await acao();
  } finally {
    try {
      if (antes && antes.id !== aba.id) await chrome.tabs.update(antes.id, { active: true });
      if (janelaAntes && janelaAntes.id !== aba.windowId) await chrome.windows.update(janelaAntes.id, { focused: true });
      if (janela?.state === 'minimized') await chrome.windows.update(aba.windowId, { state: 'minimized' });
    } catch { /* a aba anterior pode ter sido fechada */ }
  }
}

let conversaDashy = null; // conversa em andamento (para poder parar a leitura do pipeline)

// Conversa com o dashy.js na aba. Se a aba foi aberta antes da extensão, injeta o script.
function conversarComDashy(aba, mensagem, aoProgresso) {
  return comAbaNaFrente(aba, () => new Promise((ok, falha) => {
    const tentar = (jaInjetou) => {
      const porta = chrome.tabs.connect(aba.id, { name: 'discadora-dashy' });
      let terminou = false;
      conversaDashy = porta;
      porta.onMessage.addListener((m) => {
        if (m.tipo === 'progresso') aoProgresso?.(m);
        if (m.tipo !== 'fim') return;
        terminou = true;
        conversaDashy = null;
        porta.disconnect();
        ok(m);
      });
      porta.onDisconnect.addListener(async () => {
        if (terminou) return;
        conversaDashy = null;
        const erro = chrome.runtime.lastError?.message || '';
        if (!jaInjetou && /receiving end|could not establish/i.test(erro)) {
          try {
            await chrome.scripting.executeScript({ target: { tabId: aba.id }, files: ['dashy.js'] });
            tentar(true);
            return;
          } catch { /* cai no erro abaixo */ }
        }
        falha(new Error('A aba do Dashy não respondeu. Recarregue o Dashy (F5) e tente de novo.'));
      });
      porta.postMessage(mensagem);
    };
    tentar(false);
  }));
}
