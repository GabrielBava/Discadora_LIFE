// Quem está chamando a rota: JWT do Supabase Auth (cabeçalho Authorization)
// conferido no próprio Supabase, e perfil ativo na tabela perfis.

import { ErroHttp } from './http.js';
import { ErroSupabase } from './supabase.js';

export async function autenticar(req, sb) {
  const cabecalho = String(req.headers.authorization || '');
  const jwt = cabecalho.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!jwt) throw new ErroHttp(401, 'Sessão ausente. Entre de novo.', { codigo: 'sessao' });
  let usuario;
  try {
    usuario = await sb.usuarioDoToken(jwt);
  } catch (e) {
    if (e instanceof ErroSupabase && e.status >= 400 && e.status < 500) {
      throw new ErroHttp(401, 'Sua sessão expirou. Entre de novo.', { codigo: 'sessao' });
    }
    throw new ErroHttp(503, 'Supabase indisponível no momento. Tente de novo em instantes.');
  }
  if (!usuario?.id) throw new ErroHttp(401, 'Sua sessão expirou. Entre de novo.', { codigo: 'sessao' });
  const perfil = await sb.lerUm('perfis', `id=eq.${usuario.id}&select=*`);
  if (!perfil || perfil.status !== 'ativo') {
    throw new ErroHttp(403, 'Seu acesso está inativo. Fale com o administrador.', { codigo: 'inativo' });
  }
  return { usuario, perfil };
}

export function exigirAdmin(quem) {
  if (quem.perfil.papel !== 'admin') throw new ErroHttp(403, 'Só o administrador pode fazer isso.', { codigo: 'admin' });
}
