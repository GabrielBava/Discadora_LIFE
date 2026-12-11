// Utilitários HTTP das rotas (sem dependências). Formato das respostas:
// sucesso -> JSON do recurso; erro -> { erro: "mensagem para a tela", ... }.

export class ErroHttp extends Error {
  constructor(status, mensagem, extra = {}, cabecalhos = {}) {
    super(mensagem);
    this.status = status;
    this.extra = extra;
    this.cabecalhos = cabecalhos;
  }
}

export function responder(res, status, corpo, cabecalhos = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [k, v] of Object.entries(cabecalhos)) if (v !== undefined && v !== null) res.setHeader(k, String(v));
  res.end(JSON.stringify(corpo ?? {}));
}

export function parametros(req) {
  return new URL(req.url || '/', 'http://local').searchParams;
}

// Corpo JSON: usa o que a Vercel já leu (req.body) ou lê o fluxo.
export async function lerCorpo(req, limite = 3_000_000) {
  let bruto;
  try {
    bruto = req.body;
  } catch {
    throw new ErroHttp(400, 'JSON inválido.');
  }
  try {
    if (bruto !== undefined && bruto !== null) {
      if (typeof bruto === 'string') return bruto ? JSON.parse(bruto) : {};
      if (Buffer.isBuffer(bruto)) return bruto.length ? JSON.parse(bruto.toString('utf8')) : {};
      return bruto;
    }
    const partes = [];
    let tamanho = 0;
    for await (const parte of req) {
      tamanho += parte.length;
      if (tamanho > limite) throw new ErroHttp(413, 'Envio grande demais.');
      partes.push(parte);
    }
    const texto = Buffer.concat(partes).toString('utf8');
    return texto ? JSON.parse(texto) : {};
  } catch (e) {
    if (e instanceof ErroHttp) throw e;
    throw new ErroHttp(400, 'JSON inválido.');
  }
}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Envolve o handler: método permitido, erros esperados viram JSON e o resto
// vira 500 sem detalhes (nada de token, telefone ou corpo de resposta no log).
export function rota(metodos, fn) {
  return async function handler(req, res) {
    try {
      if (!metodos.includes(req.method)) throw new ErroHttp(405, 'Método não permitido.', {}, { Allow: metodos.join(', ') });
      await fn(req, res);
    } catch (erro) {
      if (res.headersSent || res.writableEnded) return;
      if (erro instanceof ErroHttp) {
        responder(res, erro.status, { erro: erro.message, ...erro.extra }, erro.cabecalhos);
        return;
      }
      console.error('[api] erro inesperado:', erro?.name || 'Error', erro?.status || '', String(erro?.message || '').slice(0, 200));
      responder(res, 500, { erro: 'Erro inesperado no servidor. Tente de novo em instantes.' });
    }
  };
}
