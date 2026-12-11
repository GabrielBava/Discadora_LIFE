// GET /api/config — o que o navegador precisa para entrar em modo produção:
// URL do Supabase e a chave PÚBLICA (publishable). Nada secreto sai daqui.
// GET /api/config?diagnostico=1 — conferência da implantação (só sim/não e contagens).
// Com MODO_DEMONSTRACAO=1 e nenhuma variável do Supabase, responde modo
// "simulacao": o site abre com dados fictícios, só para ver o visual.

import { configuracao, pendencias, emDemonstracao, VERSAO_API, GATEWAY } from './_lib/ambiente.js';
import { rota, responder, parametros } from './_lib/http.js';
import { criarSupabase } from './_lib/supabase.js';

export default rota(['GET'], async (req, res) => {
  const cfg = configuracao();
  const faltando = pendencias(cfg);
  if (parametros(req).has('diagnostico')) {
    responder(res, 200, await diagnostico(cfg, faltando));
    return;
  }
  if (faltando.length) {
    if (emDemonstracao(cfg)) {
      responder(res, 200, { modo: 'simulacao', motivo: 'demonstracao', versao: VERSAO_API });
      return;
    }
    responder(res, 503, { modo: 'configuracao_pendente', pendencias: faltando, versao: VERSAO_API });
    return;
  }
  responder(res, 200, { modo: 'producao', supabaseUrl: cfg.supabaseUrl, supabaseKey: cfg.chavePublica, versao: VERSAO_API, gateway: GATEWAY });
});

async function diagnostico(cfg, faltando) {
  const r = {
    versao: VERSAO_API,
    fuso_servidor: Intl.DateTimeFormat().resolvedOptions().timeZone,
    hora_servidor: new Date().toLocaleString('pt-BR'),
    variaveis: {
      SUPABASE_URL: Boolean(cfg.supabaseUrl),
      SUPABASE_PUBLISHABLE_KEY: Boolean(cfg.chavePublica),
      SUPABASE_SECRET_KEY: Boolean(cfg.chaveSecreta),
      CHAVE_CRIPTOGRAFIA: cfg.chaveCripto.length >= 32,
      APP_URL: cfg.appUrl || null,
      MODO_DEMONSTRACAO: cfg.demonstracao,
    },
    modo: faltando.length ? (emDemonstracao(cfg) ? 'demonstracao' : 'configuracao_pendente') : 'producao',
    pendencias: faltando,
    webhook: cfg.appUrl ? `${cfg.appUrl}/api/webhook` : null,
    supabase: null,
  };
  if (!cfg.supabaseUrl || !cfg.chaveSecreta || !cfg.chavePublica) return r;
  const sb = criarSupabase(cfg);
  const s = { alcancavel: false, chave_publica_ok: false, chave_secreta_ok: false, schema_aplicado: false };
  try {
    await sb.saude();
    s.alcancavel = true;
    s.chave_publica_ok = true;
  } catch (e) {
    s.alcancavel = e.status > 0;
    s.erro_chave_publica = e.status || 'sem resposta';
  }
  try {
    const d = await sb.rpc('srv_diagnostico');
    Object.assign(s, { chave_secreta_ok: true, schema_aplicado: true }, d);
  } catch (e) {
    if (e.status === 401 || e.status === 403) s.erro_chave_secreta = e.status;
    else if (e.status === 404) s.chave_secreta_ok = true; // chave aceita, função ausente: migration não aplicada
    else s.erro = e.status || 'sem resposta';
  }
  if (s.schema_aplicado) {
    // Leitura de verdade com a chave secreta (é o que o cadastro e a telefonia fazem).
    try {
      await sb.ler('perfis', 'select=id&limit=1');
      s.leitura_backend_ok = true;
    } catch (e) {
      s.leitura_backend_ok = false;
      s.erro_leitura_backend = e.status || 'sem resposta';
    }
    const problemas = [];
    if (!s.leitura_backend_ok || s.permissoes_backend === false || s.permissoes_backend === undefined) {
      problemas.push('O backend está sem permissão nas tabelas: rode supabase/migrations/0002_permissoes_backend.sql no SQL Editor.');
    }
    if (s.permissoes_navegador === false) problemas.push('O navegador está sem leitura em algumas tabelas: rode a migration 0001 de novo num projeto limpo.');
    if (!(s.admins_ativos > 0)) problemas.push('Nenhum administrador ativo: siga a etapa 1.6 do guia de implantação.');
    // Integração Dashy (migration 0004). Não impede o uso da Discadora.
    try {
      s.dashy = await sb.rpc('srv_dashy_diagnostico');
      if (!s.dashy.pg_net || !s.dashy.job_dashy) s.dashy.aviso = 'Envio noturno ao Dashy sem agendador: habilite pg_net e pg_cron e rode a migration 0004 de novo.';
    } catch (e) {
      s.dashy = { aplicado: false, aviso: e.status === 404 ? 'Integração Dashy ainda não instalada: rode supabase/migrations/0004_integracao_dashy.sql.' : `erro ${e.status || 'sem resposta'}` };
    }
    s.problemas = problemas;
  }
  r.supabase = s;
  r.pronto = !faltando.length && s.schema_aplicado && s.chave_publica_ok && (s.admins_ativos || 0) > 0
    && s.leitura_backend_ok === true && s.permissoes_backend === true && s.permissoes_navegador !== false;
  return r;
}
