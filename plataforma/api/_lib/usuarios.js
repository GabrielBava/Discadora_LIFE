// Cadastro de usuários pelo administrador (Supabase Auth Admin API) e token
// Api4Com de cada usuário. Sem e-mail: o admin define a senha provisória e o
// usuário troca no primeiro acesso.

import { GATEWAY } from './ambiente.js';
import { ErroHttp, UUID } from './http.js';
import { ErroSupabase } from './supabase.js';
import { criarApi4com, gerarToken, ErroApi4com } from './api4com.js';
import { cifrar } from './cripto.js';
import { clienteDoUsuario, urlWebhook, TEXTO_SEM_TOKEN } from './contexto.js';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const BINA = /^\+55[1-9][1-9][0-9]{8,9}$/;
const RAMAL = /^[0-9A-Za-z_.-]{1,32}$/;
const BANIDO = '876000h'; // ~100 anos

export function validarSenha(senha) {
  const s = String(senha || '');
  if (s.length < 8 || s.length > 72 || !/[A-Za-z]/.test(s) || !/\d/.test(s)) {
    throw new ErroHttp(400, 'A senha precisa ter de 8 a 72 caracteres, com letras e números.');
  }
  return s;
}

function texto(v, { min = 0, max = 120, campo = 'campo' } = {}) {
  const t = String(v ?? '').trim().replace(/\s+/g, ' ');
  if (t.length < min || t.length > max) throw new ErroHttp(400, `${campo} deve ter de ${min} a ${max} caracteres.`);
  return t;
}

// "(11) 98765-4321" ou "11987654321" -> "+5511987654321"
function normalizarBina(v) {
  if (v === null || v === undefined || String(v).trim() === '') return null;
  let d = String(v).replace(/\D/g, '');
  if (!d.startsWith('55') || d.length < 12) d = `55${d}`;
  const e164 = `+${d}`;
  if (!BINA.test(e164)) throw new ErroHttp(400, 'BINA inválida. Use DDD + número, ex.: (11) 3333-4444.');
  return e164;
}

async function perfilPorId(ctx, id) {
  if (!UUID.test(String(id || ''))) throw new ErroHttp(400, 'Usuário inválido.');
  const p = await ctx.sb.lerUm('perfis', `id=eq.${id}&select=*`);
  if (!p) throw new ErroHttp(404, 'Usuário não encontrado.');
  return p;
}

async function outrosAdminsAtivos(ctx, id) {
  const lista = await ctx.sb.ler('perfis', `papel=eq.admin&status=eq.ativo&id=neq.${id}&select=id&limit=1`);
  return (lista || []).length > 0;
}

async function encerrarSessoes(ctx, usuarioId) {
  const agora = new Date().toISOString();
  await ctx.sb.atualizar('sessoes', `usuario_id=eq.${usuarioId}&encerrada_em=is.null`, { encerrada_em: agora, motivo_fim: 'admin' });
  await ctx.sb.atualizar('pausas', `usuario_id=eq.${usuarioId}&fim=is.null`, { fim: agora });
  await ctx.sb.atualizar('operador_estado', `usuario_id=eq.${usuarioId}`, { estado: 'offline', chamada_id: null, motivo_pausa: null, sessao_id: null, desde: agora });
}

// ---------------------------------------------------------------------------
// Criar, atualizar, bloquear e redefinir senha (só admin)
// ---------------------------------------------------------------------------
export async function criarUsuario(ctx, admin, dados) {
  const email = String(dados.email || '').trim().toLowerCase();
  if (!EMAIL.test(email) || email.length > 200) throw new ErroHttp(400, 'E-mail inválido.');
  const nome = texto(dados.nome, { min: 2, max: 120, campo: 'O nome' });
  const papel = dados.papel === 'admin' ? 'admin' : 'sdr';
  const senha = validarSenha(dados.senha);
  const bina = normalizarBina(dados.bina);

  const existente = await ctx.sb.lerUm('perfis', `email=eq.${encodeURIComponent(email)}&select=id,status`);
  if (existente) {
    throw new ErroHttp(409, existente.status === 'ativo'
      ? 'Já existe um usuário com este e-mail.'
      : 'Este e-mail já tem cadastro, bloqueado. Use "Editar" e reative o acesso.', { codigo: 'existe', id: existente.id });
  }

  // Lista de acesso primeiro: o gatilho do Auth cria o perfil já ativo e com o papel certo.
  await ctx.sb.inserir('lista_acesso', [{ email, nome, papel, criado_por: admin.id }], { conflito: 'email' });
  let criado;
  try {
    criado = await ctx.sb.admin('/users', {
      metodo: 'POST',
      corpo: { email, password: senha, email_confirm: true, user_metadata: { nome } },
    });
  } catch (e) {
    if (e instanceof ErroSupabase && (e.status === 422 || e.status === 409 || /already|exist/i.test(e.message))) {
      throw new ErroHttp(409, 'Já existe um usuário com este e-mail no Supabase Auth (sem perfil). Apague-o em Authentication > Users e cadastre de novo.', { codigo: 'existe_auth' });
    }
    if (e instanceof ErroSupabase && e.status === 400 && /password/i.test(e.message)) {
      throw new ErroHttp(400, 'O Supabase recusou a senha (política de senha do projeto). Use uma senha mais forte.');
    }
    throw e;
  }
  const id = criado?.id || criado?.user?.id;
  if (!id) throw new ErroHttp(502, 'O Supabase não devolveu o usuário criado.');
  const [perfil] = await ctx.sb.atualizar('perfis', `id=eq.${id}`, {
    nome, papel, status: 'ativo', deve_trocar_senha: true, ...(bina ? { bina } : {}),
  });
  return { perfil };
}

export async function atualizarUsuario(ctx, admin, dados) {
  const alvo = await perfilPorId(ctx, dados.id);
  const patch = {};
  if ('nome' in dados) patch.nome = texto(dados.nome, { min: 2, max: 120, campo: 'O nome' });
  if ('papel' in dados) patch.papel = dados.papel === 'admin' ? 'admin' : 'sdr';
  if ('status' in dados) patch.status = dados.status === 'inativo' ? 'inativo' : 'ativo';
  if ('bina' in dados) patch.bina = normalizarBina(dados.bina);
  if ('ramal' in dados) {
    const r = String(dados.ramal ?? '').trim();
    if (r && !RAMAL.test(r)) throw new ErroHttp(400, 'Ramal inválido.');
    patch.ramal = r || null;
  }
  const perdeAdmin = alvo.papel === 'admin' && alvo.status === 'ativo' && (patch.papel === 'sdr' || patch.status === 'inativo');
  if (perdeAdmin && alvo.id === admin.id) throw new ErroHttp(400, 'Você não pode tirar o seu próprio acesso de administrador.');
  if (perdeAdmin && !(await outrosAdminsAtivos(ctx, alvo.id))) throw new ErroHttp(400, 'É preciso ter pelo menos um administrador ativo.');
  if (!Object.keys(patch).length) return { perfil: alvo };

  const [perfil] = await ctx.sb.atualizar('perfis', `id=eq.${alvo.id}`, patch);
  if (perfil.status === 'ativo') {
    await ctx.sb.inserir('lista_acesso', [{ email: perfil.email, nome: perfil.nome, papel: perfil.papel, criado_por: admin.id }], { conflito: 'email' });
  }
  if (patch.status === 'inativo' && alvo.status !== 'inativo') {
    await ctx.sb.admin(`/users/${alvo.id}`, { metodo: 'PUT', corpo: { ban_duration: BANIDO } });
    await encerrarSessoes(ctx, alvo.id);
  } else if (patch.status === 'ativo' && alvo.status !== 'ativo') {
    await ctx.sb.admin(`/users/${alvo.id}`, { metodo: 'PUT', corpo: { ban_duration: 'none' } });
  }
  return { perfil };
}

export async function redefinirSenha(ctx, admin, dados) {
  const alvo = await perfilPorId(ctx, dados.id);
  const senha = validarSenha(dados.senha);
  await ctx.sb.admin(`/users/${alvo.id}`, { metodo: 'PUT', corpo: { password: senha } });
  const [perfil] = await ctx.sb.atualizar('perfis', `id=eq.${alvo.id}`, { deve_trocar_senha: alvo.id !== admin.id });
  return { perfil };
}

// ---------------------------------------------------------------------------
// Token Api4Com (admin para qualquer usuário; o próprio usuário para si)
// ---------------------------------------------------------------------------
function erroApi4comParaHttp(e, contexto) {
  if (!(e instanceof ErroApi4com)) return e;
  if (e.status === 401) return new ErroHttp(400, `${contexto}: a Api4Com recusou o token (inválido, removido ou vencido).`, { codigo: 'token_recusado' });
  if (e.status === 429) return new ErroHttp(429, 'Muitas requisições à Api4Com agora. Aguarde um minuto.', { reset_seg: e.resetSeg || 60 });
  if (e.status === 0) return new ErroHttp(504, `${contexto}: a Api4Com não respondeu. Tente de novo.`);
  return new ErroHttp(502, `${contexto}: a Api4Com respondeu ${e.status}. ${e.message}`.slice(0, 300));
}

export async function cadastrarToken(ctx, quem, dados) {
  const alvo = await perfilPorId(ctx, dados.usuarioId || quem.id);
  // Ramal digitado (opcional): vale quando a busca na Api4Com não acha o ramal.
  const ramalInformado = String(dados.ramal ?? '').trim();
  if (ramalInformado && !RAMAL.test(ramalInformado)) throw new ErroHttp(400, 'Ramal inválido. Use só o número do ramal, ex.: 1204.');
  let token = String(dados.token || '').trim();
  if (!token && dados.email && dados.senha) {
    try {
      token = await gerarToken({ base: ctx.cfg.api4comUrl, email: String(dados.email).trim(), senha: String(dados.senha), fetchFn: ctx.fetchFn });
    } catch (e) {
      if (e instanceof ErroApi4com && (e.status === 401 || e.status === 502)) throw new ErroHttp(400, e.message, { codigo: 'login_api4com' });
      throw erroApi4comParaHttp(e, 'Gerar o token');
    }
  }
  if (!token) throw new ErroHttp(400, 'Cole o token de acesso da Api4Com ou informe o e-mail e a senha da Api4Com.');
  if (!/^[A-Za-z0-9._~+/=-]{16,512}$/.test(token)) throw new ErroHttp(400, 'O token não parece um token da Api4Com. Copie de novo (sem espaços).');

  const api = criarApi4com({ base: ctx.cfg.api4comUrl, token, fetchFn: ctx.fetchFn });
  let eu;
  try {
    eu = await api.eu();
  } catch (e) {
    throw erroApi4comParaHttp(e, 'Validar o token');
  }
  const avisos = [];
  let ramal = null;
  let erroRamal = null;
  try {
    ramal = await api.ramal();
  } catch (e) {
    erroRamal = e;
  }
  const ramalFinal = ramal?.ramal || ramalInformado || null;
  if (ramal?.ramal && ramalInformado && ramal.ramal !== ramalInformado) {
    avisos.push(`O ramal deste usuário na Api4Com é ${ramal.ramal} (foi digitado ${ramalInformado}). Ficou o da Api4Com.`);
  } else if (!ramal?.ramal && ramalInformado) {
    avisos.push(`Ficou o ramal digitado (${ramalInformado}): ${erroRamal ? `a busca na Api4Com falhou agora (${erroRamal?.status || 'sem resposta'})` : 'a Api4Com não mostrou ramal para este usuário'}. Confira se ele está certo.`);
  } else if (!ramal?.ramal) {
    avisos.push(erroRamal
      ? `Não foi possível buscar o ramal agora (${erroRamal?.status || 'sem resposta'}). Digite o ramal ou use "Buscar ramal" depois.`
      : 'Este usuário ainda não tem ramal na Api4Com (no convite com plano, o ramal só aparece depois do pagamento). Digite o ramal ou use "Buscar ramal" mais tarde.');
  }

  // Salva antes de mexer no webhook: se o token já for de outro perfil, para aqui.
  const salvo = await ctx.sb.rpc('srv_salvar_credenciais', {
    p_usuario: alvo.id,
    p_token_cifrado: cifrar(token, ctx.cfg.chaveCripto),
    p_ramal: ramalFinal,
    p_sip_dominio: ramal?.dominio || null,
    p_integracao_id: null,
    p_api4com_nome: String(eu?.name || eu?.email || '').slice(0, 120) || null,
    p_api4com_uuid: eu?.uuid ? String(eu.uuid) : null,
  });
  if (salvo?.erro) throw new ErroHttp(Number(salvo.status) || 409, salvo.mensagem, { codigo: salvo.erro });

  const integracaoId = await configurarWebhook(ctx, alvo.id, api, avisos);
  if (integracaoId !== null) {
    await ctx.sb.rpc('srv_atualizar_integracao', { p_usuario: alvo.id, p_ramal: ramalFinal, p_sip_dominio: ramal?.dominio || null, p_integracao_id: integracaoId });
  }
  const perfil = await ctx.sb.lerUm('perfis', `id=eq.${alvo.id}&select=*`);
  return { perfil, avisos, api4com: { nome: eu?.name || null, email: eu?.email || null } };
}

async function configurarWebhook(ctx, usuarioId, api, avisos) {
  const url = urlWebhook(ctx.cfg, usuarioId);
  if (!url) {
    avisos.push('Endereço do site desconhecido: defina APP_URL na Vercel e use "Reconfigurar" para ligar o webhook.');
    return null;
  }
  try {
    const id = await api.configurarWebhook(GATEWAY, url);
    if (id === null) avisos.push('A Api4Com não devolveu a integração do webhook. Use "Reconfigurar".');
    return id;
  } catch (e) {
    avisos.push(`Não foi possível configurar o webhook (${e?.status || 'sem resposta'}). Use "Reconfigurar".`);
    return null;
  }
}

export async function removerToken(ctx, quem, dados) {
  const alvo = await perfilPorId(ctx, dados.usuarioId || quem.id);
  const { cred, api } = await clienteDoUsuario(ctx, alvo.id);
  if (api && cred?.integracao_id !== null && cred?.integracao_id !== undefined) {
    await api.removerIntegracao(cred.integracao_id).catch(() => {});
  }
  await ctx.sb.rpc('srv_remover_credenciais', { p_usuario: alvo.id });
  const perfil = await ctx.sb.lerUm('perfis', `id=eq.${alvo.id}&select=*`);
  return { perfil };
}

// Busca o ramal e reconfigura o webhook com o token guardado.
export async function reconfigurar(ctx, quem, dados) {
  const alvo = await perfilPorId(ctx, dados.usuarioId || quem.id);
  const { cred, api, motivo } = await clienteDoUsuario(ctx, alvo.id);
  if (!api) throw new ErroHttp(409, TEXTO_SEM_TOKEN[motivo] || TEXTO_SEM_TOKEN.sem_token, { codigo: 'token' });
  let eu;
  try {
    eu = await api.eu();
  } catch (e) {
    if (e instanceof ErroApi4com && e.status === 401) await ctx.sb.rpc('srv_token_invalido', { p_usuario: alvo.id }).catch(() => {});
    throw erroApi4comParaHttp(e, 'Validar o token');
  }
  await ctx.sb.rpc('srv_token_validado', { p_usuario: alvo.id, p_api4com_nome: eu?.name || eu?.email || null });
  const avisos = [];
  let ramal = null;
  try {
    ramal = await api.ramal();
    if (!ramal) avisos.push('Este usuário ainda não tem ramal na Api4Com.');
  } catch (e) {
    avisos.push(`Não foi possível buscar o ramal agora (${e?.status || 'sem resposta'}).`);
  }
  const integracaoId = await configurarWebhook(ctx, alvo.id, api, avisos);
  await ctx.sb.rpc('srv_atualizar_integracao', {
    p_usuario: alvo.id,
    p_ramal: ramal?.ramal ?? cred.ramal ?? null,
    p_sip_dominio: ramal?.dominio ?? cred.sip_dominio ?? null,
    p_integracao_id: integracaoId ?? cred.integracao_id ?? null,
  });
  const perfil = await ctx.sb.lerUm('perfis', `id=eq.${alvo.id}&select=*`);
  return { perfil, avisos };
}
