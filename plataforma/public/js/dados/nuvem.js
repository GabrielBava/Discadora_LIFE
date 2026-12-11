// Conexão do navegador com o Supabase (modo produção): carrega a biblioteca
// oficial (js/vendor/supabase.js, só neste modo), cria o cliente com a chave
// PÚBLICA e traduz os erros para mensagens da tela.
// A segurança vem da RLS do banco: o navegador só lê o que a política deixa e
// escreve por RPC; o resto passa pelas rotas /api (que usam a chave secreta).

let carregamento = null;

function carregarBiblioteca() {
  if (window.supabase?.createClient) return Promise.resolve(window.supabase);
  if (!carregamento) {
    carregamento = new Promise((ok, erro) => {
      const s = document.createElement('script');
      s.src = new URL('../vendor/supabase.js', import.meta.url).href;
      s.async = true;
      s.onload = () => (window.supabase?.createClient ? ok(window.supabase) : erro(new Error('Biblioteca do Supabase inválida.')));
      s.onerror = () => erro(new Error('Não foi possível carregar a biblioteca do Supabase.'));
      document.head.appendChild(s);
    });
  }
  return carregamento;
}

export async function conectarSupabase({ supabaseUrl, supabaseKey }) {
  const lib = await carregarBiblioteca();
  return lib.createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'dpl-auth' },
    realtime: { params: { eventsPerSecond: 20 } },
  });
}

export class ErroNuvem extends Error {
  constructor(mensagem, { codigo = null, status = null } = {}) {
    super(mensagem);
    this.name = 'ErroNuvem';
    this.codigo = codigo;
    this.status = status;
  }
}

// Erro do PostgREST/RPC -> mensagem para a tela.
export function erroAmigavel(erro) {
  if (!erro) return new ErroNuvem('Erro desconhecido.');
  if (erro instanceof ErroNuvem) return erro;
  const msg = String(erro.message || erro.msg || erro.error_description || '');
  const codigo = erro.code || null;
  if (/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(msg)) {
    return new ErroNuvem('Sem conexão com o servidor. Confira a internet e tente de novo.', { codigo: 'rede' });
  }
  if (codigo === '42501' || /permission denied|acesso negado|row-level security/i.test(msg)) {
    return new ErroNuvem(msg && !/permission denied|row-level/i.test(msg) ? primeiraMaiuscula(msg) : 'Acesso negado.', { codigo: '42501' });
  }
  if (codigo === 'PGRST301' || /JWT expired|invalid jwt/i.test(msg)) {
    return new ErroNuvem('Sua sessão expirou. Entre de novo.', { codigo: 'sessao' });
  }
  if (codigo === '23505') return new ErroNuvem(msg.includes('duplicate key') ? 'Registro repetido.' : primeiraMaiuscula(msg), { codigo });
  if (codigo === 'P0002' || codigo === '22023' || codigo === 'P0001') return new ErroNuvem(primeiraMaiuscula(msg), { codigo });
  return new ErroNuvem(primeiraMaiuscula(msg) || 'Erro no servidor.', { codigo });
}

const primeiraMaiuscula = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);

// select paginado (o Supabase devolve no máximo 1000 linhas por pedido).
export async function lerTudo(montarConsulta, { tamanho = 1000, maximo = 50000 } = {}) {
  const linhas = [];
  for (let de = 0; de < maximo; de += tamanho) {
    const { data, error } = await montarConsulta().range(de, de + tamanho - 1);
    if (error) throw erroAmigavel(error);
    linhas.push(...(data || []));
    if (!data || data.length < tamanho) return linhas;
  }
  console.warn(`[dados] leitura parou no limite de ${maximo} linhas.`);
  return linhas;
}

export async function chamarRpc(sb, nome, args = {}) {
  const { data, error } = await sb.rpc(nome, args);
  if (error) throw erroAmigavel(error);
  return data;
}

// Rotas /api da Vercel com o JWT do usuário (o token Api4Com fica no servidor).
export class ErroApi extends Error {
  constructor(status, dados = {}) {
    super(dados.erro || `Erro ${status} no servidor.`);
    this.name = 'ErroApi';
    this.status = status;
    this.codigo = dados.codigo || null;
    this.acao = dados.acao || null;
    this.api4com = dados.api4com ?? null;
    this.resetSeg = Number(dados.reset_seg) || null;
    this.dados = dados;
  }
}

export function criarClienteApi({ obterJwt, base = 'api' }) {
  async function chamar(rota, corpo) {
    let resposta;
    try {
      resposta = await fetch(`${base}/${rota}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await obterJwt()}` },
        body: JSON.stringify(corpo || {}),
        cache: 'no-store',
      });
    } catch {
      throw new ErroApi(0, { erro: 'Sem conexão com o servidor. Confira a internet e tente de novo.', codigo: 'rede' });
    }
    const dados = await resposta.json().catch(() => ({}));
    if (!resposta.ok) {
      if (!dados.reset_seg && resposta.headers.get('RateLimit-Reset')) dados.reset_seg = Number(resposta.headers.get('RateLimit-Reset'));
      throw new ErroApi(resposta.status, dados);
    }
    return dados;
  }
  return {
    telefonia: (corpo) => chamar('telefonia', corpo),
    usuarios: (corpo) => chamar('usuarios', corpo),
    dashy: (corpo) => chamar('dashy', corpo),
  };
}
