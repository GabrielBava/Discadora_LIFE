// Worker do heartbeat. O Chrome segura os timers de abas escondidas há mais de
// 5 minutos (um disparo por minuto), o que derrubaria a sessão por falta de
// sinal. Timers de worker não sofrem esse limite: o worker só avisa a página,
// que manda o heartbeat.
let timer = null;
self.onmessage = (e) => {
  clearInterval(timer);
  timer = null;
  const ms = Number(e.data?.intervaloMs) || 0;
  if (ms > 0) timer = setInterval(() => self.postMessage('pulso'), ms);
};
