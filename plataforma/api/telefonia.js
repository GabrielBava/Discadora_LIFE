// POST /api/telefonia — ligações do SDR com o token Api4Com dele (guardado no backend).
// Corpo: { acao, ... }
//   saude     {}                         token, ramal e webhook (corrige o webhook se preciso)
//   discar    { leadId, modo }           cria a chamada e faz o POST /calls
//   desligar  { chamadaId }              POST /calls/{id}/hangup
//   tabular   { chamadaId, tabulacao, observacao?, agendadoPara?, caixaPostal? }
//   conferir  {}                         fecha ligações que ficaram abertas (GET /calls)
//   webphone  {}                         domínio, ramal e senha SIP do próprio usuário (webphone interno)

import './_lib/ambiente.js';
import { rota, responder, lerCorpo, ErroHttp } from './_lib/http.js';
import { contexto, urlWebhook } from './_lib/contexto.js';
import { autenticar } from './_lib/auth.js';
import { discar, desligar, tabular, conferir, saude, credenciaisWebphone } from './_lib/chamadas.js';

export default rota(['POST'], async (req, res) => {
  const ctx = contexto();
  const { perfil } = await autenticar(req, ctx.sb);
  const corpo = await lerCorpo(req, 20_000);
  switch (corpo?.acao) {
    case 'saude':
      responder(res, 200, await saude(ctx, perfil, urlWebhook(ctx.cfg, perfil.id)));
      return;
    case 'discar':
      responder(res, 200, await discar(ctx, perfil, corpo));
      return;
    case 'desligar':
      responder(res, 200, await desligar(ctx, perfil, corpo));
      return;
    case 'tabular':
      responder(res, 200, await tabular(ctx, perfil, { ...corpo, por: 'sdr' }));
      return;
    case 'conferir':
      responder(res, 200, await conferir(ctx, perfil));
      return;
    case 'webphone':
      responder(res, 200, await credenciaisWebphone(ctx, perfil));
      return;
    default:
      throw new ErroHttp(400, 'Ação desconhecida.');
  }
});
