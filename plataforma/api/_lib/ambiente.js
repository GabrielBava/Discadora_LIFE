// Variáveis de ambiente da Vercel e constantes do backend.
//
// As regras de negócio (turno, início do dia, agendamento) usam o horário de
// Brasília, como o navegador dos SDRs. A Vercel não deixa configurar TZ, então
// ele é definido aqui, antes de qualquer data ser calculada.
process.env.TZ = 'America/Sao_Paulo';

export const VERSAO_API = '1.0.0';

// Identificador da integração na Api4Com (gateway do webhook e metadata das
// chamadas). Diferente do usado pela extensão v1.9 ("discadora-life"), para os
// avisos de uma não caírem na outra.
export const GATEWAY = 'discadora-preditiva';

// Limites da Api4Com por minuto (documentação oficial).
export const LIMITES = { discar: 15, desligar: 30, consultar: 15 };

const ler = (nome) => String(process.env[nome] || '').trim();

export function configuracao() {
  const producao = ler('VERCEL_PROJECT_PRODUCTION_URL');
  return {
    supabaseUrl: ler('SUPABASE_URL').replace(/\/+$/, ''),
    chavePublica: ler('SUPABASE_PUBLISHABLE_KEY') || ler('SUPABASE_ANON_KEY'),
    chaveSecreta: ler('SUPABASE_SECRET_KEY') || ler('SUPABASE_SERVICE_ROLE_KEY'),
    chaveCripto: ler('CHAVE_CRIPTOGRAFIA'),
    appUrl: (ler('APP_URL') || (producao ? `https://${producao}` : '')).replace(/\/+$/, ''),
    api4comUrl: (ler('API4COM_URL') || 'https://api.api4com.com/api/v1').replace(/\/+$/, ''),
    demonstracao: /^(1|true|sim)$/i.test(ler('MODO_DEMONSTRACAO')),
  };
}

// Modo demonstração: para ver o visual publicado antes de ligar o banco.
// Vale só com MODO_DEMONSTRACAO=1 e NENHUMA variável do Supabase: o site abre
// em simulação (dados fictícios no navegador, sem login real nem ligação).
// Com o Supabase configurado (mesmo em parte), ele é ignorado: produção, ou a
// tela de configuração pendente. Assim a produção nunca vira demonstração.
export function emDemonstracao(cfg = configuracao()) {
  return cfg.demonstracao && !cfg.supabaseUrl && !cfg.chavePublica && !cfg.chaveSecreta;
}

// Papel de uma chave legada (JWT): anon, service_role...
function papelDoJwt(chave) {
  try {
    const corpo = JSON.parse(Buffer.from(chave.split('.')[1], 'base64url').toString('utf8'));
    return corpo.role || null;
  } catch {
    return null;
  }
}

// O que falta (ou está trocado) nas variáveis. A chave pública vai para o
// navegador: se alguém colar a chave secreta no lugar dela, nada é servido.
export function pendencias(cfg = configuracao()) {
  const problemas = [];
  if (!/^https:\/\/[^/\s]+$/.test(cfg.supabaseUrl) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(cfg.supabaseUrl)) {
    problemas.push('SUPABASE_URL (ex.: https://abcdefgh.supabase.co)');
  }
  if (!cfg.chavePublica) problemas.push('SUPABASE_PUBLISHABLE_KEY');
  else if (cfg.chavePublica.startsWith('sb_secret_') || papelDoJwt(cfg.chavePublica) === 'service_role') {
    problemas.push('SUPABASE_PUBLISHABLE_KEY está com a chave SECRETA: troque pela publishable (sb_publishable_...)');
  }
  if (!cfg.chaveSecreta) problemas.push('SUPABASE_SECRET_KEY');
  else if (cfg.chaveSecreta === cfg.chavePublica || cfg.chaveSecreta.startsWith('sb_publishable_') || papelDoJwt(cfg.chaveSecreta) === 'anon') {
    problemas.push('SUPABASE_SECRET_KEY está com a chave pública: use a secret (sb_secret_...)');
  }
  if (cfg.chaveCripto.length < 32) problemas.push('CHAVE_CRIPTOGRAFIA (texto aleatório com 32 caracteres ou mais)');
  return problemas;
}
