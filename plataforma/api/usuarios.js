// POST /api/usuarios — cadastro de usuários (admin) e token Api4Com.
// Corpo: { acao, ... }
//   criar            (admin) { email, nome, papel, senha, bina? }
//   atualizar        (admin) { id, nome?, papel?, status?, bina?, ramal? }
//   redefinir_senha  (admin) { id, senha }
//   token            (admin ou o próprio) { usuarioId?, token, ramal? } ou { usuarioId?, email, senha, ramal? }
//   remover_token    (admin ou o próprio) { usuarioId? }
//   reconfigurar     (admin ou o próprio) { usuarioId? } — busca o ramal e refaz o webhook

import './_lib/ambiente.js';
import { rota, responder, lerCorpo, ErroHttp } from './_lib/http.js';
import { contexto } from './_lib/contexto.js';
import { autenticar, exigirAdmin } from './_lib/auth.js';
import { criarUsuario, atualizarUsuario, redefinirSenha, cadastrarToken, removerToken, reconfigurar } from './_lib/usuarios.js';

const SO_ADMIN = { criar: criarUsuario, atualizar: atualizarUsuario, redefinir_senha: redefinirSenha };
const PROPRIO_OU_ADMIN = { token: cadastrarToken, remover_token: removerToken, reconfigurar };

export default rota(['POST'], async (req, res) => {
  const ctx = contexto();
  const quem = await autenticar(req, ctx.sb);
  const corpo = await lerCorpo(req, 20_000);
  const acao = String(corpo?.acao || '');
  if (SO_ADMIN[acao]) {
    exigirAdmin(quem);
    responder(res, 200, await SO_ADMIN[acao](ctx, quem.perfil, corpo));
    return;
  }
  if (PROPRIO_OU_ADMIN[acao]) {
    if (corpo.usuarioId && corpo.usuarioId !== quem.perfil.id) exigirAdmin(quem);
    responder(res, 200, await PROPRIO_OU_ADMIN[acao](ctx, quem.perfil, corpo));
    return;
  }
  throw new ErroHttp(400, 'Ação desconhecida.');
});
