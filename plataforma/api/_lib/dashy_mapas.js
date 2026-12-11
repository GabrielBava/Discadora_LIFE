// Tabelas de tradução da integração com o Dashy CRM: nomes dos pipelines e
// das etapas (o Dashy guarda só os códigos), telefone e a atividade que cada
// tabulação da Discadora vira no Dashy (mesmos textos da extensão v1.9).

export const PIPELINES = {
  'lb-vida': 'Life Brasil · Seguro de Vida',
  'lb-franquia': 'Life Brasil · Franquia',
  'lb-consorcio': 'Life Brasil · Consórcio',
  'lb-investimento': 'Life Brasil · Investimento',
  'lb-sep': 'Life Brasil · SEP',
  'lb-re': 'Life Brasil · R.E.',
  'lb-b2b': 'Life Brasil · B2B Seguros',
  'lb-sdr': 'Life Brasil · SDR',
  'lb-cs': 'Life Brasil · CS',
  'lb-aceleradora': 'Life Brasil · Aceleradora',
  'lb-corporate': 'Life Brasil · Corporate',
  'lb-planejamento': 'Life Brasil - Planejamento - Hyperion',
  'lb-planejamento-squad-02': 'Planejamento - Squad 02',
  'lb-acerta-h': 'Acerta H · Recrutamento & Seleção',
  'mkt-acoes': 'Ações marketing',
  'lb-outbound': 'Life Brasil · Outbound',
  'lb-lideres': 'Life Brasil · Líderes',
};

// Etapas padrão do Dashy (pipelines sem lista própria).
const PADRAO = {
  novo: 'Novo lead', contato: 'Em contato', qualificado: 'Qualificado', reuniao: 'Reunião agendada',
  proposta: 'Proposta', ganho: 'Fechado ganho', perdido: 'Perdido',
};

// Etapas dos pipelines da Life (iguais na maioria; as diferenças ficam em AJUSTES).
const LIFE = {
  eco_recebido: 'ECO recebido', mailing: 'Mailing', lead_lista: 'Lead', lead: 'Lead', cadencia: 'Cadência',
  contato: 'Contato', v1_agendada: 'V1 agendada', v1_realizada: 'V1 realizada', v2_agendada: 'V2 agendada',
  v2_realizada: 'V2 realizada', v2_agendada_cof: 'V2 agendada + envio COF', v2_realizada_duvidas_cof: 'V2 realizada + dúvidas COF',
  negociacao: 'Negociação', fechamento_contrato: 'Fechamento contrato', eco_realizada: 'ECO realizada', perdido: 'Perdido',
  candidaturas: 'Candidaturas', entrevista_agendada: 'Entrevista RH Agendada', entrevista_realizada: 'Entrevista Realizada',
  siane: 'Entrevista SIANE', proposta_enviada: 'Proposta enviada', proposta_aceita: 'Proposta aceita', fechamento_posicao: 'Contrato',
  mkt_mailing: 'Mailing', mkt_lead: 'Lead', mkt_retorno: 'Retorno', mkt_redirecionar: 'Redirecionar', mkt_lixo: 'Lixo',
};
const COM_LISTA_LIFE = new Set(['lb-vida', 'lb-cs', 'lb-franquia', 'lb-consorcio', 'lb-investimento', 'lb-sdr', 'lb-b2b',
  'lb-aceleradora', 'lb-corporate', 'lb-sep', 'lb-re', 'lb-planejamento', 'lb-acerta-h', 'lb-outbound', 'mkt-acoes']);
const AJUSTES = {
  'lb-franquia': { v1_realizada: 'V1 realizada + envio COF' },
  'lb-acerta-h': { lead: 'Hunting', contato: 'Abordados' },
  'lb-outbound': { contato: 'Contato iniciado e não completado' },
};

const humanizar = (t) => {
  const s = String(t || '').replace(/[_-]+/g, ' ').trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
};

export function nomePipeline(id) {
  return PIPELINES[id] || humanizar(id) || null;
}

export function rotuloEtapa(pipelineId, etapaId) {
  if (!etapaId) return null;
  const p = /^lb-planejamento/.test(pipelineId || '') ? 'lb-planejamento' : pipelineId;
  return AJUSTES[p]?.[etapaId]
    || (COM_LISTA_LIFE.has(p) ? LIFE[etapaId] : PADRAO[etapaId])
    || LIFE[etapaId] || PADRAO[etapaId] || humanizar(etapaId);
}

// Telefone do lead no Dashy: fica no campo livre "extra", com vários nomes.
const CAMPOS_TELEFONE = ['telefone', 'Telefone', 'telefone1', 'celular', 'Celular', 'whatsapp', 'WhatsApp', 'phone', 'Phone', 'telefone2', 'telefone3'];
const CAMPOS_EMAIL = ['email', 'E-mail', 'Email', 'e-mail'];

export function telefoneE164(bruto) {
  let d = String(bruto || '').replace(/\D/g, '');
  if (!d) return null;
  d = d.replace(/^0+/, '');
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  if (d.length === 11 && d[2] !== '9') return null; // celular sem o 9
  if (d.length !== 10 && d.length !== 11) return null;
  if (d[0] === '0' || d[1] === '0') return null;
  return `+55${d}`;
}

export function contatoDoExtra(extra) {
  const e = extra && typeof extra === 'object' ? extra : {};
  let bruto = null;
  let telefone = null;
  for (const campo of CAMPOS_TELEFONE) {
    const v = e[campo];
    if (v === undefined || v === null || String(v).trim() === '') continue;
    if (!bruto) bruto = String(v).trim().slice(0, 40);
    const n = telefoneE164(v);
    if (n) { telefone = n; bruto = String(v).trim().slice(0, 40); break; }
  }
  const email = CAMPOS_EMAIL.map((c) => e[c]).find((v) => typeof v === 'string' && v.includes('@')) || null;
  return { telefone, telefone_bruto: bruto, email: email ? email.trim().slice(0, 160) : null };
}

// Todos os telefones do lead (para achar o lead de uma ligação).
export function telefonesDoExtra(extra) {
  const e = extra && typeof extra === 'object' ? extra : {};
  return [...new Set(CAMPOS_TELEFONE.map((c) => telefoneE164(e[c])).filter(Boolean))];
}
export const CAMPOS_TELEFONE_BUSCA = CAMPOS_TELEFONE;

// Lead do Dashy -> linha de dashy_leads.
export function linhaLead(usuarioId, l, agoraIso) {
  const contato = contatoDoExtra(l.extra);
  const ms = Number(l.updated_at_ms);
  const valor = Number(l.value);
  return {
    usuario_id: usuarioId,
    dashy_id: String(l.id),
    nome: String(l.name || '').slice(0, 200),
    empresa: l.company ? String(l.company).slice(0, 200) : null,
    telefone: contato.telefone,
    telefone_bruto: contato.telefone_bruto,
    email: contato.email,
    origem: l.source ? String(l.source).slice(0, 120) : null,
    etapa_id: l.stage ? String(l.stage).slice(0, 80) : null,
    etapa: rotuloEtapa(l.pipeline_id, l.stage),
    pipeline_id: l.pipeline_id ? String(l.pipeline_id).slice(0, 80) : null,
    pipeline: nomePipeline(l.pipeline_id),
    valor: Number.isFinite(valor) ? Math.round(valor * 100) / 100 : null,
    dono: l.owner ? String(l.owner).slice(0, 120) : null,
    criado_em: l.created_at || null,
    atualizado_em: Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : (l.created_at || null),
    lido_em: agoraIso,
  };
}

// Tabulação da Discadora -> atividade (e próxima ação) no Dashy.
export const ATIVIDADES = {
  nao_atendeu: { titulo: 'Tentativa Ligação - Não Atendeu', proxima: 'Nova Tentativa - Ligação', rotulo: 'Não atendeu' },
  conversou: { titulo: 'Tentativa Ligação - Atendeu', proxima: 'Retornar Contato - Ligação', rotulo: 'Conversou' },
  agendou: { titulo: 'Agendou', proxima: 'Confirmação Agenda', rotulo: 'Agendou' },
  descartar: { titulo: 'Ligação - Atendeu - Descartado', proxima: 'Preenchimento NQ', rotulo: 'Descartado' },
};

const FUSO = 'America/Sao_Paulo';
export const dataHoraBr = (iso) => new Date(iso).toLocaleString('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function duracaoTexto(seg) {
  const s = Math.max(0, Math.round(Number(seg) || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function descricaoAtividade(r) {
  const linhas = [];
  const modo = r.modo === 'preditiva' ? 'discagem preditiva' : 'discagem manual';
  linhas.push(`Ligação pela Discadora Life (${modo}) em ${dataHoraBr(r.ligada_em || r.tabulado_em)}.`);
  if (r.tabulacao === 'nao_atendeu') linhas.push('Sem resposta.');
  else if (r.duracao_seg) linhas.push(`Duração: ${duracaoTexto(r.duracao_seg)}.`);
  if (r.tabulacao === 'agendou' && r.agendado_para) linhas.push(`Reunião agendada para ${dataHoraBr(r.agendado_para)}.`);
  if (r.observacao) linhas.push(String(r.observacao));
  if (r.tabulado_por === 'sistema') linhas.push('(Tabulado automaticamente pela Discadora.)');
  return linhas.join('\n').slice(0, 1500);
}

// Data da próxima ação: a reunião (Agendou), a próxima tentativa da Discadora
// ou, se já passou, o próximo dia útil às 9h.
export function quandoProximaAcao(r, agora = Date.now()) {
  const candidatos = [r.tabulacao === 'agendou' ? r.agendado_para : null, r.proxima_tentativa_em]
    .map((x) => (x ? Date.parse(x) : NaN))
    .filter((t) => Number.isFinite(t) && t > agora + 5 * 60_000);
  if (candidatos.length) return candidatos[0];
  const d = new Date(agora);
  d.setDate(d.getDate() + 1);
  while (d.getDay() === 0 || d.getDay() === 6) d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0); // o backend roda no fuso de Brasília (ambiente.js)
  return d.getTime();
}
