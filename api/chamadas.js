// Função da Vercel: lista de chamadas da Api4Com (GET /calls), para o modo automático saber
// quando cada ligação terminou (e como) e para contar as tentativas de contato de cada lead.
// Existe porque o navegador bloqueia chamadas diretas do site para a API (CORS).
// Token: o do navegador (se mandar) ou o da variável de ambiente API4COM_TOKEN da Vercel.
// Repassa o status e o cabeçalho RateLimit-Reset (a Api4Com permite 15 consultas por minuto).
const API4COM = 'https://api.api4com.com/api/v1';

module.exports = async (req, res) => {
  if (req.method !== 'GET') return res.status(405).json({ erro: 'Use GET.' });
  const token = req.headers.authorization || process.env.API4COM_TOKEN || '';
  if (!token) return res.status(401).json({ erro: 'Token da Api4Com não configurado.' });
  let filtro;
  try {
    filtro = JSON.parse(String(req.query.filter || '{}'));
    if (!filtro || typeof filtro !== 'object' || Array.isArray(filtro)) throw new Error();
  } catch {
    return res.status(400).json({ erro: 'Filtro inválido.' });
  }
  filtro.limit = Math.min(Math.max(Number(filtro.limit) || 20, 1), 100);
  try {
    const resposta = await fetch(`${API4COM}/calls?page=1&filter=${encodeURIComponent(JSON.stringify(filtro))}`, {
      headers: { Authorization: token },
    });
    const reset = resposta.headers.get('ratelimit-reset');
    if (reset) res.setHeader('RateLimit-Reset', reset);
    res.setHeader('Cache-Control', 'no-store');
    res.status(resposta.status);
    res.setHeader('Content-Type', resposta.headers.get('content-type') || 'application/json');
    res.send(await resposta.text());
  } catch {
    res.status(502).json({ erro: 'Não foi possível falar com a Api4Com.' });
  }
};
