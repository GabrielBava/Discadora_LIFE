// POST /api/dashy — integração com o Dashy CRM (cada usuário com o próprio login do Dashy).
// Corpo: { acao, ... }
//   conectar     { email, senha, reconectarSozinho }  entra no Dashy e guarda a sessão (e a senha, se pedido) cifrada
//   desconectar  {}                                   apaga sessão, senha e a leitura
//   ler          { automatico? }                      lê os leads do Dashy (em partes: chame de novo até concluida)
//   enviar       { registroId }                       força o registro de uma tabulação no Dashy agora
//   enviar_fila  {}                                   força o envio da fila do usuário agora
//   agenda       {}                                   só o agendador do banco (cabeçalho X-Agenda-Dashy assinado)

import './_lib/ambiente.js';
import { rota, responder, lerCorpo, ErroHttp, UUID } from './_lib/http.js';
import { contexto } from './_lib/contexto.js';
import { autenticar } from './_lib/auth.js';
import { conectar, desconectar, lerLeads, enviarFila, agenda, registroPermitido, prepararAgenda } from './_lib/dashy.js';

export default rota(['POST'], async (req, res) => {
  const ctx = contexto();
  const corpo = await lerCorpo(req, 20_000);
  if (corpo?.acao === 'agenda') {
    responder(res, 200, await agenda(ctx, req));
    return;
  }
  const { perfil } = await autenticar(req, ctx.sb);
  switch (corpo?.acao) {
    case 'conectar':
      responder(res, 200, await conectar(ctx, perfil, corpo));
      return;
    case 'desconectar':
      responder(res, 200, await desconectar(ctx, perfil));
      return;
    case 'ler':
      if (!corpo.automatico) await prepararAgenda(ctx);
      responder(res, 200, await lerLeads(ctx, perfil.id, { origem: corpo.automatico ? 'automatico' : 'usuario' }));
      return;
    case 'enviar': {
      if (!UUID.test(String(corpo.registroId || ''))) throw new ErroHttp(400, 'Registro inválido.');
      const r = await registroPermitido(ctx, perfil, corpo.registroId);
      if (r.status === 'ok') {
        responder(res, 200, { ok: 0, importado: 0, erro: 0, restantes: 0, jaRegistrado: true });
        return;
      }
      responder(res, 200, await enviarFila(ctx, r.usuario_id, { origem: 'forcado', ids: [r.id], orcamentoMs: 30_000 }));
      return;
    }
    case 'enviar_fila':
      responder(res, 200, await enviarFila(ctx, perfil.id, { origem: 'forcado', orcamentoMs: 45_000 }));
      return;
    default:
      throw new ErroHttp(400, 'Ação desconhecida.');
  }
});
