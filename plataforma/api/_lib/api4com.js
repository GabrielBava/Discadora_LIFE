// Cliente da Api4Com (https://developers.api4com.com) usado só no backend.
// Cada usuário liga com o próprio token: ele vem cifrado do banco, é decifrado
// na hora e nunca sai do servidor (nem em log, nem em mensagem de erro).

export class ErroApi4com extends Error {
  constructor(status, mensagem, { codigo = null, resetSeg = null } = {}) {
    super(mensagem);
    this.name = 'ErroApi4com';
    this.status = status;       // 0 = sem resposta (rede ou tempo esgotado)
    this.codigo = codigo;
    this.resetSeg = resetSeg;   // cabeçalho RateLimit-Reset (429)
  }
}

export function criarApi4com({ base, token, fetchFn = globalThis.fetch }) {
  async function pedir(metodo, caminho, { corpo, timeoutMs = 15000, autorizacao = token } = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let resposta;
    try {
      resposta = await fetchFn(base + caminho, {
        method: metodo,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          ...(autorizacao ? { Authorization: autorizacao } : {}),
        },
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
        signal: ctrl.signal,
      });
    } catch (e) {
      const tempo = e?.name === 'AbortError';
      throw new ErroApi4com(0, tempo ? 'A Api4Com não respondeu a tempo.' : 'Sem conexão com a Api4Com.', { codigo: tempo ? 'tempo' : 'rede' });
    } finally {
      clearTimeout(timer);
    }
    const texto = await resposta.text().catch(() => '');
    let dados = null;
    try { dados = texto ? JSON.parse(texto) : null; } catch { dados = null; }
    if (!resposta.ok) {
      const erro = dados?.error || dados || {};
      throw new ErroApi4com(resposta.status, String(erro.message || `A Api4Com respondeu ${resposta.status}.`).slice(0, 300), {
        codigo: erro.errorCode || erro.code || null,
        resetSeg: Number(resposta.headers.get('ratelimit-reset')) || null,
      });
    }
    return dados;
  }

  const porGateway = (gateway) => `/integrations?${encodeURIComponent('filter[where][gateway]')}=${encodeURIComponent(gateway)}`;

  async function integracao(gateway) {
    const lista = await pedir('GET', porGateway(gateway));
    return Array.isArray(lista) && lista.length ? lista[0] : null;
  }

  return {
    // { uuid, name, email, role }
    eu: () => pedir('GET', '/users/me'),

    // Ramal do usuário (username da integração sippulse). null = ainda não vinculado.
    async ramal() {
      const lista = await pedir('GET', porGateway('sippulse'));
      const item = Array.isArray(lista) ? lista.find((i) => /^[0-9A-Za-z_.-]{1,32}$/.test(String(i?.metadata?.username || ''))) : null;
      return item ? { ramal: String(item.metadata.username), dominio: item.metadata.domain ? String(item.metadata.domain).slice(0, 120) : null } : null;
    },

    // Dados do ramal para o webphone interno (SIP sobre WebSocket). A senha SIP só
    // vai para o dono do ramal, na rota /api/telefonia (ação "webphone"); não é gravada.
    async credenciaisSip() {
      const lista = await pedir('GET', porGateway('sippulse'));
      const item = Array.isArray(lista) ? lista.find((i) => /^[0-9A-Za-z_.-]{1,32}$/.test(String(i?.metadata?.username || ''))) : null;
      if (!item) return null;
      const m = item.metadata || {};
      return { ramal: String(m.username), dominio: m.domain ? String(m.domain) : null, senha: m.password ? String(m.password) : null };
    },

    integracao,

    // Integração de Usuário (webhook): cria ou atualiza. Devolve o id da integração.
    async configurarWebhook(gateway, url) {
      const atual = await integracao(gateway);
      const corpo = {
        gateway,
        webhook: true,
        webhookConstraint: { metadata: { gateway } },
        metadata: { webhookUrl: url, webhookVersion: 'v1.8', webhookTypes: ['channel-answer', 'channel-hangup'] },
      };
      if (atual?.id !== undefined && atual?.id !== null) corpo.id = atual.id;
      const r = await pedir('PATCH', '/integrations', { corpo });
      return r?.id ?? atual?.id ?? null;
    },

    removerIntegracao: (id) => pedir('DELETE', `/integrations/${encodeURIComponent(id)}`),

    // POST /calls. A resposta 200 sai quando o Webphone do usuário atende (< 1 s).
    // Timeout abaixo do limite da função na Vercel (60 s).
    discar: ({ ramal, telefone, metadata, timeoutMs = 50000 }) =>
      pedir('POST', '/calls', { corpo: { extension: ramal, caller: ramal, called: telefone, metadata }, timeoutMs }),

    desligar: (id) => pedir('POST', `/calls/${encodeURIComponent(id)}/hangup`, { corpo: {} }),

    // GET /calls com filtro LoopBack ({ where, order, limit }). Registros em snake_case.
    async chamadas(filtro) {
      const r = await pedir('GET', `/calls?page=1&filter=${encodeURIComponent(JSON.stringify(filtro))}`);
      return Array.isArray(r?.data) ? r.data : Array.isArray(r) ? r : [];
    },
  };
}

// Token que nunca expira, a partir do e-mail e da senha do próprio usuário na
// Api4Com (login + POST /users/accessTokens com ttl -1). A senha não é guardada.
export async function gerarToken({ base, email, senha, fetchFn = globalThis.fetch }) {
  const pedir = async (caminho, corpo, autorizacao) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const r = await fetchFn(base + caminho, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(autorizacao ? { Authorization: autorizacao } : {}) },
        body: JSON.stringify(corpo),
        signal: ctrl.signal,
      });
      const dados = await r.json().catch(() => null);
      return { status: r.status, dados, resetSeg: Number(r.headers.get('ratelimit-reset')) || null };
    } catch {
      throw new ErroApi4com(0, 'Sem conexão com a Api4Com.', { codigo: 'rede' });
    } finally {
      clearTimeout(timer);
    }
  };
  const l = await pedir('/users/login', { email, password: senha });
  if (l.status === 429) throw new ErroApi4com(429, 'Muitas tentativas de login na Api4Com. Aguarde um minuto.', { resetSeg: l.resetSeg });
  if (l.status < 200 || l.status >= 300 || !l.dados?.id) {
    throw new ErroApi4com(401, 'A Api4Com recusou o e-mail ou a senha.', { codigo: 'login' });
  }
  const p = await pedir('/users/accessTokens', { ttl: -1 }, String(l.dados.id));
  if (p.status < 200 || p.status >= 300 || !p.dados?.id) {
    throw new ErroApi4com(502, 'A Api4Com aceitou o login, mas não criou o token permanente. Gere o token no portal (Tokens de acesso → Novo Token de Acesso → Nunca expira) e cole aqui.', { codigo: 'token' });
  }
  return String(p.dados.id);
}
