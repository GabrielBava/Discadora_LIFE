// Constantes de domínio da Discadora Life (Preditiva & Manual).
// Os códigos batem com os tipos do schema (supabase/migrations/0001_schema.sql).

export const VERSAO = '1.0.0';

// O modo (simulação ou produção) é decidido ao abrir a página, pela rota
// /api/config: sem ela (site estático ou local) roda a simulação.

// metadata.gateway das ligações e do webhook (o mesmo do backend: api/_lib/ambiente.js).
// Diferente do "discadora-life" da extensão v1.x, para as duas não se misturarem.
export const GATEWAY_WEBHOOK = 'discadora-preditiva';

export const TABULACOES = [
  { codigo: 'conversou', rotulo: 'Conversou', dica: 'Falou com o lead, sem agendamento', contato: true, tecla: '1' },
  { codigo: 'agendou', rotulo: 'Agendou', dica: 'Reunião ou retorno marcado', contato: true, tecla: '2' },
  { codigo: 'descartar', rotulo: 'Descartar', dica: 'Sem interesse ou fora do perfil', contato: true, tecla: '3' },
  { codigo: 'nao_atendeu', rotulo: 'Não atendeu', dica: 'Caixa postal, silêncio ou ninguém', contato: false, tecla: '4' },
];
export const TABULACAO = Object.fromEntries(TABULACOES.map((t) => [t.codigo, t]));

// Retorno do PABX (derivado do hangupCause da Api4Com).
export const RETORNOS = {
  atendida: { rotulo: 'Atendida', curto: 'Atendida' },
  caixa_postal: { rotulo: 'Caixa postal', curto: 'Caixa postal' },
  ocupado: { rotulo: 'Ocupado', curto: 'Ocupado' },
  nao_atende: { rotulo: 'Não atende', curto: 'Não atende' },
  numero_invalido: { rotulo: 'Número não encontrado', curto: 'Nº inválido' },
  cancelada: { rotulo: 'Cancelada', curto: 'Cancelada' },
  tempo_expirado: { rotulo: 'Tempo expirado', curto: 'Tempo expirado' },
  falha: { rotulo: 'Falha na chamada', curto: 'Falha' },
};
export const ORDEM_RETORNOS = ['atendida', 'caixa_postal', 'nao_atende', 'ocupado', 'numero_invalido', 'tempo_expirado', 'cancelada', 'falha'];

export const STATUS_LEAD = {
  novo: 'Novo',
  em_tentativa: 'Em tentativa',
  contatado: 'Contatado',
  agendado: 'Agendado',
  descartado: 'Descartado',
  invalido: 'Número inválido',
  transbordo: 'Transbordo',
};

export const TRAVAS = {
  nao_ligar: 'Não ligar',
  nao_perturbe: 'Não Me Perturbe',
  numero_invalido: 'Número inválido',
};

export const MOTIVOS_PAUSA = [
  { codigo: 'cafe', rotulo: 'Café', limiteMin: 15 },
  { codigo: 'banheiro', rotulo: 'Banheiro', limiteMin: 10 },
  { codigo: 'almoco', rotulo: 'Almoço', limiteMin: 60 },
  { codigo: 'feedback', rotulo: 'Feedback / reunião', limiteMin: 30 },
  { codigo: 'treinamento', rotulo: 'Treinamento', limiteMin: 60 },
  { codigo: 'problema_tecnico', rotulo: 'Problema técnico', limiteMin: null },
  { codigo: 'aguardando_play', rotulo: 'Aguardando Play', sistema: true },
  { codigo: 'queda_conexao', rotulo: 'Queda de conexão', sistema: true },
  { codigo: 'erro_telefonia', rotulo: 'Erro de telefonia', sistema: true },
];
export const MOTIVO_PAUSA = Object.fromEntries(MOTIVOS_PAUSA.map((m) => [m.codigo, m]));

export const TURNOS = [
  { codigo: 'manha', rotulo: 'Manhã', inicio: '08:00', fim: '12:00' },
  { codigo: 'tarde', rotulo: 'Tarde', inicio: '12:00', fim: '17:00' },
  { codigo: 'fim_dia', rotulo: 'Fim do dia', inicio: '17:00', fim: '20:00' },
];
export const TURNO = Object.fromEntries(TURNOS.map((t) => [t.codigo, t]));

export const ESTADOS_OPERADOR = {
  offline: 'Offline',
  pausado: 'Pausado',
  disponivel: 'Disponível',
  discando: 'Discando',
  em_ligacao: 'Em ligação',
  pos_atendimento: 'Pós-atendimento',
};

// DDDs válidos do Brasil: UF e fuso (minutos em relação a UTC). Sem horário de verão desde 2019.
export const DDDS = {
  11: ['SP', -180], 12: ['SP', -180], 13: ['SP', -180], 14: ['SP', -180], 15: ['SP', -180], 16: ['SP', -180], 17: ['SP', -180], 18: ['SP', -180], 19: ['SP', -180],
  21: ['RJ', -180], 22: ['RJ', -180], 24: ['RJ', -180], 27: ['ES', -180], 28: ['ES', -180],
  31: ['MG', -180], 32: ['MG', -180], 33: ['MG', -180], 34: ['MG', -180], 35: ['MG', -180], 37: ['MG', -180], 38: ['MG', -180],
  41: ['PR', -180], 42: ['PR', -180], 43: ['PR', -180], 44: ['PR', -180], 45: ['PR', -180], 46: ['PR', -180],
  47: ['SC', -180], 48: ['SC', -180], 49: ['SC', -180],
  51: ['RS', -180], 53: ['RS', -180], 54: ['RS', -180], 55: ['RS', -180],
  61: ['DF', -180], 62: ['GO', -180], 63: ['TO', -180], 64: ['GO', -180], 65: ['MT', -240], 66: ['MT', -240], 67: ['MS', -240], 68: ['AC', -300], 69: ['RO', -240],
  71: ['BA', -180], 73: ['BA', -180], 74: ['BA', -180], 75: ['BA', -180], 77: ['BA', -180], 79: ['SE', -180],
  81: ['PE', -180], 82: ['AL', -180], 83: ['PB', -180], 84: ['RN', -180], 85: ['CE', -180], 86: ['PI', -180], 87: ['PE', -180], 88: ['CE', -180], 89: ['PI', -180],
  91: ['PA', -180], 92: ['AM', -240], 93: ['PA', -180], 94: ['PA', -180], 95: ['RR', -240], 96: ['AP', -180], 97: ['AM', -240], 98: ['MA', -180], 99: ['MA', -180],
};
export const FUSO_BRASILIA = -180;

// Padrão rígido da planilha de importação (cabeçalho exato, nesta ordem).
export const COLUNAS_IMPORTACAO = ['nome', 'telefone', 'email', 'campanha', 'origem', 'observacao'];
export const MAX_LINHAS_IMPORTACAO = 5000;

// Limites da Api4Com por minuto (documentação oficial).
export const LIMITES_API4COM = {
  'POST /calls': 15,
  'POST /calls/hangup': 30,
  'GET /calls': 15,
};

export const HEARTBEAT = { intervaloSeg: 15, limiteSeg: 45 };

// Regras padrão de uma campanha nova (iguais aos defaults do schema).
export const CAMPANHA_PADRAO = {
  ativa: true,
  script: 'Oi, {primeiro_nome}! Aqui é {sdr}, do Grupo Life. Vi que você chegou até a gente por {origem}. Tem dois minutinhos?',
  turnos: ['manha', 'tarde', 'fim_dia'],
  max_tentativas: 6,
  max_por_turno_dia: 1,
  intervalo_min_minutos: 120,
  toque_seg: 30,
  pos_atendimento_seg: 0,
  tarifa_tentativa: 0.41,
  tarifa_caixa_postal: 0,
  tarifa_atendida: 0,
  tarifa_minuto: 0.12,
  franquia_seg: 30,
  incremento_seg: 6,
  sl_custo_max_sem_contato: 2.5,
  sl_max_caixa_postal_seguidas: 3,
  sl_usar_recomendacao: false,
  custo_mensagem: 0.35,
  taxa_resposta_mensagem: 0.10,
  mensagem_transbordo: 'Oi, {primeiro_nome}! Tentei falar com você por telefone sobre {campanha}. Posso te explicar por aqui mesmo?',
};

export const CONFIG_PADRAO = {
  id: 'geral',
  custo_hora_sdr: 20,
  bina_alerta: { atencao: 0.15, critico: 0.3, amostra_minima: 20 },
  janelas_ddd: { inicio: '08:00', fim: '20:00', excecoes: {} },
};

// Chaves aceitas no script e na mensagem de transbordo.
export const CHAVES_SCRIPT = ['primeiro_nome', 'nome', 'sdr', 'campanha', 'origem'];
