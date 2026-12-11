// Conversão entre as linhas do Supabase (timestamptz em ISO, nomes do schema)
// e os registros da aplicação (datas em ms, nomes usados desde o MVP).
// Sem DOM: roda no navegador (modo produção) e nas rotas /api da Vercel.

import { chaveDia, diaDeChave } from '../util.js';
import { CONFIG_PADRAO } from '../config.js';

// Nome na aplicação -> tabela no Supabase.
export const TABELA_SQL = {
  usuarios: 'perfis',
  campanhas: 'campanhas',
  bases: 'bases',
  leads: 'leads',
  chamadas: 'chamadas',
  eventos: 'eventos_lead',
  pausas: 'pausas',
  sessoes: 'sessoes',
  estado_operador: 'operador_estado',
  transbordo: 'transbordo',
  fechamentos: 'fechamentos',
};
export const TABELA_APP = Object.fromEntries(Object.entries(TABELA_SQL).map(([app, sql]) => [sql, app]));

// Colunas timestamptz (ISO <-> ms).
const TEMPOS = {
  usuarios: ['criado_em', 'atualizado_em', 'token_validado_em'],
  campanhas: ['criado_em', 'atualizado_em'],
  bases: ['criado_em'],
  leads: ['ultima_tentativa_em', 'proxima_tentativa_em', 'devolvido_em', 'agendado_para', 'reservado_ate', 'criado_em', 'atualizado_em'],
  chamadas: ['iniciada_em', 'atendida_em', 'encerrada_em', 'popup_aberto_em', 'agendado_para', 'tabulado_em'],
  eventos: ['criado_em'],
  pausas: ['inicio', 'fim'],
  sessoes: ['iniciada_em', 'ultimo_heartbeat', 'encerrada_em'],
  estado_operador: ['desde'],
  transbordo: ['criado_em', 'tratado_em'],
  fechamentos: ['fechado_em'],
};

// Colunas date (AAAA-MM-DD <-> ms do início do dia local).
const DATAS = { fechamentos: ['dia'] };

// Colunas numeric (o PostgREST já manda número; a conversão é só por garantia).
const NUMEROS = {
  campanhas: ['tarifa_tentativa', 'tarifa_caixa_postal', 'tarifa_atendida', 'tarifa_minuto', 'sl_custo_max_sem_contato', 'custo_mensagem', 'taxa_resposta_mensagem'],
  leads: ['custo_acumulado'],
  chamadas: ['custo'],
  transbordo: ['custo_no_momento'],
};

// Colunas que o navegador pode gravar direto (o resto passa por RPC ou backend).
export const COLUNAS_GRAVAVEIS = {
  campanhas: ['id', 'nome', 'ativa', 'script', 'turnos', 'max_tentativas', 'max_por_turno_dia', 'intervalo_min_minutos', 'toque_seg',
    'pos_atendimento_seg', 'tarifa_tentativa', 'tarifa_caixa_postal', 'tarifa_atendida', 'tarifa_minuto', 'franquia_seg', 'incremento_seg',
    'sl_custo_max_sem_contato', 'sl_max_caixa_postal_seguidas', 'sl_usar_recomendacao', 'custo_mensagem', 'taxa_resposta_mensagem', 'mensagem_transbordo'],
};

const paraMs = (v) => {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};
const paraIso = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const ms = typeof v === 'number' ? v : Date.parse(v);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};

// Linha do Supabase -> registro da aplicação.
export function daLinha(tabela, linha) {
  if (!linha) return linha;
  const r = { ...linha };
  for (const c of TEMPOS[tabela] || []) if (c in r) r[c] = paraMs(r[c]);
  for (const c of DATAS[tabela] || []) if (c in r) r[c] = r[c] ? diaDeChave(String(r[c]).slice(0, 10)) : null;
  for (const c of NUMEROS[tabela] || []) if (c in r && r[c] !== null) r[c] = Number(r[c]);
  if (tabela === 'estado_operador') r.id = r.usuario_id; // o MVP usa id = usuário
  if (tabela === 'leads' && !Array.isArray(r.travas)) r.travas = [];
  return r;
}

// Registro da aplicação -> linha para o Supabase (só as colunas pedidas).
export function paraLinha(tabela, registro, colunas = null) {
  const r = {};
  for (const [k, v] of Object.entries(registro || {})) {
    if (colunas && !colunas.includes(k)) continue;
    if (k.startsWith('_')) continue;
    r[k] = v;
  }
  for (const c of TEMPOS[tabela] || []) if (c in r) r[c] = paraIso(r[c]);
  for (const c of DATAS[tabela] || []) if (c in r) r[c] = r[c] === null ? null : chaveDia(typeof r[c] === 'number' ? r[c] : Date.parse(r[c]));
  return r;
}

// configuracoes (chave/valor) -> objeto de configuração da aplicação.
export function configDasLinhas(linhas) {
  const c = { ...CONFIG_PADRAO };
  for (const l of linhas || []) c[l.chave] = l.valor;
  c.id = 'geral';
  return c;
}

export const CHAVES_CONFIG = ['custo_hora_sdr', 'bina_alerta', 'janelas_ddd'];

export const msParaIso = paraIso;
export const isoParaMs = paraMs;
