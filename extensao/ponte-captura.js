// Roda na página da Discadora do Google (app da Web do Apps Script). Só avisa a extensão
// qual é o link (/exec), para a ponte com o Dashy se configurar sozinha.
// A extensão confere o link (?acao=ping) antes de guardar.
if (window === window.top && /\/exec$/.test(location.pathname)) {
  chrome.runtime.sendMessage({ tipo: 'ponte:url', url: location.origin + location.pathname }).catch(() => {});
}
