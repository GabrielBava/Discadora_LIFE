// Health check do posto (no login e a cada Play): token Api4Com, webphone e áudio.
// Token, ramal e webhook são conferidos no servidor (produção: /api/telefonia,
// ação "saude"). O áudio é conferido de verdade no navegador (getUserMedia) ou
// fica com a extensão Webphone da Api4Com.

export const ITENS_SAUDE = [
  { codigo: 'token', rotulo: 'Token Api4Com' },
  { codigo: 'webphone', rotulo: 'Webphone' },
  { codigo: 'audio', rotulo: 'Áudio (microfone)' },
];

export async function verificarAudio(modo = 'real') {
  if (modo === 'ok') return { ok: true, detalhe: 'Simulado: microfone e saída de áudio OK.' };
  if (modo === 'falha') return { ok: false, detalhe: 'Simulado: o navegador bloqueou o microfone.' };
  if (!window.isSecureContext) return { ok: false, detalhe: 'O microfone só funciona em HTTPS (ou em localhost).' };
  if (!navigator.mediaDevices?.getUserMedia) return { ok: false, detalhe: 'Este navegador não tem suporte a áudio WebRTC.' };
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const faixa = stream.getAudioTracks()[0];
    const nome = faixa?.label || 'microfone padrão';
    stream.getTracks().forEach((t) => t.stop());
    const dispositivos = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    const saidas = dispositivos.filter((d) => d.kind === 'audiooutput').length;
    return { ok: true, detalhe: `Microfone: ${nome}${saidas ? ` · ${saidas} saída(s) de áudio` : ''}.` };
  } catch (e) {
    const motivos = {
      NotAllowedError: 'Permissão do microfone negada. Libere no cadeado da barra de endereço e tente de novo.',
      NotFoundError: 'Nenhum microfone encontrado. Conecte o headset.',
      NotReadableError: 'O microfone está em uso por outro programa.',
    };
    return { ok: false, detalhe: motivos[e.name] || 'Não foi possível acessar o microfone.' };
  }
}

// aoItem(codigo, { estado: 'verificando' | 'ok' | 'falha', detalhe })
export async function verificarPosto({ usuario, telefonia, modoAudio, aoItem = () => {} }) {
  const resultado = {};
  const marcar = (codigo, valor) => {
    resultado[codigo] = valor;
    aoItem(codigo, valor);
  };

  marcar('token', { estado: 'verificando', detalhe: 'Consultando o servidor…' });
  const token = await telefonia.verificarToken(usuario);
  marcar('token', { estado: token.ok ? 'ok' : 'falha', detalhe: token.detalhe, semToken: Boolean(token.semToken) });

  const extensao = usuario.modo_webphone === 'extensao' || Boolean(telefonia.soExtensao);
  marcar('webphone', { estado: 'verificando', detalhe: extensao ? 'Conferindo a extensão Webphone Api4Com…' : 'Registrando o ramal…' });
  const webphone = extensao ? await telefonia.verificarExtensao(usuario) : await telefonia.registrarWebphone(usuario);
  marcar('webphone', { estado: webphone.ok ? 'ok' : 'falha', detalhe: webphone.detalhe, podeUsarExtensao: !extensao && !webphone.ok });

  if (extensao) {
    marcar('audio', { estado: 'ok', detalhe: 'O áudio fica com a extensão Webphone Api4Com.' });
  } else {
    marcar('audio', { estado: 'verificando', detalhe: 'Pedindo acesso ao microfone…' });
    const audio = await verificarAudio(modoAudio);
    marcar('audio', { estado: audio.ok ? 'ok' : 'falha', detalhe: audio.detalhe });
  }

  return { ok: Object.values(resultado).every((r) => r.estado === 'ok'), itens: resultado };
}
