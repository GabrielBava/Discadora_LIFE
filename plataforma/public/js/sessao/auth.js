// Login do MVP (simulado). Mesmas regras do Marco 2:
// só entra e-mail da lista de acesso com perfil ativo.
// Atenção: aqui não há segurança real (é tudo no navegador). No Marco 2 o login
// é o Supabase Auth (convite + senha/magic link) e a RLS protege os dados.

import { normalizar } from '../util.js';

const CHAVE = 'dpl:auth';
export const SENHA_DEMO = 'demo';

export function criarAuth(repo) {
  return {
    entrar(email, senha) {
      const alvo = normalizar(email);
      const usuario = repo.sistema.usuarios().find((u) => u.email === alvo);
      if (!alvo || !usuario) throw new Error('Acesso restrito: este e-mail não está na lista de acesso da Discadora.');
      if (usuario.status !== 'ativo') throw new Error('Seu acesso está inativo. Fale com o administrador.');
      if (senha !== SENHA_DEMO) throw new Error('Senha incorreta. No MVP, a senha de todos os usuários é "demo".');
      sessionStorage.setItem(CHAVE, usuario.id);
      return usuario;
    },
    // Usuário desta aba (o login vale por aba no MVP, para testar Admin e SDR lado a lado).
    salvo() {
      const id = sessionStorage.getItem(CHAVE);
      const usuario = id ? repo.sistema.usuario(id) : null;
      if (!usuario || usuario.status !== 'ativo') {
        sessionStorage.removeItem(CHAVE);
        return null;
      }
      return usuario;
    },
    sair() { sessionStorage.removeItem(CHAVE); },
  };
}
