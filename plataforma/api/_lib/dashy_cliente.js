// Acesso ao Dashy CRM pelo backend.
//
// O Dashy é um app que guarda os dados num Supabase próprio. O backend fala
// com esse Supabase do mesmo jeito que o site do Dashy: login com e-mail e
// senha do usuário (Auth), depois leituras e gravações com a sessão dele,
// limitadas pela RLS do Dashy (cada um só vê e mexe no que já mexe no Dashy).
// Não é uma API oficial: se o Dashy mudar, esta parte precisa de ajuste.
//
// Endereço e chave PÚBLICA do Supabase do Dashy: das variáveis
// DASHY_SUPABASE_URL / DASHY_SUPABASE_KEY, se existirem; senão são lidos do
// próprio site do Dashy (a chave pública vem no código do site) e guardados
// no banco por 24 h. Nada disso é segredo; a senha e a sessão do usuário são.

import { ErroHttp } from './http.js';

const SITE_PADRAO = 'https://dashycrm.com.br';
const VALIDADE_CONFIG_MS = 24 * 3600_000;
let memoria = null; // { url, chave, em }

export class ErroDashy extends Error {
  constructor(status, corpo, codigo = null) {
    const msg = corpo?.msg || corpo?.message || corpo?.error_description || corpo?.error || `Dashy respondeu ${status}`;
    super(String(msg).slice(0, 300));
    this.name = 'ErroDashy';
    this.status = status;
    this.codigo = codigo || corpo?.error_code || corpo?.code || corpo?.error || null;
  }
}

const ler = (nome) => String(process.env[nome] || '').trim();

function papelDoJwt(chave) {
  try {
    return JSON.parse(Buffer.from(chave.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

async function buscarTexto(fetchFn, url, timeoutMs = 20000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetchFn(url, { signal: ctrl.signal, headers: { Accept: '*/*' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.text();
  } finally {
    clearTimeout(timer);
  }
}

// Lê no site do Dashy o endereço do Supabase e a chave pública (anon).
export async function descobrirConfig(fetchFn, site = ler('DASHY_SITE') || SITE_PADRAO) {
  const base = site.replace(/\/+$/, '');
  const html = await buscarTexto(fetchFn, `${base}/`);
  const scripts = [...new Set([...html.matchAll(/(?:src|href)="(\/assets\/index-[A-Za-z0-9_-]+\.js)"/g)].map((m) => m[1]))].slice(0, 4);
  for (const caminho of scripts) {
    let js;
    try { js = await buscarTexto(fetchFn, base + caminho, 30000); } catch { continue; }
    const refs = [...new Set([...js.matchAll(/https:\/\/([a-z0-9]{20})\.supabase\.co/g)].map((m) => m[1]))];
    if (!refs.length) continue;
    for (const jwt of new Set(js.match(/eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}/g) || [])) {
      const p = papelDoJwt(jwt);
      if (p?.role === 'anon' && refs.includes(p.ref)) return { url: `https://${p.ref}.supabase.co`, chave: jwt };
    }
    const publica = js.match(/sb_publishable_[A-Za-z0-9_-]{20,}/);
    if (publica && refs.length === 1) return { url: `https://${refs[0]}.supabase.co`, chave: publica[0] };
  }
  throw new Error('não encontrei o endereço do Dashy no site');
}

export async function configDashy(ctx, { renovar = false } = {}) {
  const url = ler('DASHY_SUPABASE_URL').replace(/\/+$/, '');
  const chave = ler('DASHY_SUPABASE_KEY');
  if (url && chave && !renovar) return { url, chave };
  if (!renovar && memoria && Date.now() - memoria.em < VALIDADE_CONFIG_MS) return memoria;
  if (!renovar) {
    const salvo = await ctx.sb.rpc('srv_dashy_config').catch(() => null);
    if (salvo?.url && salvo?.chave && Date.now() - Date.parse(salvo.descoberto_em) < VALIDADE_CONFIG_MS) {
      memoria = { url: salvo.url, chave: salvo.chave, em: Date.parse(salvo.descoberto_em) };
      return memoria;
    }
  }
  let achado;
  try {
    achado = await descobrirConfig(ctx.fetchFn);
  } catch (e) {
    console.error('[dashy] descoberta falhou:', String(e?.message || e).slice(0, 120));
    throw new ErroHttp(503, 'Não foi possível falar com o Dashy agora (o site não respondeu como esperado). Tente de novo em alguns minutos.', { codigo: 'dashy_indisponivel' });
  }
  memoria = { ...achado, em: Date.now() };
  await ctx.sb.rpc('srv_dashy_salvar_config', { p_url: achado.url, p_chave: achado.chave }).catch(() => {});
  return memoria;
}

function cabecalhosChave(chave) {
  const h = { apikey: chave };
  if (/^eyJ/.test(chave)) h.Authorization = `Bearer ${chave}`;
  return h;
}

async function pedir(ctx, cfg, caminho, { metodo = 'GET', corpo, cabecalhos = {}, timeoutMs = 20000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let r;
  try {
    r = await ctx.fetchFn(cfg.url + caminho, {
      method: metodo,
      headers: { ...cabecalhosChave(cfg.chave), Accept: 'application/json', 'Content-Type': 'application/json', ...cabecalhos },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
      signal: ctrl.signal,
    });
  } catch (e) {
    throw new ErroDashy(0, { message: e.name === 'AbortError' ? 'O Dashy não respondeu a tempo' : 'Sem conexão com o Dashy' }, 'rede');
  } finally {
    clearTimeout(timer);
  }
  const texto = await r.text();
  let dados = null;
  try { dados = texto ? JSON.parse(texto) : null; } catch { dados = { message: texto.slice(0, 200) }; }
  if (!r.ok) throw new ErroDashy(r.status, dados);
  return { dados, cabecalhos: r.headers };
}

// Chave pública trocada pelo Dashy: descobre de novo e tenta uma vez mais.
async function comConfig(ctx, fn) {
  const cfg = await configDashy(ctx);
  try {
    return await fn(cfg);
  } catch (e) {
    const chaveRuim = e instanceof ErroDashy && e.status === 401 && /api key|apikey|no api key/i.test(e.message);
    if (!chaveRuim || ler('DASHY_SUPABASE_KEY')) throw e;
    return fn(await configDashy(ctx, { renovar: true }));
  }
}

// ---------- Auth do Dashy ----------

function sessaoDaResposta(d) {
  if (!d?.access_token || !d?.refresh_token) throw new ErroDashy(502, { message: 'resposta de login inesperada' }, 'resposta');
  const expira = d.expires_at ? d.expires_at * 1000 : Date.now() + (Number(d.expires_in) || 3600) * 1000;
  return { access: d.access_token, refresh: d.refresh_token, expiraEm: new Date(expira).toISOString(), usuario: d.user || null };
}

export function entrarNoDashy(ctx, email, senha) {
  return comConfig(ctx, async (cfg) => {
    const { dados } = await pedir(ctx, cfg, '/auth/v1/token?grant_type=password', { metodo: 'POST', corpo: { email, password: senha } });
    return sessaoDaResposta(dados);
  });
}

export function renovarSessao(ctx, refresh) {
  return comConfig(ctx, async (cfg) => {
    const { dados } = await pedir(ctx, cfg, '/auth/v1/token?grant_type=refresh_token', { metodo: 'POST', corpo: { refresh_token: refresh } });
    return sessaoDaResposta(dados);
  });
}

// Encerra só a sessão da Discadora no Dashy (as do navegador continuam).
export function sairDoDashy(ctx, access) {
  return comConfig(ctx, (cfg) => pedir(ctx, cfg, '/auth/v1/logout?scope=local', {
    metodo: 'POST', cabecalhos: { Authorization: `Bearer ${access}` }, timeoutMs: 8000,
  }));
}

export const credenciaisErradas = (e) => e instanceof ErroDashy && (e.status === 400 || e.status === 401)
  && /invalid login|invalid_credentials|invalid_grant|credenciais/i.test(`${e.codigo} ${e.message}`);
export const sessaoMorta = (e) => e instanceof ErroDashy && (e.status === 400 || e.status === 401 || e.status === 403)
  && /refresh|session|token|revoked|not found|invalid_grant/i.test(`${e.codigo} ${e.message}`);

// ---------- Dados (PostgREST do Dashy, com a sessão do usuário) ----------

export function restDashy(ctx, access) {
  const auth = { Authorization: `Bearer ${access}` };
  const chamar = (caminho, opcoes = {}) => comConfig(ctx, (cfg) => pedir(ctx, cfg, `/rest/v1/${caminho}`, { ...opcoes, cabecalhos: { ...auth, ...(opcoes.cabecalhos || {}) } }));
  return {
    async ler(caminho, opcoes) { return (await chamar(caminho, opcoes)).dados; },
    // upsert idempotente (mesmo id = mesma linha), como o site do Dashy faz.
    async inserirSemDuplicar(tabela, linha) {
      const { dados } = await chamar(`${tabela}?on_conflict=id&select=id`, {
        metodo: 'POST', corpo: linha, cabecalhos: { Prefer: 'resolution=ignore-duplicates,return=representation' },
      });
      return Array.isArray(dados) ? dados : [];
    },
  };
}
