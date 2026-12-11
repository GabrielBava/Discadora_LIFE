// Token da Api4Com cifrado com AES-256-GCM (chave derivada de CHAVE_CRIPTOGRAFIA)
// e assinatura da URL do webhook de cada usuário (HMAC-SHA256).
// Trocar CHAVE_CRIPTOGRAFIA invalida os tokens guardados e as URLs de webhook:
// cada usuário precisa cadastrar o token de novo.

import { createCipheriv, createDecipheriv, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

let cache = null;
function derivar(segredo) {
  if (!segredo || segredo.length < 32) throw new Error('CHAVE_CRIPTOGRAFIA ausente ou curta');
  if (!cache || cache.segredo !== segredo) {
    cache = {
      segredo,
      cifra: scryptSync(segredo, 'discadora-life:token-api4com', 32),
      assinatura: scryptSync(segredo, 'discadora-life:webhook', 32),
      agenda: scryptSync(segredo, 'discadora-life:agenda-dashy', 32),
    };
  }
  return cache;
}

export function cifrar(texto, segredo) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', derivar(segredo).cifra, iv);
  const dados = Buffer.concat([c.update(String(texto), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), dados.toString('base64url')].join('.');
}

export function decifrar(pacote, segredo) {
  const [versao, iv, tag, dados] = String(pacote || '').split('.');
  if (versao !== 'v1' || !iv || !tag || !dados) throw new Error('token guardado em formato desconhecido');
  const d = createDecipheriv('aes-256-gcm', derivar(segredo).cifra, Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(dados, 'base64url')), d.final()]).toString('utf8');
}

export function assinaturaWebhook(usuarioId, segredo) {
  return createHmac('sha256', derivar(segredo).assinatura).update(`webhook:${usuarioId}`).digest('base64url').slice(0, 32);
}

export function conferirAssinatura(usuarioId, recebida, segredo) {
  const esperada = Buffer.from(assinaturaWebhook(usuarioId, segredo));
  const dada = Buffer.from(String(recebida || ''));
  return esperada.length === dada.length && timingSafeEqual(esperada, dada);
}

// Assinatura do agendador do banco (pg_cron + pg_net) ao chamar /api/dashy.
export function segredoAgendaDashy(segredo) {
  return createHmac('sha256', derivar(segredo).agenda).update('agenda-dashy').digest('base64url');
}

export function conferirSegredoAgenda(recebido, segredo) {
  const esperado = Buffer.from(segredoAgendaDashy(segredo));
  const dado = Buffer.from(String(recebido || ''));
  return esperado.length === dado.length && timingSafeEqual(esperado, dado);
}
