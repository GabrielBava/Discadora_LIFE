// Webphone interno (modo produção): conecta o ramal Api4Com do próprio usuário
// por SIP sobre WebSocket (biblioteca JsSIP), como a "Integração com Webphone
// próprio" da Api4Com. A Discadora pede a ligação pela API (POST /calls); a
// Api4Com liga primeiro para o ramal, com o cabeçalho X-Api4comintegratedcall:
// true, e o webphone atende sozinho. Depois a Api4Com liga para o lead.
//
// A senha SIP vem do servidor (/api/telefonia, ação "webphone") só para o dono
// do ramal, é usada para registrar e não fica guardada em lugar nenhum.
// Um ramal = um webphone: a sessão única da Discadora já impede duas abas.

import { emissor } from '../util.js';

const CHAVE_INSTANCIA = 'dpl:webphone-instancia';
const TEMPO_REGISTRO = 15000;
const ICE = [{ urls: 'stun:stun.l.google.com:19302' }];

let bibliotecaSip = null;
async function carregarJsSIP() {
  if (!bibliotecaSip) bibliotecaSip = (await import('../vendor/jssip.js')).default;
  return bibliotecaSip;
}

function idDaInstancia() {
  try {
    let id = localStorage.getItem(CHAVE_INSTANCIA);
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem(CHAVE_INSTANCIA, id);
    }
    return id;
  } catch {
    return crypto.randomUUID();
  }
}

const MOTIVOS = {
  'Authentication Error': 'A Api4Com recusou a senha do ramal. Clique em “Reconectar” (a senha é buscada de novo).',
  'Connection Error': 'Não foi possível conectar ao servidor de voz da Api4Com. Confira a internet ou a rede da empresa (porta 6443).',
  'Request Timeout': 'O servidor de voz da Api4Com não respondeu. Tente de novo.',
  'Forbidden': 'A Api4Com bloqueou o registro deste ramal.',
  'Not Found': 'Ramal não encontrado na Api4Com. Clique em “Reconectar”.',
  'Busy': 'Ocupado.',
  'Rejected': 'Recusada.',
  'Canceled': 'Cancelada.',
  'No Answer': 'Sem resposta.',
  'Unavailable': 'Indisponível.',
  'User Denied Media Access': 'O navegador bloqueou o microfone. Libere no cadeado da barra de endereço.',
  'WebRTC Error': 'Erro de áudio (WebRTC) no navegador.',
  'SIP Failure Code': 'A Api4Com recusou a ligação.',
};
const motivo = (causa) => MOTIVOS[causa] || (causa ? `Falha: ${causa}.` : 'Falha desconhecida.');

// Número legível a partir do lado remoto da sessão SIP.
function identidade(sessao) {
  const r = sessao?.remote_identity;
  return { numero: String(r?.uri?.user || ''), nome: String(r?.display_name || '').trim() };
}

export function criarWebphone({ api }) {
  const eventos = emissor();
  let ua = null;
  let parando = false;
  let estado = 'desligado'; // desligado | conectando | online | erro
  let detalhe = 'Webphone desligado.';
  let ramal = null;
  let dominio = null;
  let conexao = null; // promessa do conectar() em andamento
  let chamada = null; // { sessao, direcao, integrada, atendida, inicio, mudo, espera, numero, nome, fim }
  let audio = null;
  let volume = 1;

  const retrato = () => ({
    estado, detalhe, ramal, volume,
    chamada: chamada && {
      direcao: chamada.direcao,
      integrada: chamada.integrada,
      tocando: !chamada.atendida && chamada.direcao === 'entrada' && !chamada.integrada,
      atendida: chamada.atendida,
      inicio: chamada.inicio,
      mudo: chamada.mudo,
      espera: chamada.espera,
      numero: chamada.numero,
      nome: chamada.nome,
    },
  });
  const avisar = () => eventos.emit('mudou', retrato());
  function mudar(novo, texto) {
    estado = novo;
    detalhe = texto;
    avisar();
  }

  function saidaDeAudio() {
    if (!audio) {
      audio = document.createElement('audio');
      audio.id = 'webphone-audio';
      audio.autoplay = true;
      audio.hidden = true;
      document.body.appendChild(audio);
    }
    audio.volume = volume;
    return audio;
  }

  function ligarAudio(pc) {
    if (!pc) return;
    pc.addEventListener('track', (ev) => {
      const fluxo = ev.streams?.[0] || new MediaStream([ev.track]);
      const a = saidaDeAudio();
      if (a.srcObject !== fluxo) a.srcObject = fluxo;
      a.play?.().catch(() => {});
    });
  }

  // Espera curta pelos candidatos ICE: o primeiro srflx (ou 1 s) já basta.
  function iceRapido(sessao) {
    let timer = null;
    sessao.on('icecandidate', (e) => {
      if (e.candidate?.type === 'srflx') {
        clearTimeout(timer);
        e.ready();
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => e.ready(), 1000);
    });
  }

  const opcoesAtender = () => ({ mediaConstraints: { audio: true, video: false }, pcConfig: { iceServers: ICE } });

  function novaSessao({ session: sessao, originator, request }) {
    if (originator !== 'remote') return; // a Discadora não faz INVITE: liga pela API
    if (chamada) {
      sessao.terminate({ status_code: 486, reason_phrase: 'Busy Here' }); // uma ligação por vez
      return;
    }
    const integrada = String(request?.getHeader?.('X-Api4comintegratedcall') || '').toLowerCase() === 'true';
    chamada = { sessao, direcao: 'entrada', integrada, atendida: false, inicio: null, mudo: false, espera: false, ...identidade(sessao) };
    iceRapido(sessao);
    sessao.on('peerconnection', (e) => ligarAudio(e.peerconnection));
    sessao.on('accepted', () => {
      if (chamada?.sessao !== sessao) return;
      chamada.atendida = true;
      chamada.inicio = Date.now();
      ligarAudio(sessao.connection);
      avisar();
    });
    sessao.on('hold', () => { if (chamada?.sessao === sessao) { chamada.espera = true; avisar(); } });
    sessao.on('unhold', () => { if (chamada?.sessao === sessao) { chamada.espera = false; avisar(); } });
    sessao.on('muted', () => { if (chamada?.sessao === sessao) { chamada.mudo = true; avisar(); } });
    sessao.on('unmuted', () => { if (chamada?.sessao === sessao) { chamada.mudo = false; avisar(); } });
    const fim = (e) => {
      if (chamada?.sessao !== sessao) return;
      chamada = null;
      if (audio) audio.srcObject = null;
      eventos.emit('fim', { causa: e?.cause || null, texto: e?.cause ? motivo(e.cause) : null });
      avisar();
    };
    sessao.on('ended', fim);
    sessao.on('failed', fim);
    avisar();
    if (integrada) {
      try {
        sessao.answer(opcoesAtender()); // ligação pedida pela Discadora: atende sozinho
      } catch (e) {
        console.error('[webphone] não atendeu', e);
      }
    } else {
      eventos.emit('tocando', retrato().chamada);
    }
  }

  function ligarEventos(agente) {
    agente.on('registered', () => {
      if (agente !== ua) return;
      mudar('online', `Ramal ${ramal} online no webphone da Discadora.`);
    });
    agente.on('unregistered', () => {
      if (agente !== ua || parando) return;
      mudar('desligado', 'Ramal desconectado.');
    });
    agente.on('registrationFailed', (e) => {
      if (agente !== ua) return;
      mudar('erro', motivo(e?.cause));
    });
    agente.on('disconnected', () => {
      if (agente !== ua || parando || estado === 'erro') return;
      mudar('conectando', 'Sem conexão com a Api4Com. Reconectando…');
    });
    agente.on('newRTCSession', novaSessao);
  }

  function parar(silencioso = false) {
    const antigo = ua;
    ua = null;
    if (antigo) {
      parando = true;
      try { chamada?.sessao?.terminate(); } catch { /* já encerrada */ }
      try { antigo.stop(); } catch { /* já parado */ }
      parando = false;
    }
    chamada = null;
    if (audio) audio.srcObject = null;
    if (!silencioso) mudar('desligado', 'Webphone desligado.');
  }

  async function conectar() {
    if (ua && estado === 'online' && ua.isRegistered()) return { ok: true, detalhe };
    if (conexao) return conexao;
    conexao = (async () => {
      mudar('conectando', 'Conectando o ramal…');
      try {
        const JsSIP = await carregarJsSIP();
        const c = await api.telefonia({ acao: 'webphone' }); // { ramal, dominio, senha, servidor }
        parar(true);
        ramal = c.ramal;
        dominio = c.dominio;
        const agente = new JsSIP.UA({
          sockets: [new JsSIP.WebSocketInterface(c.servidor)],
          uri: `sip:${c.ramal}@${c.dominio}`,
          authorization_user: c.ramal,
          password: c.senha,
          realm: c.dominio,
          register: true,
          register_expires: 600,
          session_timers: false,
          no_answer_timeout: 30,
          user_agent: 'discadora-life-webphone',
          instance_id: idDaInstancia(),
          connection_recovery_min_interval: 2,
          connection_recovery_max_interval: 30,
        });
        c.senha = null;
        ua = agente;
        ligarEventos(agente);
        const r = await new Promise((ok) => {
          const timer = setTimeout(() => ok({ ok: false, detalhe: 'O ramal não registrou a tempo. Confira a internet e clique em “Reconectar”.' }), TEMPO_REGISTRO);
          agente.once('registered', () => { clearTimeout(timer); ok({ ok: true, detalhe: `Ramal ${c.ramal} online no webphone da Discadora.` }); });
          agente.once('registrationFailed', (e) => { clearTimeout(timer); ok({ ok: false, detalhe: motivo(e?.cause) }); });
          agente.start();
        });
        if (!r.ok) {
          if (ua === agente) parar(true);
          mudar('erro', r.detalhe);
        }
        return r;
      } catch (e) {
        mudar('erro', e.message || 'Não foi possível conectar o webphone.');
        return { ok: false, detalhe: detalhe };
      } finally {
        conexao = null;
      }
    })();
    return conexao;
  }

  const sessaoAtual = () => chamada?.sessao || null;

  window.addEventListener('pagehide', () => parar(true));

  return {
    conectar,
    parar,
    retrato,
    aoMudar: (fn) => eventos.on('mudou', fn),
    aoTocar: (fn) => eventos.on('tocando', fn),
    aoFim: (fn) => eventos.on('fim', fn),
    emChamada: () => Boolean(chamada),
    atender() {
      const s = sessaoAtual();
      if (s && !chamada.atendida) s.answer(opcoesAtender());
    },
    desligar() {
      const s = sessaoAtual();
      if (s) s.terminate();
    },
    mutar(ligado) {
      const s = sessaoAtual();
      if (!s) return;
      if (ligado) s.mute({ audio: true });
      else s.unmute({ audio: true });
    },
    espera(ligado) {
      const s = sessaoAtual();
      if (!s || !chamada.atendida) return;
      if (ligado) s.hold();
      else s.unhold();
    },
    // DTMF dentro do áudio (RFC 2833) quando a central negociou; senão, SIP INFO.
    teclar(digito) {
      const s = sessaoAtual();
      if (!s || !chamada.atendida || !/^[0-9*#]$/.test(digito)) return;
      const remetente = s.connection?.getSenders?.().find((x) => x.track?.kind === 'audio');
      const rtp = Boolean(remetente?.dtmf?.canInsertDTMF);
      try {
        s.sendDTMF(digito, { transportType: rtp ? 'RFC2833' : 'INFO' });
      } catch (e) {
        console.warn('[webphone] DTMF não enviado', e);
      }
    },
    // Transferência cega para um ramal ou número (REFER).
    transferir(destino) {
      const s = sessaoAtual();
      const alvo = String(destino || '').replace(/[^0-9*#+]/g, '');
      if (!s || !chamada.atendida || !alvo) return false;
      s.refer(`sip:${alvo}@${dominio}`);
      return true;
    },
    definirVolume(v) {
      volume = Math.max(0, Math.min(1, Number(v)));
      if (audio) audio.volume = volume;
      avisar();
    },
  };
}
