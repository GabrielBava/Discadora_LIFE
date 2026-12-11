// POST /api/webhook?u=<usuário>&s=<assinatura> — avisos da Api4Com (v1.8):
// channel-answer e channel-hangup. Cada usuário tem a própria URL, assinada com
// CHAVE_CRIPTOGRAFIA (HMAC). Responde 200 depressa; o mesmo aviso pode chegar
// duas vezes (id + eventType). Se o processamento falhar, responde 500 e a
// Api4Com repete uma vez, cerca de 1 minuto depois.
// Nada de número discado ou link de gravação no log.

import './_lib/ambiente.js';
import { GATEWAY } from './_lib/ambiente.js';
import { rota, responder, lerCorpo, parametros, ErroHttp, UUID } from './_lib/http.js';
import { contexto } from './_lib/contexto.js';
import { conferirAssinatura } from './_lib/cripto.js';
import { processarAviso, resumoDoAviso } from './_lib/chamadas.js';

const TIPOS = ['channel-answer', 'channel-hangup'];

export default rota(['POST'], async (req, res) => {
  const ctx = contexto();
  const q = parametros(req);
  const usuarioId = q.get('u') || '';
  if (!UUID.test(usuarioId) || !conferirAssinatura(usuarioId, q.get('s'), ctx.cfg.chaveCripto)) {
    throw new ErroHttp(401, 'Assinatura inválida.');
  }
  const aviso = await lerCorpo(req, 200_000);
  if (!aviso || typeof aviso !== 'object' || aviso.metadata?.gateway !== GATEWAY) {
    responder(res, 200, { ok: true, ignorado: 'gateway' });
    return;
  }
  if (!TIPOS.includes(aviso.eventType) || !aviso.id) {
    responder(res, 200, { ok: true, ignorado: 'tipo' });
    return;
  }
  const id = String(aviso.id).slice(0, 100);
  const novo = await ctx.sb.rpc('srv_registrar_aviso', {
    p_usuario: usuarioId, p_api4com_id: id, p_tipo: aviso.eventType, p_payload: resumoDoAviso(aviso),
  });
  if (novo === false) {
    responder(res, 200, { ok: true, repetido: true });
    return;
  }
  try {
    await processarAviso(ctx, usuarioId, aviso);
  } catch (e) {
    const erro = `${e?.name || 'Erro'} ${e?.status || ''} ${String(e?.message || '').slice(0, 200)}`.trim();
    console.error('[webhook] falha ao processar aviso', aviso.eventType, erro);
    await ctx.sb.rpc('srv_aviso_processado', { p_api4com_id: id, p_tipo: aviso.eventType, p_erro: erro }).catch(() => {});
    responder(res, 500, { ok: false });
    return;
  }
  await ctx.sb.rpc('srv_aviso_processado', { p_api4com_id: id, p_tipo: aviso.eventType, p_erro: null }).catch(() => {});
  responder(res, 200, { ok: true });
});
