// Cliente mínimo do Supabase para o backend (REST/RPC do PostgREST e Auth).
// Chaves novas (sb_publishable_/sb_secret_) vão só no cabeçalho apikey; as
// legadas (JWT anon/service_role) vão também em Authorization: Bearer.

export class ErroSupabase extends Error {
  constructor(status, corpo) {
    super(String(corpo?.message || corpo?.msg || corpo?.error_description || corpo?.error || `Supabase respondeu ${status}`));
    this.name = 'ErroSupabase';
    this.status = status;
    this.codigo = corpo?.code || corpo?.error_code || null;
    this.corpo = corpo;
  }
}

function cabecalhosDaChave(chave) {
  const h = { apikey: chave };
  if (/^eyJ/.test(chave)) h.Authorization = `Bearer ${chave}`;
  return h;
}

export function criarSupabase(cfg, fetchFn = globalThis.fetch) {
  const servico = cabecalhosDaChave(cfg.chaveSecreta);

  async function pedir(caminho, { metodo = 'GET', corpo, cabecalhos = {}, base = servico, timeoutMs = 15000 } = {}) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    let resposta;
    try {
      resposta = await fetchFn(cfg.supabaseUrl + caminho, {
        method: metodo,
        headers: { ...base, Accept: 'application/json', 'Content-Type': 'application/json', ...cabecalhos },
        body: corpo === undefined ? undefined : JSON.stringify(corpo),
        signal: ctrl.signal,
      });
    } catch (e) {
      throw new ErroSupabase(0, { message: e.name === 'AbortError' ? 'Supabase não respondeu a tempo' : 'Sem conexão com o Supabase' });
    } finally {
      clearTimeout(timer);
    }
    const texto = await resposta.text();
    let dados = null;
    try { dados = texto ? JSON.parse(texto) : null; } catch { dados = { message: texto.slice(0, 200) }; }
    if (!resposta.ok) throw new ErroSupabase(resposta.status, dados);
    return dados;
  }

  const rest = (tabela, consulta = '') => `/rest/v1/${tabela}${consulta ? `?${consulta}` : ''}`;

  return {
    pedir,
    rpc: (nome, args = {}) => pedir(`/rest/v1/rpc/${nome}`, { metodo: 'POST', corpo: args }),
    ler: (tabela, consulta) => pedir(rest(tabela, consulta)),
    async lerUm(tabela, consulta) {
      const linhas = await pedir(rest(tabela, consulta));
      return Array.isArray(linhas) ? linhas[0] || null : null;
    },
    atualizar: (tabela, consulta, patch) => pedir(rest(tabela, consulta), { metodo: 'PATCH', corpo: patch, cabecalhos: { Prefer: 'return=representation' } }),
    inserir: (tabela, linhas, { conflito = null } = {}) => pedir(rest(tabela, conflito ? `on_conflict=${conflito}` : ''), {
      metodo: 'POST',
      corpo: linhas,
      cabecalhos: { Prefer: `return=representation${conflito ? ',resolution=merge-duplicates' : ''}` },
    }),
    admin: (caminho, opcoes = {}) => pedir(`/auth/v1/admin${caminho}`, opcoes),
    usuarioDoToken: (jwt) => pedir('/auth/v1/user', { base: { ...cabecalhosDaChave(cfg.chavePublica), Authorization: `Bearer ${jwt}` } }),
    saude: () => pedir('/auth/v1/health', { base: cabecalhosDaChave(cfg.chavePublica), timeoutMs: 8000 }),
  };
}
