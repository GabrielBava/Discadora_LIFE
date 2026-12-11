// Login do modo produção: Supabase Auth com e-mail e senha.
// Só entra quem o administrador cadastrou (o cadastro público fica desligado no
// Supabase) e está com o perfil ativo. No primeiro acesso a senha provisória
// precisa ser trocada.

import { chamarRpc, erroAmigavel } from '../dados/nuvem.js';

const SENHA_VALIDA = /^(?=.*[A-Za-z])(?=.*\d).{8,72}$/;

export function validarNovaSenha(senha, confirmacao) {
  if (!SENHA_VALIDA.test(senha || '')) return 'A senha precisa ter de 8 a 72 caracteres, com letras e números.';
  if (confirmacao !== undefined && senha !== confirmacao) return 'As duas senhas não são iguais.';
  return null;
}

function mensagemLogin(erro) {
  const codigo = erro?.code || '';
  const msg = String(erro?.message || '');
  if (codigo === 'invalid_credentials' || /invalid login credentials/i.test(msg)) return 'E-mail ou senha incorretos.';
  if (codigo === 'user_banned' || /banned/i.test(msg)) return 'Seu acesso está bloqueado. Fale com o administrador.';
  if (codigo === 'email_not_confirmed') return 'Este e-mail ainda não foi confirmado. Peça ao administrador para refazer o seu acesso.';
  if (erro?.status === 429 || /rate limit/i.test(codigo + msg)) return 'Muitas tentativas seguidas. Aguarde alguns minutos e tente de novo.';
  if (erro?.name === 'AuthRetryableFetchError' || /fetch|network/i.test(msg)) return 'Sem conexão com o servidor. Confira a internet e tente de novo.';
  return `Não foi possível entrar: ${msg || 'erro desconhecido'}.`;
}

function mensagemSenha(erro) {
  const codigo = erro?.code || '';
  if (codigo === 'weak_password') return 'Senha fraca: use pelo menos 8 caracteres, com letras e números.';
  if (codigo === 'same_password') return 'A nova senha precisa ser diferente da atual.';
  if (codigo === 'reauthentication_needed') return 'Por segurança, saia e entre de novo antes de trocar a senha.';
  return erroAmigavel(erro).message;
}

export function criarAuthRemota(sb) {
  let sessao = null;
  const aoSairOuvintes = new Set();

  sb.auth.onAuthStateChange((evento, nova) => {
    sessao = nova || null;
    if (evento === 'SIGNED_OUT') for (const fn of aoSairOuvintes) fn();
  });

  async function perfilAtivo(usuario) {
    const { data: perfil, error } = await sb.from('perfis').select('*').eq('id', usuario.id).maybeSingle();
    if (error) throw erroAmigavel(error);
    if (!perfil) {
      await sb.auth.signOut({ scope: 'local' }).catch(() => {});
      throw new Error('Acesso restrito: este e-mail não está liberado na Discadora. Fale com o administrador.');
    }
    if (perfil.status !== 'ativo') {
      await sb.auth.signOut({ scope: 'local' }).catch(() => {});
      throw new Error('Seu acesso está inativo. Fale com o administrador.');
    }
    return perfil;
  }

  return {
    async entrar(email, senha) {
      const { data, error } = await sb.auth.signInWithPassword({ email: String(email || '').trim().toLowerCase(), password: senha || '' });
      if (error) throw new Error(mensagemLogin(error));
      sessao = data.session;
      return perfilAtivo(data.user);
    },

    // Sessão guardada no navegador (volta sem pedir a senha). Confere no servidor
    // se o usuário ainda existe e está ativo.
    async salvo() {
      const { data } = await sb.auth.getSession();
      if (!data?.session) return null;
      sessao = data.session;
      const { data: atual, error } = await sb.auth.getUser();
      if (error || !atual?.user) {
        if (error && /fetch|network/i.test(String(error.message))) throw new Error('Sem conexão com o servidor. Confira a internet e recarregue a página.');
        await sb.auth.signOut({ scope: 'local' }).catch(() => {});
        return null;
      }
      return perfilAtivo(atual.user);
    },

    async sair() {
      await sb.auth.signOut({ scope: 'local' }).catch(() => {});
      sessao = null;
    },

    async trocarSenha(nova) {
      const problema = validarNovaSenha(nova);
      if (problema) throw new Error(problema);
      const { error } = await sb.auth.updateUser({ password: nova });
      if (error) throw new Error(mensagemSenha(error));
      await chamarRpc(sb, 'senha_trocada');
    },

    // JWT para as rotas /api (renova sozinho quando está para vencer).
    async jwt() {
      const { data } = await sb.auth.getSession();
      sessao = data?.session || sessao;
      return sessao?.access_token || '';
    },
    // Versão síncrona (fechamento da aba).
    tokenAtual: () => sessao?.access_token || null,
    aoSair(fn) { aoSairOuvintes.add(fn); return () => aoSairOuvintes.delete(fn); },
  };
}
