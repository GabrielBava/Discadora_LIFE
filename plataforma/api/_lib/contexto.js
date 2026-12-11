// Contexto de cada requisição: variáveis conferidas, cliente do Supabase e
// cliente da Api4Com de um usuário (com o token dele, decifrado só aqui).

import { configuracao, pendencias } from './ambiente.js';
import { ErroHttp } from './http.js';
import { criarSupabase } from './supabase.js';
import { criarApi4com } from './api4com.js';
import { decifrar, assinaturaWebhook } from './cripto.js';

export function contexto({ fetchFn = globalThis.fetch } = {}) {
  const cfg = configuracao();
  const faltando = pendencias(cfg);
  if (faltando.length) {
    throw new ErroHttp(503, `Configuração pendente na Vercel: ${faltando.join('; ')}.`, { codigo: 'configuracao', pendencias: faltando });
  }
  return { cfg, sb: criarSupabase(cfg, fetchFn), fetchFn };
}

export async function credenciais(ctx, usuarioId) {
  const linhas = await ctx.sb.rpc('srv_credenciais', { p_usuario: usuarioId });
  return (Array.isArray(linhas) ? linhas[0] : linhas) || null;
}

// { cred, api } — api = null quando não há token (ou ele não pôde ser lido).
export async function clienteDoUsuario(ctx, usuarioId) {
  const cred = await credenciais(ctx, usuarioId);
  if (!cred?.token_cifrado) return { cred, api: null, motivo: 'sem_token' };
  let token;
  try {
    token = decifrar(cred.token_cifrado, ctx.cfg.chaveCripto);
  } catch {
    // CHAVE_CRIPTOGRAFIA mudou: o token guardado não abre mais.
    await ctx.sb.rpc('srv_token_invalido', { p_usuario: usuarioId }).catch(() => {});
    return { cred, api: null, motivo: 'cifra' };
  }
  return { cred, api: criarApi4com({ base: ctx.cfg.api4comUrl, token, fetchFn: ctx.fetchFn }) };
}

export const TEXTO_SEM_TOKEN = {
  sem_token: 'Sem token Api4Com cadastrado. Cadastre o token em Saúde do posto (ou peça ao administrador).',
  cifra: 'O token guardado não pôde ser lido (a CHAVE_CRIPTOGRAFIA da Vercel mudou). Cadastre o token de novo.',
};

// URL do webhook de um usuário: produção + assinatura (a Api4Com exige HTTPS).
export function urlWebhook(cfg, usuarioId) {
  if (!cfg.appUrl) return null;
  const local = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(cfg.appUrl);
  if (!cfg.appUrl.startsWith('https://') && !local) return null;
  return `${cfg.appUrl}/api/webhook?u=${usuarioId}&s=${assinaturaWebhook(usuarioId, cfg.chaveCripto)}`;
}
