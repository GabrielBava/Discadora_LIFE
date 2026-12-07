// Painel da Discadora LIFE.
// Fluxo: importar planilha -> (opcional) filtrar por etapa -> ligar para o próximo lead.
// Depois de cada ligação o usuário registra "Não atendeu" (já liga para o próximo) ou
// "Atendeu" (anota o que foi falado). A Discadora nunca desliga: quem desliga é o
// usuário no Webphone (ou a Api4Com, ex.: caixa postal). Data/hora, resultado e anotação
// vão para a planilha.
// Modo automático (opcional): a Discadora acompanha a ligação pela lista de chamadas da
// Api4Com (GET /calls). Quando ela termina, registra "Atendeu" (motivo NORMAL_CLEARING) ou
// "Não atendeu" (caixa postal, cancelada, ocupado...) e liga para o próximo. Também sem
// desligar nada: só segue quando a ligação já terminou.

// O mesmo painel roda de três jeitos:
// - Planilhas Google (Apps Script): lê os leads da planilha, grava os registros nas
//   colunas ao lado e liga pelo servidor do Google (google.script.run).
// - Site (Vercel): importa .xlsx/.csv; as ligações passam pelas funções /api/*,
//   porque o navegador bloqueia chamadas diretas para a API da Api4Com (CORS).
// - Extensão do Chrome: importa .xlsx/.csv e chama a Api4Com direto.
const MODO_GOOGLE = Boolean(globalThis.google?.script?.run);
const EH_EXTENSAO = !MODO_GOOGLE && Boolean(globalThis.chrome?.runtime?.id);
// Versão da tela. Na Planilha Google, precisa ser igual ao VERSAO do Codigo.gs.
const VERSAO = '1.9.0';
const API4COM = 'https://api.api4com.com/api/v1';
const URL_DISCAR = '/api/discar'; // só no site; a extensão chama a Api4Com direto
const URL_LOGIN = EH_EXTENSAO ? `${API4COM}/users/login` : '/api/login';

// Chama uma função do Codigo.gs (só no modo Planilhas Google)
function servidor(funcao, ...args) {
  return new Promise((ok, falha) => {
    google.script.run.withSuccessHandler(ok).withFailureHandler(falha)[funcao](...args);
  });
}

// Onde a lista, a posição e a configuração ficam salvas (só neste navegador)
const armazenamento = EH_EXTENSAO ? chrome.storage.local : {
  async get(chaves) {
    const r = {};
    for (const k of chaves) {
      const v = localStorage.getItem('discadora:' + k);
      if (v !== null) r[k] = JSON.parse(v);
    }
    return r;
  },
  async set(valores) {
    for (const [k, v] of Object.entries(valores)) localStorage.setItem('discadora:' + k, JSON.stringify(v));
  },
};

// Ramal padrão. O token padrão NÃO fica aqui: no site ele está na variável de
// ambiente API4COM_TOKEN da Vercel e é usado pela função /api/discar.
const CONFIG_PADRAO = {
  ramal: '1204', token: '', dashyTarefa: true, dashySeletorCard: '', modoTeste: false, ponteUrl: '',
  dashyXpNota: {}, consultor: '', modelosWhatsapp: null, contagemDesde: '2026-09-01',
};

// Dashy CRM (só na extensão): tarefa de nova tentativa quando o lead não atende
const TITULO_TAREFA_DASHY = 'Ligação - Nova Tentativa';
// Atividade registrada no Dashy para cada resultado: título do evento e título da próxima ação
const ATIVIDADES_DASHY = {
  'Não atendeu': { titulo: 'Tentativa Ligação - Não Atendeu', proxima: 'Nova Tentativa - Ligação' },
  Atendeu: { titulo: 'Tentativa Ligação - Atendeu', proxima: 'Retornar Contato - Ligação' },
  Agendou: { titulo: 'Agendou', proxima: 'Confirmação Agenda' },
  Descartado: { titulo: 'Ligação - Atendeu - Descartado', proxima: 'Preenchimento NQ' },
  WhatsApp: { titulo: 'WhatsApp', proxima: 'Nova mensagem encaminhada' },
};
// Horários da próxima ação: de 30 em 30 minutos, das 08:00 às 20:00 (os que o Dashy oferece)
const HORARIOS_PROXIMA = Array.from({ length: 25 }, (_, i) => `${String(8 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);

// Modelos de WhatsApp padrão. O usuário cria, edita e apaga os dele (engrenagem na caixa do WhatsApp).
const MODELOS_WPP = [
  ['salvar', 'Salvar contato', '{saudacao}, {primeiro_nome}! Aqui é {meu_nome}, do Grupo Life Brasil. Salva meu contato para a gente conversar por aqui. 😊'],
  ['primeiro', 'Primeiro contato', 'Olá, {primeiro_nome}, tudo bem? Sou {meu_nome}, do Grupo Life Brasil. Vi seu interesse em {campanha} e tentei te ligar agora há pouco. Qual o melhor horário para conversarmos?'],
  ['reativacao', 'Reativação', 'Oi, {primeiro_nome}! {meu_nome} do Grupo Life Brasil aqui. Faz um tempo que falamos sobre {campanha}. Ainda faz sentido para você? Posso te ligar hoje?'],
  ['v1', 'V1 (reunião)', 'Oi, {primeiro_nome}! Tentei te ligar para falarmos da nossa reunião. Qual o melhor horário para conversarmos rapidinho?'],
  ['cadencia', 'Cadência', 'Oi, {primeiro_nome}, tudo bem? Tentei falar com você por telefone. Quando puder, me responde por aqui que eu te ligo no melhor horário.'],
];
// Chaves que o modelo troca pelos dados do lead ({nome} e {consultor} das versões antigas continuam valendo)
const CHAVES_WPP = {
  primeiro_nome: 'Primeiro nome', nome_completo: 'Nome completo', telefone: 'Telefone', etapa: 'Etapa',
  campanha: 'Campanha', meu_nome: 'Meu nome', saudacao: 'Saudação',
};
const DESCRICAO_WPP_DASHY = 'Mensagem encaminhada no WhatsApp';
// (acharAbaDashy, conversarComDashy e conversaDashy ficam em dashy-conexao.js)
// Senha que libera as Configurações (guardada só como SHA-256)
const HASH_SENHA_CONFIG = 'e68adee72e4d3c421f15cc33523be1c38208e4489b91d5e426503d99c5a7d790';
const SEM_ETAPA = '(sem etapa)';
const TITULOS_REGISTRO = {
  ligadoEm: 'Data/hora da ligação', resultado: 'Resultado', anotacao: 'Anotação', agendamento: 'Reunião agendada',
};
// Dados da ligação que a Api4Com devolve (GET /calls), em colunas criadas quando chegam
const TITULOS_LIGACAO = {
  id: 'ID da ligação', ramal: 'Ramal', inicio: 'Início da ligação', fim: 'Fim da ligação',
  duracao: 'Duração', motivo: 'Motivo do desligamento', gravacao: 'Gravação',
};
// hangup_cause da Api4Com (developers.api4com.com/call-status-codes) e outros do FreeSWITCH
const MOTIVOS_API4COM = {
  NORMAL_CLEARING: 'Atendida', USER_BUSY: 'Ocupado', UNALLOCATED_NUMBER: 'Número não encontrado',
  NUMBER_CHANGED: 'Caixa postal', ORIGINATOR_CANCEL: 'Cancelada', ALLOTTED_TIMEOUT: 'Tempo expirado',
  NO_ANSWER: 'Sem resposta', NO_USER_RESPONSE: 'Sem resposta', CALL_REJECTED: 'Rejeitada',
  SUBSCRIBER_ABSENT: 'Fora de área ou desligado', NORMAL_TEMPORARY_FAILURE: 'Falha temporária',
  RECOVERY_ON_TIMER_EXPIRE: 'Tempo expirado', INVALID_NUMBER_FORMAT: 'Número inválido',
  DESTINATION_OUT_OF_ORDER: 'Destino fora de serviço', NORMAL_UNSPECIFIED: 'Encerrada', MEDIA_TIMEOUT: 'Falha de áudio',
};
// Como cada resultado abre a caixa de anotação
const MODOS_ANOTACAO = {
  Atendeu: { titulo: 'Atendeu', rotulo: 'O que foi falado?', exemplo: 'Ex.: tem interesse, pediu retorno na sexta às 10h.' },
  Agendou: { titulo: 'Agendou reunião', rotulo: 'Observação (opcional)', exemplo: 'Ex.: reunião por vídeo com o casal.' },
  Descartado: { titulo: 'Descartar lead', rotulo: 'Por que foi descartado?', exemplo: 'Ex.: não tem interesse; número errado.' },
};

// Dados salvos
const estado = {
  arquivo: '',
  cabecalho: null,           // títulos originais da planilha (ou null se ela não tinha)
  colRegistro: {},           // em que coluna da planilha original estavam os registros
  contatos: [],              // um por linha da planilha (inclusive linhas sem telefone)
  atual: -1,                 // índice do lead em atendimento
  ultimaChamada: '',         // id da última ligação (para encerrar antes da próxima)
  proximaAcao: null,         // { data: 'AAAA-MM-DD', hora: 'HH:MM' } fixada pelo usuário
  filtroEtapa: '',           // '' = todas as etapas
  ignoradas: 0,
  naoLigar: {},              // telefones marcados para não ligar: { '11999998888': { nome, em } }
  modoAuto: false,           // modo automático ligado
  tema: 'claro',             // 'claro' ou 'laranja'
  config: { ...CONFIG_PADRAO },
};
// Estado só da tela
const tela = {
  wpp: false,           // caixa do WhatsApp aberta
  discando: false, anotando: false, mensagem: null, tokenNoServidor: false, configLiberada: false,
  gravando: false,      // gravando um resultado (trava contra clique duplo)
  dashy: null,          // último aviso da integração com o Dashy { texto, tipo, contato? }
  ponte: null,          // Planilha Google: situação da ponte com o Dashy (feita pela extensão no PC)
  lendoDashy: false,    // lendo o pipeline do Dashy
  erroConsulta: '',     // não deu para consultar as ligações na Api4Com (GET /calls)
  editandoModelo: null, // modelo de WhatsApp aberto no editor ({ id } ou 'novo')
  modelos: false,       // editor de modelos de WhatsApp aberto
  contando: null,       // lead cujas tentativas estão sendo contadas
};

const $ = (id) => document.getElementById(id);

// ---------- Planilha -> contatos ----------

const semAcento = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

// Regras em ordem de prioridade: "Nome da campanha" vira campanha, "Status do lead"
// vira etapa, "Telefone" ganha de "Contato", e e-mail/ID nunca viram telefone.
const REGRAS_COLUNAS = [
  ['campanha', /campanha|campaign/],
  ['etapa', /etapa|status|estagio|fase|stage|funil/],
  ['nome', /\bnome\b|\bname\b/],
  ['telefone', /telefone|fone|celular|phone|whats|\btel\b/],
  ['telefone', /numero|contato/, /e-?mail|\bid\b/],
  ['nome', /lead|cliente/, /e-?mail|\bid\b/],
];
const POSICAO_MODELO = { nome: 0, telefone: 1, etapa: 2, campanha: 3 };

function montarContatos(linhas) {
  if (!linhas.length) throw new Error('A planilha está vazia.');

  const titulos = linhas[0].map(semAcento);
  const usadas = new Set();

  // Colunas de registro (vêm de uma planilha já exportada pela Discadora)
  const colRegistro = {};
  for (const [chave, titulo] of Object.entries(TITULOS_REGISTRO)) {
    const i = titulos.indexOf(semAcento(titulo));
    if (i >= 0) { colRegistro[chave] = i; usadas.add(i); }
  }
  // Colunas com os dados da ligação (Api4Com) não são confundidas com nome/telefone
  for (const [chave, titulo] of Object.entries(TITULOS_LIGACAO)) {
    const i = titulos.indexOf(semAcento(titulo));
    if (i >= 0) { colRegistro['lig_' + chave] = i; usadas.add(i); }
  }

  const colunas = {};
  for (const [campo, re, exceto] of REGRAS_COLUNAS) {
    if (colunas[campo] !== undefined) continue;
    const i = titulos.findIndex((t, i) => !usadas.has(i) && re.test(t) && !exceto?.test(t));
    if (i >= 0) { colunas[campo] = i; usadas.add(i); }
  }

  const temCabecalho = Object.keys(colunas).length > 0;
  if (!temCabecalho) Object.assign(colunas, POSICAO_MODELO);
  if (colunas.telefone === undefined) {
    throw new Error('Não encontrei a coluna de telefone. Use o modelo: Nome, Telefone, Etapa, Campanha.');
  }

  const contatos = [];
  let ignoradas = 0;
  linhas.slice(temCabecalho ? 1 : 0).forEach((linha, posicao) => {
    const pegar = (i) => (i === undefined ? '' : linha[i] || '');
    const telefone = pegar(colunas.telefone);
    // Se a célula tiver mais de um telefone, usa o primeiro
    const numero = telefone.split(/[\/;|,]/)[0].replace(/\D/g, '');
    if (!numero) ignoradas++;

    const ligadoEmBruto = pegar(colRegistro.ligadoEm);
    const data = ligadoEmBruto ? Planilha.excelParaData(ligadoEmBruto) : null;
    const agendamentoBruto = pegar(colRegistro.agendamento);
    const reuniao = agendamentoBruto ? Planilha.excelParaData(agendamentoBruto) : null;
    contatos.push({
      nome: pegar(colunas.nome),
      telefone,
      numero,
      etapa: pegar(colunas.etapa),
      campanha: pegar(colunas.campanha),
      linha,
      ligadoEm: data ? data.getTime() : null,
      ligadoEmTexto: data ? '' : ligadoEmBruto,
      resultado: pegar(colRegistro.resultado),
      anotacao: pegar(colRegistro.anotacao),
      agendamento: reuniao ? reuniao.getTime() : null,
      agendamentoTexto: reuniao ? '' : agendamentoBruto,
      ligacao: ligacaoDaPlanilha(pegar, colRegistro),
      posicao, // linha de dados (0 = primeira depois do cabeçalho)
    });
  });
  return { cabecalho: temCabecalho ? linhas[0] : null, colRegistro, colTelefone: colunas.telefone, contatos, ignoradas };
}

// Dados da ligação já gravados na planilha (colunas "ID da ligação", "Motivo do desligamento"...)
function ligacaoDaPlanilha(pegar, col) {
  const id = String(pegar(col.lig_id)).trim();
  const motivo = String(pegar(col.lig_motivo)).trim();
  if (!id && !motivo) return null;
  const data = (v) => { const d = v ? Planilha.excelParaData(v) : null; return d ? d.getTime() : null; };
  const partes = String(pegar(col.lig_duracao)).trim().split(':').map(Number);
  const duracao = partes.every(Number.isFinite) ? partes.reduce((total, n) => total * 60 + n, 0) : 0;
  return {
    id, codigo: '', motivo: motivo || 'Encerrada', atendida: semAcento(motivo) === 'atendida', duracao,
    inicio: data(pegar(col.lig_inicio)), fim: data(pegar(col.lig_fim)), ramal: String(pegar(col.lig_ramal)),
    para: '', gravacao: String(pegar(col.lig_gravacao)),
  };
}

// ---------- Fila de ligações ----------

const etapaDe = (c) => c.etapa || SEM_ETAPA;
const ligado = (c) => Boolean(c.ligadoEm || c.ligadoEmTexto);
const trabalhado = (c) => Boolean(c.resultado) || ligado(c);
const contatoAtual = () => estado.contatos[estado.atual];

// Índices dos leads com telefone da etapa escolhida, na ordem da planilha
function fila() {
  const r = [];
  estado.contatos.forEach((c, i) => {
    if (c.numero && (!estado.filtroEtapa || etapaDe(c) === estado.filtroEtapa)) r.push(i);
  });
  return r;
}

// Telefone sem país e sem zeros na frente: é a chave da marcação "não ligar"
function chaveTelefone(numero) {
  let d = String(numero || '').replace(/\D/g, '').replace(/^0+/, '');
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  return d;
}
const naoLigar = (c) => Boolean(c?.numero && estado.naoLigar[chaveTelefone(c.numero)]);

// Próximo lead da etapa que ainda não foi trabalhado (pula os marcados para não ligar)
function proximoDaFila() {
  return fila().find((i) => i !== estado.atual && !trabalhado(estado.contatos[i]) && !naoLigar(estado.contatos[i]));
}

function etapas() {
  const contagem = new Map();
  for (const c of estado.contatos) {
    if (c.numero) contagem.set(etapaDe(c), (contagem.get(etapaDe(c)) || 0) + 1);
  }
  return contagem;
}

// ---------- Telefone ----------

// Formato internacional que a Api4Com usa: (11) 99999-8888 -> +5511999998888
function numeroInternacional(digitos) {
  let d = digitos.replace(/^0+/, '');
  if (d.length === 10 || d.length === 11) d = '55' + d; // só DDD + número: é do Brasil
  return '+' + d;
}

// Para exibir: 51981494541 -> (51) 98149-4541
function telefoneLegivel(c) {
  let d = c.numero.replace(/^0+/, '');
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return c.telefone;
}

const dataHora = (ms) => new Date(ms).toLocaleString('pt-BR', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});
const hora = (ms) => new Date(ms).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });

// ---------- Ligação ----------

// Respostas de POST /calls, conforme a documentação da Api4Com
function mensagemErroApi4com(status, detalhe = '') {
  const mensagens = {
    401: 'A Api4Com recusou o token (inválido, removido ou vencido). Atualize o token em Configurações.',
    402: 'O plano ou a situação do seu usuário na Api4Com não permite ligar agora. Fale com o administrador da conta.',
    403: 'O plano ou a situação do seu usuário na Api4Com não permite ligar agora. Fale com o administrador da conta.',
    404: 'Ramal não encontrado na Api4Com. Confira o ramal em Configurações.',
    422: 'A Api4Com não aceitou o número. Confira o telefone deste lead na planilha.',
    424: 'O Webphone não atendeu. Deixe o Webphone da Api4Com aberto e "Online" no PC (em um navegador só) e tente de novo.',
    429: 'Muitas ligações em pouco tempo (limite da Api4Com: 15 por minuto). Espere um pouco e tente de novo.',
    503: 'A Api4Com está temporariamente indisponível. Tente de novo em alguns segundos.',
  };
  return mensagens[status] || `A Api4Com recusou a ligação (HTTP ${status}). ${String(detalhe).slice(0, 200)}`;
}

// Ramal do dono do token (GET /integrations, gateway "sippulse"), como orienta a Api4Com
async function ramalPeloToken(token) {
  try {
    const r = await fetch(`${API4COM}/integrations?${encodeURIComponent('filter[where][gateway]')}=sippulse`, {
      headers: { Authorization: token },
    });
    if (!r.ok) return '';
    const lista = await r.json();
    return Array.isArray(lista) && lista[0]?.metadata?.username ? String(lista[0].metadata.username) : '';
  } catch {
    return '';
  }
}

// ---------- Api4Com: lista de chamadas (GET /calls) ----------
// Diz como cada ligação terminou (modo automático e dados da ligação) e conta as tentativas.
// A Api4Com permite 15 consultas por minuto por usuário; a Discadora usa no máximo 12.
const LIMITE_CONSULTAS = 12;
const consultasFeitas = [];
let consultasBloqueadasAte = 0;
const esperar = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function vezDeConsultar() {
  for (;;) {
    const agora = Date.now();
    while (consultasFeitas.length && agora - consultasFeitas[0] >= 60000) consultasFeitas.shift();
    if (agora < consultasBloqueadasAte) { await esperar(consultasBloqueadasAte - agora); continue; }
    if (consultasFeitas.length < LIMITE_CONSULTAS) { consultasFeitas.push(agora); return; }
    await esperar(60000 - (agora - consultasFeitas[0]) + 100);
  }
}

// filtro no formato da Api4Com (LoopBack): { where, order, limit }. Devolve { data, meta }.
async function consultarChamadas(filtro) {
  await vezDeConsultar();
  let r;
  if (MODO_GOOGLE) {
    r = await servidor('consultarChamadas', filtro);
  } else {
    const consulta = `filter=${encodeURIComponent(JSON.stringify(filtro))}`;
    const url = EH_EXTENSAO ? `${API4COM}/calls?page=1&${consulta}` : `/api/chamadas?${consulta}`;
    const token = estado.config.token;
    const resposta = await fetch(url, { headers: token ? { Authorization: token } : {}, cache: 'no-store' });
    const texto = await resposta.text();
    r = { status: resposta.status, reset: Number(resposta.headers.get('RateLimit-Reset')) || 0, corpo: null };
    try { r.corpo = JSON.parse(texto); } catch { /* não é JSON */ }
  }
  if (r.status === 429) consultasBloqueadasAte = Date.now() + Math.max(5, r.reset || 30) * 1000;
  if (r.status < 200 || r.status >= 300 || !r.corpo) {
    const erro = new Error(r.status === 401 ? 'a Api4Com recusou o token' : r.status === 429 ? 'limite de consultas da Api4Com' : `HTTP ${r.status}`);
    erro.status = r.status;
    throw erro;
  }
  return { data: Array.isArray(r.corpo.data) ? r.corpo.data : Array.isArray(r.corpo) ? r.corpo : [], meta: r.corpo.meta || {} };
}

const soDigitos = (v) => String(v || '').replace(/\D/g, '');
const terminou = (r) => Boolean(r.ended_at || r.hangup_cause);

// Registro da Api4Com -> dados que a Discadora guarda
function dadosDaChamada(r) {
  const codigo = String(r.hangup_cause || '').toUpperCase();
  return {
    id: String(r.id || ''),
    codigo,
    motivo: MOTIVOS_API4COM[codigo] || codigo || 'Encerrada',
    atendida: codigo === 'NORMAL_CLEARING',
    duracao: Math.max(0, Math.round(Number(r.duration) || 0)),
    inicio: r.started_at ? Date.parse(r.started_at) || null : null,
    fim: r.ended_at ? Date.parse(r.ended_at) || null : null,
    ramal: String(r.from || ''),
    para: String(r.to || ''),
    gravacao: String(r.record_url || ''),
  };
}

// 125 -> "02:05"; 3725 -> "1:02:05"
function duracaoTexto(segundos) {
  const s = Math.max(0, Math.round(segundos || 0));
  const dois = (n) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h ? `${h}:${dois(Math.floor((s % 3600) / 60))}:${dois(s % 60)}` : `${dois(Math.floor(s / 60))}:${dois(s % 60)}`;
}

// POST /calls: a Api4Com liga para o ramal (o Webphone atende sozinho) e depois para o lead.
// Uma ligação por vez: a anterior, se ainda estiver ativa, é encerrada antes.
// ref vai nos metadados da ligação (ajuda a achá-la na lista de chamadas). Devolve o id.
async function discarPelaApi(numero, ref) {
  const { token, ramal } = estado.config;
  let resposta;
  if (EH_EXTENSAO) {
    const cabecalhos = { 'Content-Type': 'application/json', Authorization: token };
    if (estado.ultimaChamada) {
      const fim = await fetch(`${API4COM}/calls/${encodeURIComponent(estado.ultimaChamada)}/hangup`, { method: 'POST', headers: cabecalhos }).catch(() => null);
      if (fim?.ok) await new Promise((r) => setTimeout(r, 1500));
    }
    const ligar = (ext) => fetch(`${API4COM}/calls`, {
      method: 'POST',
      headers: cabecalhos,
      body: JSON.stringify({
        extension: ext, caller: ext, called: numero,
        metadata: { gateway: 'discadora-life', callRef: ref },
      }),
    });
    resposta = await ligar(ramal);
    if (resposta.status === 404) {
      // Ramal não encontrado: ele mudou. Busca o atual pelo token e tenta uma vez de novo.
      const novo = await ramalPeloToken(token);
      if (novo && novo !== ramal) {
        estado.config.ramal = novo;
        $('ramal').value = novo;
        await armazenamento.set({ config: estado.config });
        resposta = await ligar(novo);
      }
    }
  } else {
    resposta = await fetch(URL_DISCAR, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: token } : {}) },
      body: JSON.stringify({ extension: ramal, called: numero, encerrar: estado.ultimaChamada || undefined, callRef: ref }),
    });
  }
  estado.ultimaChamada = '';
  const texto = await resposta.text().catch(() => '');
  if (!resposta.ok) throw new Error(mensagemErroApi4com(resposta.status, texto));
  try { estado.ultimaChamada = JSON.parse(texto).id || ''; } catch { /* sem id */ }
  return estado.ultimaChamada;
}

// Dispara a ligação do lead atual e registra a data/hora do disparo
async function discarAtual() {
  const contato = contatoAtual();
  if (!contato || tela.discando) return;
  const { token, ramal } = estado.config;
  const temToken = Boolean(token) || (!EH_EXTENSAO && tela.tokenNoServidor);
  const numero = numeroInternacional(contato.numero);

  tela.discando = true;
  tela.anotando = false;
  tela.erroConsulta = '';
  tela.mensagem = { texto: `Discando ${telefoneLegivel(contato)}…` };
  render();
  const enviada = (ramalUsado, quando) => ({
    texto: `Ligação enviada à Api4Com pelo ramal ${ramalUsado} às ${hora(quando)}. ` +
      (estado.modoAuto
        ? 'Modo automático: quando ela terminar, registro o resultado e ligo para o próximo.'
        : 'Se o Webphone tocar, atenda. Ao terminar, registre o resultado.'),
    tipo: 'ok',
    daLigacao: true,
  });
  // Referência da ligação (vai nos metadados da Api4Com) e hora do pedido
  const ref = `dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const pedido = Date.now();
  try {
    if ((EH_EXTENSAO || MODO_GOOGLE) && estado.config.modoTeste) {
      // Modo teste: nenhuma ligação; só marca como "em ligação" para testar os botões
      contato.ligadoEm = Date.now();
      contato.chamada = null;
      tela.mensagem = { texto: 'MODO TESTE: nenhuma ligação foi feita. Use os botões para testar (ex.: Não atendeu registra a atividade no Dashy).', tipo: 'aviso' };
      if (estado.modoAuto) simularFimNoTeste(contato, ref);
    } else if (MODO_GOOGLE) {
      // O servidor liga e já grava a data/hora na planilha
      const r = await servidor('discar', refPlanilha(contato), {
        telefone: numero, nome: contato.nome, etapa: contato.etapa, campanha: contato.campanha, callRef: ref,
      });
      if (r.erro) throw new Error(r.erro);
      contato.ligadoEm = r.ligadoEm;
      contato.chamada = { id: r.id || '', ref, pedido, disparo: r.ligadoEm, ramal: r.ramal || '' };
      tela.mensagem = enviada(r.ramal, r.ligadoEm);
    } else if (!temToken || !ramal) {
      await navigator.clipboard.writeText(contato.numero);
      tela.mensagem = {
        texto: 'Número copiado. Cole no Webphone (Ctrl+V) e clique em Discar. ' +
          'Para ligar sozinha, configure o ramal e o token em Configurações.',
        tipo: 'aviso',
      };
      contato.ligadoEm = Date.now();
      contato.chamada = null;
    } else {
      const id = await discarPelaApi(numero, ref);
      contato.ligadoEm = Date.now();
      contato.chamada = { id: id || '', ref, pedido, disparo: contato.ligadoEm, ramal: estado.config.ramal };
      tela.mensagem = enviada(estado.config.ramal, contato.ligadoEm);
    }
    contato.ligadoEmTexto = '';
    contato.ligacao = null; // os dados desta ligação chegam quando ela terminar
    await salvar();
    if (contato.chamada) acompanharLigacoes();
    atualizarTentativas(contato, pedido);
  } catch (erro) {
    tela.mensagem = { texto: erro.message, tipo: 'erro' };
  } finally {
    tela.discando = false;
    render();
  }
}

// Onde o lead está na planilha Google (o servidor confere pelo telefone)
const refPlanilha = (c) => ({ linha: c.posicao + 2, numero: c.numero, colTelefone: estado.colTelefone });

// Só é chamada por clique do usuário
async function ligarParaProximo() {
  const proximo = proximoDaFila();
  if (proximo === undefined) { render(); return; }
  estado.atual = proximo;
  tela.mensagem = null;
  await salvar();
  await discarAtual();
}

// Grava o resultado do lead atual (sempre dentro de comTrava). campos = { resultado, anotacao?, agendamento? (ms) }
// Se a ligação já terminou, os dados dela (ID, duração, motivo...) vão junto.
// Devolve false se não conseguiu gravar (aí não avança para o próximo)
async function registrar(campos) {
  const contato = contatoAtual();
  if (!contato) return false;
  const dados = contato.chamada?.dados || null;
  const depois = { ...contato, ...campos, ligacao: dados || contato.ligacao || null };
  if (MODO_GOOGLE) {
    try {
      const paraPlanilha = { ...campos, anotacao: anotacaoCompleta(depois) };
      if (dados) paraPlanilha.ligacao = dados;
      await servidor('registrar', refPlanilha(contato), paraPlanilha);
    } catch (erro) {
      tela.mensagem = { texto: 'Não consegui gravar na planilha: ' + (erro.message || erro), tipo: 'erro' };
      render();
      return false;
    }
  }
  Object.assign(contato, campos);
  if (dados) contato.ligacao = dados;
  if ('agendamento' in campos) contato.agendamentoTexto = '';
  tela.anotando = false;
  tela.mensagem = null;
  await salvar();
  return true;
}

// ---------- Anotação com os dados da ligação ----------

const dataExtensa = (ms) => {
  const d = new Date(ms);
  const dois = (n) => String(n).padStart(2, '0');
  return `${dois(d.getDate())}/${dois(d.getMonth() + 1)}/${d.getFullYear()} às ${dois(d.getHours())}:${dois(d.getMinutes())}`;
};

// Linhas que a própria Discadora escreve (saem ao reescrever a anotação, para não repetir)
const LINHA_GERADA = /^(Motivo do desligamento: |Ligação atendida · |Agendado para \d)/;
const textoDoUsuario = (t) => String(t || '').split('\n').filter((l) => !LINHA_GERADA.test(l.trim())).join('\n').trim();

// "Motivo do desligamento: Caixa postal · ID da ligação: X" ou "Ligação atendida · Duração: 02:05 · ID da ligação: X"
// No Agendou, embaixo: "Agendado para 10/12/2026 às 15:00"
function linhaLigacao(c) {
  const d = c.ligacao;
  if (!d) return '';
  const id = d.id ? ` · ID da ligação: ${d.id}` : '';
  const linhas = [d.atendida ? `Ligação atendida · Duração: ${duracaoTexto(d.duracao)}${id}` : `Motivo do desligamento: ${d.motivo}${id}`];
  if (c.resultado === 'Agendou' && c.agendamento) linhas.push(`Agendado para ${dataExtensa(c.agendamento)}`);
  return linhas.join('\n');
}

// O que vai na coluna Anotação: o texto do usuário e, embaixo, os dados da ligação
// (sem os dados da ligação, fica como está: pode ter vindo de uma planilha já exportada)
const anotacaoCompleta = (c) => (c.ligacao
  ? [textoDoUsuario(c.anotacao), linhaLigacao(c)].filter(Boolean).join('\n')
  : String(c.anotacao || ''));

// Detalhes da atividade no Dashy
function detalhesDashy(c) {
  const linhas = [];
  if (c.resultado === 'Não atendeu') {
    linhas.push(`Ligação para ${telefoneLegivel(c)} sem resposta (${dataHora(c.ligadoEm || Date.now())}).`);
  }
  if (c.resultado === 'Agendou' && c.agendamento) linhas.push(`Reunião agendada para ${dataExtensa(c.agendamento)}.`);
  const usuario = textoDoUsuario(c.anotacao);
  if (usuario) linhas.push(usuario);
  const dados = linhaLigacao({ ...c, resultado: '' });
  if (dados) linhas.push(dados);
  return linhas.join('\n') || '(sem anotação)';
}

const dashyLigado = () => Boolean((EH_EXTENSAO && estado.config.dashyTarefa) || (MODO_GOOGLE && tela.ponte?.ativa));

// Depois de gravar um resultado: atividade no Dashy (espera até 45 s pelo fim da ligação, para
// levar o motivo e a duração) e, quando a ligação terminar, completa a planilha com os dados dela.
async function depoisDoResultado(contato) {
  const chamada = contato.chamada;
  const resultado = contato.resultado;
  // Só espera se dá para saber quando a ligação termina (token e lista de chamadas respondendo)
  const aberta = Boolean(chamada && !chamada.dados && !chamada.perdida && (chamada.teste || podeConsultar()));
  if (aberta && dashyLigado() && !tela.erroConsulta) {
    tela.dashy = { texto: `Dashy: a atividade de ${contato.nome || telefoneLegivel(contato)} sai quando a ligação terminar (até 45 s), com o motivo e a duração.` };
    render();
    const dados = await aguardarFim(chamada, 45000);
    if (dados && contato.chamada === chamada) contato.ligacao = dados;
  }
  if (contato.resultado === resultado) registrarNoDashy(contato, atividadeDashy(resultado, detalhesDashy(contato)));
  if (aberta) {
    const dados = await aguardarFim(chamada, Infinity);
    if (dados) await completarComDados(contato, chamada, dados);
  }
}

// A ligação terminou depois do resultado gravado: grava os dados dela na planilha
async function completarComDados(contato, chamada, dados) {
  if (contato.chamada !== chamada) return; // já ligou de novo para este lead
  contato.ligacao = dados;
  if (MODO_GOOGLE) {
    try {
      await servidor('registrar', refPlanilha(contato), { anotacao: anotacaoCompleta(contato), ligacao: dados });
    } catch { /* fica sem os dados na planilha */ }
  }
  await salvar();
  render();
}

// Um resultado por vez: um clique duplo não grava duas vezes nem cria duas atividades no Dashy
async function comTrava(acao) {
  if (tela.gravando) return;
  tela.gravando = true;
  render();
  try {
    await acao();
  } finally {
    tela.gravando = false;
    render();
    retomarAutomatico(); // a ligação pode ter terminado enquanto gravava
  }
}

function naoAtendeu() {
  return comTrava(async () => {
    const contato = contatoAtual();
    if (!(await registrar({ resultado: 'Não atendeu' }))) return;
    // A atividade é registrada no Dashy enquanto a Discadora já liga para o próximo
    if (contato) depoisDoResultado(contato);
    await ligarParaProximo();
  });
}

// ---------- Acompanhar as ligações (dados da ligação e modo automático) ----------
// contato.chamada = { id, ref, pedido, disparo, ramal, dados?, perdida? }
// Os dados chegam pela lista de chamadas da Api4Com quando a ligação termina.

const INTERVALO_ACOMPANHAR = 6000;
const MAXIMO_ACOMPANHAR = 3 * 3600000; // desiste depois de 3 h
const esperandoFim = new Map();       // chamada -> [{ avisar, curta }] esperando os dados
let acompanhando = false;

const chamadasAbertas = () => estado.contatos.filter((c) => c.chamada && !c.chamada.dados && !c.chamada.perdida && !c.chamada.teste);

function podeConsultar() {
  if (estado.config.modoTeste && (EH_EXTENSAO || MODO_GOOGLE)) return false;
  if (MODO_GOOGLE) return tela.tokenNoServidor;
  return Boolean(estado.config.token) || (!EH_EXTENSAO && tela.tokenNoServidor);
}

async function acompanharLigacoes() {
  if (acompanhando) return;
  acompanhando = true;
  let rodada = 0;
  try {
    for (;;) {
      await esperar(INTERVALO_ACOMPANHAR);
      for (const c of chamadasAbertas()) {
        if (Date.now() - c.chamada.disparo > MAXIMO_ACOMPANHAR) concluirChamada(c, null);
      }
      const abertas = chamadasAbertas();
      if (!abertas.length || !podeConsultar()) break;
      rodada++;
      try {
        await buscarFimDasLigacoes(abertas, rodada);
        if (tela.erroConsulta) { tela.erroConsulta = ''; render(); }
      } catch (erro) {
        if (erro.status !== 429) {
          tela.erroConsulta = erro.message;
          // Quem espera pouco (atividade do Dashy) não fica esperando uma consulta que está falhando
          for (const [chamada, lista] of esperandoFim) {
            for (const e of lista.filter((x) => x.curta)) e.avisar(null);
            esperandoFim.set(chamada, lista.filter((x) => !x.curta));
          }
          render();
        }
      }
    }
  } finally {
    acompanhando = false;
  }
}

// Procura as ligações abertas na lista da Api4Com: pelo id (devolvido pelo POST /calls) e, de vez
// em quando, pela hora (acha pela referência nos metadados ou pelo número)
async function buscarFimDasLigacoes(abertas, rodada) {
  const ids = abertas.map((c) => c.chamada.id).filter(Boolean);
  let registros = [];
  let porHora = !ids.length || rodada % 3 === 0;
  if (ids.length) {
    try {
      registros = (await consultarChamadas({ where: { id: { inq: ids } }, limit: ids.length + 5 })).data;
    } catch (erro) {
      if (erro.status === 401 || erro.status === 429) throw erro;
      porHora = true;
    }
  }
  const faltam = abertas.filter((c) => !registros.some((r) => mesmaChamada(r, c)));
  if (porHora && faltam.length) {
    const desde = Math.min(...faltam.map((c) => c.chamada.pedido || c.chamada.disparo)) - 2 * 60000;
    const r = await consultarChamadas({ where: { started_at: { gte: new Date(desde).toISOString() } }, order: 'started_at DESC', limit: 100 });
    registros = registros.concat(r.data);
  }
  const usados = new Set();
  for (const c of abertas) {
    const r = registros.find((x) => !usados.has(x) && mesmaChamada(x, c));
    if (!r) continue;
    usados.add(r);
    if (terminou(r)) concluirChamada(c, dadosDaChamada(r));
  }
}

function mesmaChamada(r, c) {
  const ch = c.chamada;
  if (ch.id && String(r.id) === ch.id) return true;
  if (ch.ref && r.metadata && r.metadata.callRef === ch.ref) return true;
  // Pelo número e pela hora: só sem id, ou se o id não aparecer depois de 90 s
  if (ch.id && Date.now() - ch.disparo < 90000) return false;
  const inicio = Date.parse(r.started_at || '');
  const pedido = ch.pedido || ch.disparo;
  return soDigitos(r.to).includes(chaveTelefone(c.numero).slice(-8)) && inicio >= pedido - 5000 && inicio <= pedido + 2 * 60000;
}

// dados = null: desistiu de acompanhar
function concluirChamada(c, dados) {
  const chamada = c.chamada;
  if (dados) chamada.dados = dados;
  else chamada.perdida = true;
  for (const { avisar } of esperandoFim.get(chamada) || []) avisar(dados);
  esperandoFim.delete(chamada);
  if (contatoAtual() === c && tela.mensagem?.daLigacao) tela.mensagem = null;
  salvar();
  if (dados && !c.resultado) retomarAutomatico();
  render();
}

function aguardarFim(chamada, limiteMs) {
  if (!chamada || chamada.dados || chamada.perdida) return Promise.resolve(chamada?.dados || null);
  return new Promise((ok) => {
    let feito = false;
    const avisar = (d) => { if (!feito) { feito = true; ok(d); } };
    esperandoFim.set(chamada, [...(esperandoFim.get(chamada) || []), { avisar, curta: Number.isFinite(limiteMs) }]);
    if (Number.isFinite(limiteMs)) setTimeout(() => avisar(null), limiteMs);
  });
}

// Modo teste + automático: nenhuma ligação; "termina" sozinha em 4 s como não atendida
function simularFimNoTeste(contato, ref) {
  const chamada = { id: '', ref, pedido: Date.now(), disparo: Date.now(), teste: true };
  contato.chamada = chamada;
  setTimeout(() => {
    if (contato.chamada !== chamada) return;
    concluirChamada(contato, {
      id: '', codigo: 'TESTE', motivo: 'Modo teste (nenhuma ligação foi feita)', atendida: false, duracao: 0,
      inicio: chamada.disparo, fim: Date.now(), ramal: '', para: '', gravacao: '', teste: true,
    });
  }, 4000);
}

// Modo automático: se a ligação do lead atual já terminou e o usuário não está anotando, registra e segue
function retomarAutomatico() {
  const c = contatoAtual();
  if (!estado.modoAuto || !c || c.resultado || !c.chamada?.dados) return;
  if (tela.anotando || tela.wpp || tela.modelos || tela.gravando || tela.discando) return;
  registrarAutomatico(c);
}

function registrarAutomatico(c) {
  return comTrava(async () => {
    if (contatoAtual() !== c || c.resultado || !c.chamada?.dados) return;
    const resultado = c.chamada.dados.atendida ? 'Atendeu' : 'Não atendeu';
    if (!(await registrar({ resultado }))) return;
    depoisDoResultado(c);
    await ligarParaProximo();
  });
}

async function alternarModoAuto() {
  estado.modoAuto = $('modoAuto').checked;
  try { await armazenamento.set({ modoAuto: estado.modoAuto }); } catch { /* vale só nesta tela */ }
  if (estado.modoAuto) {
    if (!podeConsultar() && !estado.config.modoTeste) {
      tela.mensagem = { texto: 'O modo automático precisa do token da Api4Com (Configurações) para saber quando cada ligação termina.', tipo: 'aviso' };
    }
    if (chamadasAbertas().length) acompanharLigacoes();
    retomarAutomatico();
  }
  render();
}

// ---------- Tentativas de contato (desde a data das Configurações) ----------

// Quantas ligações a Api4Com tem para este número entre a data inicial e "ate" (ms)
async function contarLigacoes(numero, ate) {
  const chave = chaveTelefone(numero);
  const final8 = chave.slice(-8);
  const desde = new Date(`${estado.config.contagemDesde || CONFIG_PADRAO.contagemDesde}T00:00:00`);
  const periodo = { started_at: { gte: desde.toISOString(), lt: new Date(ate).toISOString() } };
  const contar = async (filtroNumero) => {
    const r = await consultarChamadas({ where: { ...periodo, to: filtroNumero }, limit: 1 });
    // Se a Api4Com ignorar o filtro do número, a conta não serve
    if (r.data.length && !soDigitos(r.data[0].to).includes(final8)) return null;
    const total = Number(r.meta.totalItemCount);
    return Number.isFinite(total) ? total : r.data.length;
  };
  let n = null;
  try {
    n = await contar({ like: `%${final8}` });
  } catch (erro) {
    if (erro.status === 401 || erro.status === 429) throw erro;
  }
  if (n === null) n = await contar({ inq: [...new Set([chave, '55' + chave, '+55' + chave, '0' + chave])] });
  if (n === null) throw new Error('a Api4Com não filtrou pelo número');
  return n;
}

// pedido = hora em que pediu a ligação (ms): conta as anteriores e soma esta.
// Sem pedido: só mostra as que já existem.
async function atualizarTentativas(contato, pedido = null) {
  if (!contato?.numero || !podeConsultar()) return;
  const desde = estado.config.contagemDesde || CONFIG_PADRAO.contagemDesde;
  const t = contato.tentativas;
  if (t && !t.erro && t.desde === desde && Date.now() - t.em < 30 * 60000) {
    if (pedido) { t.extras++; await salvar(); render(); }
    return;
  }
  tela.contando = contato;
  render();
  try {
    const base = await contarLigacoes(contato.numero, pedido ? pedido - 2000 : Date.now());
    contato.tentativas = { base, extras: pedido ? 1 : 0, em: Date.now(), desde };
  } catch (erro) {
    contato.tentativas = { erro: erro.message, em: Date.now(), desde };
  } finally {
    if (tela.contando === contato) tela.contando = null;
  }
  await salvar();
  render();
}

function renderTentativas(contato) {
  const t = contato?.tentativas;
  const carregando = Boolean(contato && tela.contando === contato);
  const ok = Boolean(t && !t.erro && Number.isFinite(t.base));
  mostrar('tentativas', Boolean(contato) && (carregando || ok));
  $('numTentativas').textContent = carregando && !ok ? '…' : ok ? t.base + t.extras : '';
  const desde = (estado.config.contagemDesde || CONFIG_PADRAO.contagemDesde).split('-').reverse().join('/');
  $('tentativas').title = `Ligações para este número desde ${desde} (lista de chamadas da Api4Com)` + (ok && t.extras ? ', contando esta.' : '.');
  $('tentativas').querySelector('small').textContent = ok && t.base + t.extras === 1 ? 'tentativa' : 'tentativas';
  document.querySelector('.lead').classList.toggle('com-tentativas', Boolean(contato) && (carregando || ok));
}

// Atendeu, Agendou e Descartado abrem a caixa (Agendou também pede a data da reunião)
function abrirAnotacao(modo) {
  const contato = contatoAtual();
  const m = MODOS_ANOTACAO[modo];
  tela.anotando = modo;
  $('tituloAnotacao').textContent = m.titulo;
  $('rotuloAnotacao').textContent = m.rotulo;
  $('anotacao').placeholder = m.exemplo;
  $('anotacao').value = textoDoUsuario(contato?.anotacao);
  $('agendamento').value = contato?.agendamento ? paraCampoDataHora(contato.agendamento) : '';
  mostrar('rotuloAgendamento', modo === 'Agendou');
  mostrar('erroAnotacao', false);
  render();
  (modo === 'Agendou' ? $('agendamento') : $('anotacao')).focus();
}

// ms -> "2026-11-27T15:30" (formato do campo de data e hora)
function paraCampoDataHora(ms) {
  const d = new Date(ms);
  const dois = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${dois(d.getMonth() + 1)}-${dois(d.getDate())}T${dois(d.getHours())}:${dois(d.getMinutes())}`;
}

function salvarAnotacao(ligarDepois) {
  return comTrava(() => gravarAnotacao(ligarDepois));
}

async function gravarAnotacao(ligarDepois) {
  const modo = tela.anotando;
  const contato = contatoAtual();
  const campos = { resultado: modo, anotacao: $('anotacao').value.trim() };
  if (modo === 'Agendou') {
    const quando = $('agendamento').value ? new Date($('agendamento').value) : null;
    if (!quando || isNaN(quando)) {
      $('erroAnotacao').textContent = 'Informe a data e a hora da reunião.';
      mostrar('erroAnotacao', true);
      $('agendamento').focus();
      return;
    }
    campos.agendamento = quando.getTime();
  }
  if (!(await registrar(campos))) return;
  // Atividade no Dashy: título do resultado, com a reunião, a anotação e os dados da ligação
  depoisDoResultado(contato);
  if (ligarDepois) await ligarParaProximo();
  else render();
}

// ---------- WhatsApp ----------

// Modelos salvos: lista [{ id, titulo, texto }]. Aceita o formato antigo ({ chave: texto }).
function normalizarModelos(salvos) {
  if (Array.isArray(salvos)) {
    return salvos
      .filter((m) => m && String(m.titulo || '').trim() && String(m.texto || '').trim())
      .map((m, i) => ({ id: String(m.id || `m${i}`), titulo: String(m.titulo).trim(), texto: String(m.texto) }));
  }
  const antigos = salvos && typeof salvos === 'object' ? salvos : {};
  return MODELOS_WPP.map(([id, titulo, texto]) => ({ id, titulo, texto: antigos[id] || texto }));
}
const modelosWhatsapp = () => normalizarModelos(estado.config.modelosWhatsapp);

function modeloSugerido(c, modelos) {
  const etapa = semAcento(c.etapa);
  const preferido = /\bv\d|reuni/.test(etapa) ? 'v1'
    : /cadenc/.test(etapa) ? 'cadencia'
      : /reativ/.test(etapa) || /reativ/.test(semAcento(c.campanha)) ? 'reativacao' : 'primeiro';
  return (modelos.find((m) => m.id === preferido)
    || modelos.find((m) => etapa && semAcento(m.titulo).includes(etapa))
    || modelos[0])?.id || '';
}

// "FRANCISCO GIRNALDO" -> "Francisco"; "ana lúcia" -> "Ana"
function primeiroNome(nome) {
  const p = String(nome || '').trim().split(/\s+/)[0] || '';
  return p ? p.charAt(0).toLocaleUpperCase('pt-BR') + (p === p.toLocaleUpperCase('pt-BR') || p === p.toLocaleLowerCase('pt-BR') ? p.slice(1).toLocaleLowerCase('pt-BR') : p.slice(1)) : '';
}

const saudacao = (agora = new Date()) => (agora.getHours() < 12 ? 'Bom dia' : agora.getHours() < 18 ? 'Boa tarde' : 'Boa noite');

// Troca as chaves ({primeiro_nome}, {telefone}...) pelos dados do lead
function preencherModelo(texto, c) {
  const nome = String(c.nome || '').trim();
  const meuNome = estado.config.consultor || '';
  const valores = {
    primeiro_nome: primeiroNome(nome), nome_completo: nome, nome, telefone: c.numero ? telefoneLegivel(c) : '',
    etapa: c.etapa || '', campanha: c.campanha || 'nossas soluções', meu_nome: meuNome, consultor: meuNome, saudacao: saudacao(),
  };
  return String(texto).replace(/\{(\w+)\}/g, (chave, k) => (k in valores ? valores[k] : chave));
}

function abrirWhatsapp() {
  const contato = contatoAtual();
  if (!contato) return;
  const modelos = modelosWhatsapp();
  $('modeloWpp').replaceChildren(...modelos.map((m) => new Option(m.titulo, m.id)));
  mostrar('rotuloModeloWpp', modelos.length > 0);
  $('modeloWpp').value = modeloSugerido(contato, modelos);
  const modelo = modelos.find((m) => m.id === $('modeloWpp').value);
  $('textoWpp').value = modelo ? preencherModelo(modelo.texto, contato) : '';
  const p = proximaAcaoValida();
  $('infoWpp').textContent = (modelos.length ? '' : 'Nenhum modelo: escreva a mensagem ou crie modelos na engrenagem. ') + (dashyLigado()
    ? `Ao enviar: abre o WhatsApp Web com a mensagem e registra no Dashy a atividade "WhatsApp - ${modelo?.titulo || 'Mensagem'}" com a próxima ação "${ATIVIDADES_DASHY.WhatsApp.proxima}" (${p.data.split('-').reverse().slice(0, 2).join('/')} às ${p.hora}).`
    : 'Ao enviar: abre o WhatsApp Web com a mensagem.');
  tela.wpp = true;
  tela.modelos = false;
  tela.anotando = false;
  render();
}

function trocarModeloWhatsapp() {
  const contato = contatoAtual();
  const modelo = modelosWhatsapp().find((m) => m.id === $('modeloWpp').value);
  if (contato && modelo) $('textoWpp').value = preencherModelo(modelo.texto, contato);
}

async function enviarWhatsapp() {
  const contato = contatoAtual();
  const mensagem = $('textoWpp').value.trim();
  if (!contato || !mensagem) return;
  const numero = numeroInternacional(contato.numero).replace('+', '');
  // No computador, WhatsApp Web (sempre na mesma aba); no celular, o aplicativo
  const celular = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  const url = celular
    ? `https://wa.me/${numero}?text=${encodeURIComponent(mensagem)}`
    : `https://web.whatsapp.com/send?phone=${numero}&text=${encodeURIComponent(mensagem)}`;
  await abrirWhatsappWeb(url);
  const titulo = modelosWhatsapp().find((m) => m.id === $('modeloWpp').value)?.titulo || 'Mensagem';
  tela.wpp = false;
  tela.mensagem = { texto: `WhatsApp Web aberto para ${contato.nome || telefoneLegivel(contato)}. Depois, registre o resultado da ligação.`, tipo: 'ok' };
  render();
  retomarAutomatico();
  // Atividade de WhatsApp no Dashy: "WhatsApp - <modelo>", com a próxima ação
  registrarNoDashy(contato, atividadeDashy('WhatsApp', DESCRICAO_WPP_DASHY, { titulo: `WhatsApp - ${titulo}`, canal: 'whatsapp' }));
}

// ---------- Modelos de WhatsApp: criar, editar e apagar (engrenagem) ----------

function abrirModelos() {
  tela.modelos = true;
  tela.editandoModelo = null;
  $('statusModelos').textContent = '';
  renderModelos();
  render();
}

function fecharModelos() {
  tela.modelos = false;
  tela.editandoModelo = null;
  abrirWhatsapp();
}

function renderModelos() {
  const modelos = modelosWhatsapp();
  $('listaModelos').replaceChildren(...modelos.map((m) => {
    const li = document.createElement('li');
    const dados = document.createElement('div');
    dados.className = 'dados-modelo';
    const titulo = document.createElement('strong');
    titulo.textContent = m.titulo;
    const trecho = document.createElement('small');
    trecho.textContent = m.texto.length > 70 ? m.texto.slice(0, 70) + '…' : m.texto;
    dados.append(titulo, trecho);
    const editar = Object.assign(document.createElement('button'), { type: 'button', className: 'link', textContent: 'Editar' });
    editar.dataset.editar = m.id;
    const apagar = Object.assign(document.createElement('button'), { type: 'button', className: 'link apagar', textContent: 'Excluir' });
    apagar.dataset.excluir = m.id;
    li.append(dados, editar, apagar);
    return li;
  }));
  mostrar('vazioModelos', modelos.length === 0);
  mostrar('formModelo', Boolean(tela.editandoModelo));
  mostrar('btnNovoModelo', !tela.editandoModelo);
  if (document.activeElement !== $('consultor')) $('consultor').value = estado.config.consultor || '';
}

function editarModelo(id) {
  const m = id === 'novo' ? { id: 'novo', titulo: '', texto: '' } : modelosWhatsapp().find((x) => x.id === id);
  if (!m) return;
  tela.editandoModelo = m.id;
  $('tituloModelo').value = m.titulo;
  $('textoModelo').value = m.texto;
  mostrar('erroModelo', false);
  renderModelos();
  atualizarPrevia();
  $('tituloModelo').focus();
}

// Chips de chave: põem {primeiro_nome}, {telefone}... onde está o cursor
function inserirChave(chave) {
  const t = $('textoModelo');
  t.focus();
  t.setRangeText(chave, t.selectionStart, t.selectionEnd, 'end');
  atualizarPrevia();
}

function atualizarPrevia() {
  const exemplo = contatoAtual() || { nome: 'Maria Silva', numero: '11999998888', telefone: '11999998888', etapa: 'Primeiro contato', campanha: 'Consórcio' };
  const texto = $('textoModelo').value.trim();
  $('previaModelo').textContent = texto ? `Prévia com ${exemplo.nome || 'o lead'}: ${preencherModelo(texto, exemplo)}` : '';
}

async function salvarModelo() {
  const titulo = $('tituloModelo').value.trim();
  const texto = $('textoModelo').value.trim();
  if (!titulo || !texto) {
    $('erroModelo').textContent = 'Preencha o título e a mensagem.';
    mostrar('erroModelo', true);
    return;
  }
  const modelos = modelosWhatsapp();
  if (modelos.some((m) => m.id !== tela.editandoModelo && semAcento(m.titulo) === semAcento(titulo))) {
    $('erroModelo').textContent = 'Já existe um modelo com este título.';
    mostrar('erroModelo', true);
    return;
  }
  const i = modelos.findIndex((m) => m.id === tela.editandoModelo);
  if (i >= 0) modelos[i] = { ...modelos[i], titulo, texto };
  else modelos.push({ id: `m${Date.now()}`, titulo, texto });
  if (await guardarModelos(modelos)) {
    tela.editandoModelo = null;
    renderModelos();
  }
}

async function excluirModelo(id) {
  const modelos = modelosWhatsapp();
  const m = modelos.find((x) => x.id === id);
  if (!m || !confirm(`Excluir o modelo "${m.titulo}"?`)) return;
  if (await guardarModelos(modelos.filter((x) => x.id !== id))) {
    if (tela.editandoModelo === id) tela.editandoModelo = null;
    renderModelos();
  }
}

async function restaurarModelos() {
  if (!confirm('Voltar aos modelos padrão? Os modelos que você criou ou editou serão apagados.')) return;
  if (await guardarModelos(normalizarModelos(null))) {
    tela.editandoModelo = null;
    renderModelos();
  }
}

// Salva os modelos e o nome do usuário (Planilha Google: na conta Google; extensão/site: neste navegador)
async function guardarModelos(modelos, consultor = estado.config.consultor || '') {
  try {
    if (MODO_GOOGLE) await servidor('salvarModelosWhatsapp', modelos, consultor);
    estado.config.modelosWhatsapp = modelos;
    estado.config.consultor = consultor;
    if (!MODO_GOOGLE) await armazenamento.set({ config: estado.config });
    $('statusModelos').textContent = 'Modelos salvos.';
    return true;
  } catch (erro) {
    $('statusModelos').textContent = 'Não consegui salvar os modelos: ' + (erro.message || erro);
    return false;
  }
}

// Na extensão, usa a aba do WhatsApp Web que já estiver aberta (senão, abre uma);
// fora dela, abre numa janela com nome fixo
async function abrirWhatsappWeb(url) {
  if (EH_EXTENSAO && url.startsWith('https://web.whatsapp.com/')) {
    try {
      const [aba] = await chrome.tabs.query({ url: 'https://web.whatsapp.com/*' });
      if (aba) {
        await chrome.tabs.update(aba.id, { url, active: true });
        await chrome.windows.update(aba.windowId, { focused: true }).catch(() => {});
      } else {
        await chrome.tabs.create({ url });
      }
      return;
    } catch { /* cai no window.open */ }
  }
  window.open(url, 'discadora_whatsapp');
}

// ---------- Escolher o lead na lista ----------

// Liga para o lead escolhido; depois a fila continua normal
async function ligarPara(indice) {
  const contato = estado.contatos[indice];
  if (!contato || tela.discando || tela.gravando) return;
  if (naoLigar(contato) && !confirm(`${contato.nome || telefoneLegivel(contato)} está marcado para não ligar. Ligar mesmo assim?`)) return;
  contato.resultado = ''; // ligar de novo para quem já tinha resultado
  estado.atual = indice;
  Object.assign(tela, { anotando: false, wpp: false, mensagem: null });
  await salvar();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  await discarAtual();
}

function pular() {
  return comTrava(async () => {
    if (await registrar({ resultado: 'Pulado' })) await ligarParaProximo();
  });
}

// ---------- Não ligar: leads marcados ficam fora da fila (automática ou manual) ----------
// A marcação é pelo telefone, então continua valendo ao ler ou importar a base de novo.

async function alternarNaoLigar(indice) {
  const c = estado.contatos[indice];
  if (!c?.numero) return;
  const chave = chaveTelefone(c.numero);
  const marcar = !estado.naoLigar[chave];
  const anterior = estado.naoLigar[chave];
  if (marcar) estado.naoLigar[chave] = { nome: c.nome || '', em: Date.now() };
  else delete estado.naoLigar[chave];
  render();
  try {
    if (MODO_GOOGLE) await servidor('marcarNaoLigar', { numero: c.numero, nome: c.nome || '' }, marcar);
    else await armazenamento.set({ naoLigar: estado.naoLigar });
  } catch (erro) {
    if (anterior) estado.naoLigar[chave] = anterior;
    else delete estado.naoLigar[chave];
    tela.mensagem = { texto: 'Não consegui salvar a marcação: ' + (erro.message || erro), tipo: 'erro' };
    render();
  }
}

async function limparNaoLigar() {
  const n = Object.keys(estado.naoLigar).length;
  if (!n || !confirm(`Tirar a marcação "não ligar" de ${plural(n, 'lead', 'leads')}?`)) return;
  const anterior = estado.naoLigar;
  estado.naoLigar = {};
  render();
  try {
    if (MODO_GOOGLE) await servidor('limparNaoLigar');
    else await armazenamento.set({ naoLigar: {} });
  } catch (erro) {
    estado.naoLigar = anterior;
    tela.mensagem = { texto: 'Não consegui limpar as marcações: ' + (erro.message || erro), tipo: 'erro' };
    render();
  }
}

// ---------- Visual: tema claro ou laranja (Grupo Life) ----------

function aplicarTema(tema) {
  estado.tema = tema === 'laranja' ? 'laranja' : 'claro';
  document.body.dataset.tema = estado.tema;
  const laranja = estado.tema === 'laranja';
  $('btnTema').setAttribute('aria-pressed', String(laranja));
  $('btnTema').title = laranja ? 'Usar o visual claro' : 'Usar o visual laranja';
  $('txtTema').textContent = laranja ? 'Claro' : 'Laranja';
}

async function trocarTema() {
  aplicarTema(estado.tema === 'laranja' ? 'claro' : 'laranja');
  try { await armazenamento.set({ tema: estado.tema }); } catch { /* vale só nesta tela */ }
}

// Modo Planilhas Google: lê os leads (e os registros já feitos) direto da planilha
async function carregarPlanilhaGoogle() {
  tela.mensagem = { texto: 'Lendo a planilha…' };
  $('btnAtualizar').disabled = true;
  render();
  try {
    const r = await servidor('lerPlanilha');
    const dados = montarContatos(r.linhas);
    if (!dados.cabecalho) throw new Error('a linha 1 precisa ter os títulos (Nome, Telefone, Etapa, Campanha).');
    Object.assign(estado, dados, { arquivo: r.nome });
    estado.config.ramal = r.ramal;
    $('ramal').value = r.ramal || '';
    tela.tokenNoServidor = r.tokenSalvo;
    tela.ponte = r.ponte || null;
    $('dashyTarefa').checked = Boolean(r.ponte?.ativa);
    estado.config.consultor = r.consultor || '';
    estado.config.modelosWhatsapp = r.modelosWhatsapp || null;
    estado.config.contagemDesde = r.contagemDesde || CONFIG_PADRAO.contagemDesde;
    $('contagemDesde').value = estado.config.contagemDesde;
    estado.naoLigar = Object.fromEntries((r.naoLigar || []).map((m) => [chaveTelefone(m.numero), { nome: m.nome || '', em: m.em || 0 }]));
    tela.dashy = avisoPonte(tela.ponte);
    // Lead em andamento = o último que foi ligado e ainda não tem resultado
    estado.atual = -1;
    let maisRecente = 0;
    estado.contatos.forEach((c, i) => {
      if (c.numero && c.ligadoEm && !c.resultado && c.ligadoEm >= maisRecente) { estado.atual = i; maisRecente = c.ligadoEm; }
    });
    tela.mensagem = r.versao === VERSAO ? null : {
      texto: `Os dois arquivos do Apps Script estão em versões diferentes (Codigo.gs ${r.versao || 'antigo'} e Discadora.html ${VERSAO}). ` +
        'Cole os dois de novo e crie uma Nova versão da implantação.',
      tipo: 'erro',
    };
  } catch (erro) {
    tela.mensagem = { texto: 'Erro ao ler a planilha: ' + (erro.message || erro), tipo: 'erro' };
  } finally {
    $('btnAtualizar').disabled = false;
    render();
    renderConfig();
  }
  if (contatoAtual()) atualizarTentativas(contatoAtual());
}

// ---------- Planilha: importar e exportar ----------

async function importar() {
  const arquivo = $('arquivo').files[0];
  if (!arquivo) return;
  try {
    const dados = montarContatos(await Planilha.lerArquivo(arquivo));
    if (!dados.contatos.some((c) => c.numero)) throw new Error('Nenhum contato com telefone foi encontrado na planilha.');
    Object.assign(estado, dados, { arquivo: arquivo.name, atual: -1, filtroEtapa: '' });
    Object.assign(tela, { anotando: false, mensagem: null });
    await salvar();
  } catch (erro) {
    tela.mensagem = { texto: 'Erro ao importar: ' + erro.message, tipo: 'erro' };
  } finally {
    $('arquivo').value = '';
    render();
  }
}

function exportar() {
  const base = estado.cabecalho ? [...estado.cabecalho] : ['Nome', 'Telefone', 'Etapa', 'Campanha'];
  const largura = Math.max(base.length, ...estado.contatos.map((c) => c.linha.length));
  while (base.length < largura) base.push(`Coluna ${base.length + 1}`);

  const col = { ...estado.colRegistro };
  for (const [chave, titulo] of Object.entries(TITULOS_REGISTRO)) {
    if (col[chave] === undefined) { col[chave] = base.length; base.push(titulo); }
  }
  // Dados da ligação (Api4Com): colunas só se alguma ligação já tem os dados
  const comDados = estado.contatos.some((c) => c.ligacao);
  for (const [chave, titulo] of Object.entries(TITULOS_LIGACAO)) {
    if (comDados && col['lig_' + chave] === undefined) { col['lig_' + chave] = base.length; base.push(titulo); }
  }

  const linhas = [base];
  for (const c of estado.contatos) {
    const linha = Array.from({ length: base.length }, (_, i) => c.linha[i] ?? '');
    linha[col.ligadoEm] = c.ligadoEm ? new Date(c.ligadoEm) : c.ligadoEmTexto;
    linha[col.resultado] = c.resultado;
    linha[col.anotacao] = anotacaoCompleta(c);
    linha[col.agendamento] = c.agendamento ? new Date(c.agendamento) : (c.agendamentoTexto || '');
    const d = c.ligacao;
    if (d) {
      const valores = {
        id: d.id, ramal: d.ramal, inicio: d.inicio ? new Date(d.inicio) : '', fim: d.fim ? new Date(d.fim) : '',
        duracao: duracaoTexto(d.duracao), motivo: d.motivo, gravacao: d.gravacao,
      };
      for (const chave of Object.keys(TITULOS_LIGACAO)) if (col['lig_' + chave] !== undefined) linha[col['lig_' + chave]] = valores[chave] ?? '';
    }
    linhas.push(linha);
  }

  const nome = estado.arquivo.replace(/\.(xlsx|csv|txt)$/i, '').replace(/_ligacoes$/, '') + '_ligacoes.xlsx';
  const url = URL.createObjectURL(Planilha.escreverXlsx(linhas));
  const a = Object.assign(document.createElement('a'), { href: url, download: nome });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function salvar() {
  const { config, ...dados } = estado;
  try {
    if (MODO_GOOGLE) await armazenamento.set({ filtroEtapa: estado.filtroEtapa });
    else await armazenamento.set(dados);
  } catch {
    tela.mensagem = {
      texto: 'Não consegui salvar no navegador (planilha grande demais). Exporte a planilha para não perder os registros.',
      tipo: 'erro',
    };
  }
}

// ---------- Dashy CRM (extensão) ----------

// ---------- Próxima ação: data e hora fixadas pelo usuário ----------

const isoDia = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const paraData = (p) => new Date(`${p.data}T${p.hora}:00`);

// Primeiro horário de 30 em 30 min que ainda não passou (depois das 20:00, amanhã às 08:00)
function proximoHorarioLivre(agora = new Date()) {
  const hoje = isoDia(agora);
  const livre = HORARIOS_PROXIMA.find((h) => paraData({ data: hoje, hora: h }) > agora);
  if (livre) return { data: hoje, hora: livre };
  const amanha = new Date(agora.getFullYear(), agora.getMonth(), agora.getDate() + 1);
  return { data: isoDia(amanha), hora: HORARIOS_PROXIMA[0] };
}

// A data/hora fixada; se ficou no passado, avança para o próximo horário livre (e avisa)
function proximaAcaoValida() {
  const fixada = estado.proximaAcao;
  if (fixada && HORARIOS_PROXIMA.includes(fixada.hora) && paraData(fixada) > new Date()) return { ...fixada, ajustada: false };
  return { ...proximoHorarioLivre(), ajustada: Boolean(fixada) };
}

// { ano, mes, dia, hora } da próxima ação (usado em todas as atividades no Dashy)
function proximaAcaoQuando() {
  const p = proximaAcaoValida();
  if (p.ajustada || !estado.proximaAcao) guardarProximaAcao({ data: p.data, hora: p.hora }, p.ajustada);
  const [ano, mes, dia] = p.data.split('-').map(Number);
  return { ano, mes, dia, hora: p.hora };
}

async function guardarProximaAcao(valor, foiAjustada = false) {
  const mudou = valor.data !== estado.proximaAcao?.data || valor.hora !== estado.proximaAcao?.hora;
  if (foiAjustada) tela.avisoProxima = 'A data escolhida já tinha passado: foi ajustada para o próximo horário livre.';
  else if (mudou) tela.avisoProxima = '';
  estado.proximaAcao = valor;
  try { await armazenamento.set({ proximaAcao: valor }); } catch { /* fica só nesta tela */ }
  renderProxima();
}

function aoMudarProxima() {
  const data = $('proximaData').value;
  let hora = $('proximaHora').value;
  const livre = proximoHorarioLivre();
  if (!data || data < livre.data) {
    guardarProximaAcao(livre, true);
    return;
  }
  if (data === livre.data && hora < livre.hora) hora = livre.hora; // nunca no passado
  guardarProximaAcao({ data, hora });
}

function renderProxima() {
  const ativo = (EH_EXTENSAO && estado.config.dashyTarefa) || (MODO_GOOGLE && tela.ponte?.ativa);
  mostrar('caixaProxima', Boolean(ativo && estado.contatos.some((c) => c.numero)));
  const p = proximaAcaoValida();
  const livre = proximoHorarioLivre();
  $('proximaData').min = livre.data;
  $('proximaData').value = p.data;
  const horas = p.data === livre.data ? HORARIOS_PROXIMA.filter((h) => h >= livre.hora) : HORARIOS_PROXIMA;
  if ($('proximaHora').options.length !== horas.length || $('proximaHora').options[0]?.value !== horas[0]) {
    $('proximaHora').replaceChildren(...horas.map((h) => new Option(h, h)));
  }
  $('proximaHora').value = p.hora;
  $('avisoProxima').textContent = tela.avisoProxima || '';
  mostrar('avisoProxima', Boolean(tela.avisoProxima));
}

// Atividade de um resultado, com a próxima ação na data/hora fixada
function atividadeDashy(resultado, detalhes, extra = {}) {
  const a = ATIVIDADES_DASHY[resultado];
  return {
    tipo: 'atividade',
    titulo: extra.titulo || a.titulo,
    texto: detalhes,
    canal: extra.canal || 'ligacao',
    proxima: { titulo: a.proxima, quando: proximaAcaoQuando() },
  };
}

// Uma ação por vez na aba do Dashy (tarefas em sequência, leitura do pipeline)
let filaDashy = Promise.resolve();
function naFilaDoDashy(acao) {
  const vez = filaDashy.then(acao, acao);
  filaDashy = vez.catch(() => {});
  return vez;
}

const dataCurta = (q) => `${String(q.dia).padStart(2, '0')}/${String(q.mes).padStart(2, '0')}`;

// acao = { tipo: 'tarefa', titulo, quando }  ou  { tipo: 'nota', titulo, texto }
const quandoTexto = (q) => `${dataCurta(q)} às ${q.hora}`;

// Extensão: executa direto na aba do Dashy (uma de cada vez)
function acaoDashy(contato, acao) {
  const nome = contato.nome || telefoneLegivel(contato);
  const oQue = acao.tipo === 'atividade' ? `a atividade "${acao.titulo}"`
    : acao.tipo === 'nota' ? `a nota "${acao.titulo}"` : `a tarefa "${acao.titulo}" (${quandoTexto(acao.quando)})`;
  tela.dashy = { texto: `Dashy: na fila, ${oQue} para ${nome}…` };
  render();
  return naFilaDoDashy(async () => {
    tela.dashy = { texto: `Dashy: criando ${oQue} para ${nome}…` };
    render();
    try {
      const aba = await acharAbaDashy();
      if (!aba) throw new Error('abra o Dashy (dashycrm.com.br) nesta janela.');
      const lead = { nome: contato.nome, telefone: contato.telefone, numero: contato.numero };
      const r = await conversarComDashy(aba, acao.tipo === 'atividade'
        ? { tipo: 'criarAtividade', titulo: acao.titulo, detalhes: acao.texto, canal: acao.canal, proxima: acao.proxima, lead }
        : acao.tipo === 'nota'
          ? { tipo: 'criarNota', titulo: acao.titulo, texto: acao.texto, lead, xp: estado.config.dashyXpNota || {} }
          : { tipo: 'criarTarefa', titulo: acao.titulo, lead, quando: acao.quando });
      if (!r.ok) throw new Error(r.erro + (r.passo ? ` (passo: ${r.passo})` : ''));
      if (acao.tipo === 'tarefa') contato.tarefaDashy = `${dataCurta(acao.quando)} ${acao.quando.hora}`;
      tela.dashy = {
        texto: (acao.tipo === 'atividade'
          ? `Dashy: atividade "${acao.titulo}" registrada para ${nome}, com a próxima ação "${acao.proxima.titulo}" em ${quandoTexto(acao.proxima.quando)}.`
          : acao.tipo === 'nota'
          ? `Dashy: nota "${acao.titulo}" registrada para ${nome}.`
          : `Dashy: tarefa "${acao.titulo}" criada para ${nome} em ${quandoTexto(acao.quando)}.`) +
          (r.confirmado ? '' : ' Confira no Dashy.'),
        tipo: 'ok',
      };
    } catch (erro) {
      tela.dashy = { texto: `Dashy: não consegui criar ${oQue} para ${nome}: ${erro.message}`, tipo: 'erro', contato, acao };
    }
    await salvar();
    render();
  });
}

// Planilha Google: o pedido vai para a aba "Fila Dashy"; a extensão no PC executa
async function pedirPelaPonte(contato, acao) {
  const nome = contato.nome || telefoneLegivel(contato);
  try {
    const r = await servidor('pedirAcaoDashy', { nome: contato.nome, telefone: contato.telefone }, acao);
    if (r.pedida) {
      tela.dashy = {
        texto: acao.tipo === 'atividade'
          ? `Dashy: atividade "${acao.titulo}" pedida para ${nome} (próxima ação "${acao.proxima.titulo}" em ${quandoTexto(acao.proxima.quando)}). A extensão no PC registra em até 30 s.`
          : acao.tipo === 'nota'
          ? `Dashy: nota "${acao.titulo}" pedida para ${nome}. A extensão no PC registra em até 30 s.`
          : `Dashy: tarefa "${acao.titulo}" pedida para ${nome} (${quandoTexto(acao.quando)}). A extensão no PC cria em até 30 s.`,
      };
    }
  } catch (erro) {
    tela.dashy = { texto: `Dashy: não consegui fazer o pedido para ${nome}: ${erro.message || erro}`, tipo: 'erro' };
  }
  render();
}

// Registra no Dashy pelo caminho disponível (extensão direto, ou ponte da Planilha Google)
function registrarNoDashy(contato, acao) {
  if (!contato) return null;
  if (EH_EXTENSAO && estado.config.dashyTarefa) return acaoDashy(contato, acao);
  if (MODO_GOOGLE && tela.ponte?.ativa) return pedirPelaPonte(contato, acao);
  return null;
}

// Avisos da ponte (Planilha Google)
function avisoPonte(p) {
  if (!p?.ativa) return null;
  if (p.vistaHaMin === null) {
    return { texto: 'Dashy: a extensão do PC ainda não se conectou. Abra esta Discadora uma vez no Chrome do PC (com a extensão instalada) e deixe o Dashy aberto.', tipo: 'erro' };
  }
  if (p.vistaHaMin > 3) {
    return {
      texto: `Dashy: a extensão do PC não aparece há ${p.vistaHaMin} min${p.pendentes ? ` e há ${plural(p.pendentes, 'pedido esperando', 'pedidos esperando')}` : ''}. ` +
        'Deixe o PC ligado com o Chrome, a extensão e o Dashy abertos.',
      tipo: 'erro',
    };
  }
  if (p.semDashy) {
    return {
      texto: 'Dashy: a extensão do PC está ligada, mas o Dashy não está aberto lá' +
        (p.pendentes ? ` (${plural(p.pendentes, 'pedido esperando', 'pedidos esperando')})` : '') + '. Abra o Dashy no Chrome do PC.',
      tipo: 'erro',
    };
  }
  if (p.erros) return { texto: `Dashy: ${plural(p.erros, 'pedido', 'pedidos')} com erro nas últimas 24 h. Veja a aba "Fila Dashy" da planilha.`, tipo: 'erro' };
  if (p.pendentes) return { texto: `Dashy: ${plural(p.pendentes, 'pedido na fila', 'pedidos na fila')}; a extensão no PC registra em até 30 s.` };
  return { texto: 'Dashy: ponte ativa. Os pedidos já foram registrados pela extensão do PC.', tipo: 'ok' };
}

async function atualizarPonte() {
  try {
    tela.ponte = await servidor('statusPonte');
    const aviso = avisoPonte(tela.ponte);
    // Problemas (erro) sempre aparecem; senão, mantém o "tarefa pedida" enquanto ela está na fila
    const manterPedido = tela.dashy && /pedida/.test(tela.dashy.texto) && tela.ponte.pendentes;
    if (aviso && (aviso.tipo === 'erro' || !manterPedido)) tela.dashy = aviso;
    if (!tela.ponte.ativa) tela.dashy = null;
    render();
  } catch { /* tenta de novo na próxima */ }
}

async function lerPipelineDashy() {
  const aba = await acharAbaDashy();
  if (!aba) {
    tela.mensagem = { texto: 'Abra o pipeline do Dashy (dashycrm.com.br/pipeline) nesta janela e tente de novo.', tipo: 'erro' };
    render();
    return;
  }
  tela.lendoDashy = true;
  $('progressoDashy').textContent = 'Conectando ao Dashy…';
  render();
  try {
    const r = await naFilaDoDashy(() => conversarComDashy(aba, { tipo: 'lerPipeline', seletorCard: estado.config.dashySeletorCard },
      (m) => { $('progressoDashy').textContent = m.texto; }));
    if (!r.ok) throw new Error(r.erro);
    if (!r.leads.length) throw new Error('nenhum lead encontrado no quadro.');
    // Origem do Dashy vai na coluna Campanha
    const linhas = [['Nome', 'Telefone', 'Etapa', 'Campanha'], ...r.leads.map((l) => [l.nome, l.telefone, l.etapa, l.origem])];
    const dados = montarContatos(linhas);
    Object.assign(estado, dados, { arquivo: `Dashy · pipeline de ${dataHora(Date.now())}${r.parcial ? ' (leitura parcial)' : ''}`, atual: -1, filtroEtapa: '' });
    Object.assign(tela, { anotando: false, mensagem: { texto: `${dados.contatos.length} leads lidos do pipeline do Dashy.`, tipo: 'ok' } });
    await salvar();
  } catch (erro) {
    tela.mensagem = { texto: 'Não consegui ler o pipeline do Dashy: ' + erro.message, tipo: 'erro' };
  } finally {
    tela.lendoDashy = false;
    render();
  }
}

// ---------- Tela ----------

function mostrar(id, visivel) { $(id).hidden = !visivel; }
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;

function render() {
  const validos = estado.contatos.filter((c) => c.numero);
  const comLista = validos.length > 0;
  const contato = contatoAtual();
  const contagem = etapas();
  if (estado.filtroEtapa && !contagem.has(estado.filtroEtapa)) estado.filtroEtapa = '';
  const indices = fila();
  const naFila = indices.map((i) => estado.contatos[i]);
  const feitos = naFila.filter(trabalhado).length;
  const pulados = naFila.filter((c) => !trabalhado(c) && naoLigar(c)).length;
  const faltam = naFila.length - feitos - pulados;

  // Planilha
  $('infoLista').textContent = comLista
    ? `${MODO_GOOGLE ? 'Planilha Google: ' : ''}${estado.arquivo} · ${validos.length} leads` +
      (estado.ignoradas ? ` · ${plural(estado.ignoradas, 'linha sem telefone ignorada', 'linhas sem telefone ignoradas')}` : '')
    : MODO_GOOGLE ? 'Planilha Google sem leads com telefone.' : 'Nenhuma planilha importada.';
  $('exportar').disabled = !comLista;

  // Números e filtro
  mostrar('numeros', comLista);
  if (comLista) {
    const opcoes = [['', `Todas as etapas (${validos.length})`], ...[...contagem].map(([e, n]) => [e, `${e} (${n})`])];
    $('filtroEtapa').replaceChildren(...opcoes.map(([valor, texto]) => new Option(texto, valor)));
    $('filtroEtapa').value = estado.filtroEtapa;

    $('numTotal').textContent = validos.length;
    $('numEtapa').textContent = naFila.length;
    $('legEtapa').textContent = estado.filtroEtapa ? 'Nesta etapa' : 'Todas as etapas';
    $('numFaltam').textContent = faltam;
    $('barra').style.width = naFila.length ? `${(feitos / naFila.length) * 100}%` : '0';
    const quantos = (r) => naFila.filter((c) => c.resultado === r).length;
    const partes = [
      ['Atendeu', 'atendeu', 'atenderam'], ['Não atendeu', 'não atendeu', 'não atenderam'],
      ['Agendou', 'agendou', 'agendaram'], ['Descartado', 'descartado', 'descartados'],
    ].filter(([r]) => quantos(r) > 0).map(([r, um, varios]) => plural(quantos(r), um, varios));
    if (pulados) partes.push(plural(pulados, 'marcado para não ligar', 'marcados para não ligar'));
    $('resumo').textContent = [plural(feitos, 'trabalhado', 'trabalhados'), ...partes].join(' · ');
  }

  // Modo automático
  $('modoAuto').checked = estado.modoAuto;
  $('caixaAuto').classList.toggle('ligado', estado.modoAuto);
  mostrar('caixaAuto', comLista);
  $('infoAuto').textContent = !estado.modoAuto
    ? 'Desligado: você registra o resultado de cada ligação.'
    : tela.erroConsulta
      ? `Sem retorno da Api4Com (${tela.erroConsulta}). Tentando de novo…`
      : !podeConsultar() && !estado.config.modoTeste
        ? 'Precisa do token da Api4Com (Configurações) para saber quando a ligação termina.'
        : 'Ligado: quando a ligação termina, registra Atendeu ou Não atendeu (caixa postal, cancelada…) e liga para o próximo.';
  $('caixaAuto').classList.toggle('erro', estado.modoAuto && Boolean(tela.erroConsulta));

  // Cartão do lead
  const posicao = contato ? indices.indexOf(estado.atual) : -1;
  $('posicao').textContent = !comLista ? '' : !contato ? 'Pronto para começar'
    : posicao >= 0 ? `Lead ${posicao + 1} de ${indices.length}` : 'Lead atual (fora da etapa selecionada)';
  $('nome').textContent = !comLista ? (MODO_GOOGLE ? 'Nenhum lead na planilha' : 'Importe a planilha para começar')
    : contato ? (contato.nome || 'Lead sem nome') : `${naFila.length} leads na fila`;
  mostrar('frase', Boolean(contato));
  mostrar('blocoTelefone', Boolean(contato));
  mostrar('linhaCampanha', Boolean(contato?.campanha));
  if (contato) {
    $('etapa').textContent = etapaDe(contato);
    $('telefone').textContent = telefoneLegivel(contato);
    $('campanha').textContent = contato.campanha;
  }
  renderTentativas(contato);

  let status = tela.mensagem;
  const fim = contato?.chamada?.dados;
  if (!status && contato && !contato.resultado && fim) {
    status = fim.atendida
      ? { texto: `Ligação atendida e encerrada · duração ${duracaoTexto(fim.duracao)}. Registre o resultado.`, tipo: 'atendeu' }
      : { texto: `Ligação encerrada: ${fim.motivo}. Registre o resultado.`, tipo: 'aviso' };
  }
  if (!status && contato && naoLigar(contato) && !contato.resultado) {
    status = { texto: 'Este lead está marcado para não ligar (ele fica fora da fila).', tipo: 'aviso' };
  }
  if (!status && contato) {
    const quando = contato.ligadoEm ? ` · ligação em ${dataHora(contato.ligadoEm)}` : '';
    const usuario = textoDoUsuario(contato.anotacao);
    const dados = linhaLigacao({ ...contato, resultado: '' }).replace(/\n/g, ' · ');
    const nota = (usuario ? `. "${usuario}"` : '') + (dados ? `. ${dados}` : '');
    if (contato.resultado === 'Atendeu') {
      status = { texto: 'Atendeu' + quando + nota, tipo: 'atendeu' };
    } else if (contato.resultado === 'Agendou') {
      const reuniao = contato.agendamento ? dataHora(contato.agendamento) : contato.agendamentoTexto;
      status = { texto: `Agendou reunião para ${reuniao}` + nota, tipo: 'atendeu' };
    } else if (contato.resultado === 'Descartado') {
      status = { texto: 'Descartado' + quando + nota, tipo: 'aviso' };
    } else if (contato.resultado) {
      status = { texto: contato.resultado + quando + (dados ? `. ${dados}` : ''), tipo: 'aviso' };
    } else if (contato.ligadoEm) {
      status = { texto: `Ligação disparada em ${dataHora(contato.ligadoEm)}. Ao terminar, registre o resultado.`, tipo: 'ok' };
    } else {
      status = { texto: 'Ligação ainda não disparada.', tipo: 'aviso' };
    }
  }
  mostrar('status', Boolean(status));
  if (status) {
    $('status').textContent = status.texto;
    $('status').className = 'status ' + (status.tipo || '');
  }

  // Botões: o que aparece depende de onde o lead atual está
  const emLigacao = Boolean(contato && ligado(contato) && !contato.resultado);
  const semDisparo = Boolean(contato && !ligado(contato) && !contato.resultado);
  const livre = comLista && (!contato || Boolean(contato.resultado));
  const acabou = livre && faltam === 0;

  mostrar('btnIniciar', livre && !acabou);
  $('txtIniciar').textContent = estado.modoAuto
    ? (feitos === 0 && !contato ? 'Começar no modo automático' : 'Continuar no modo automático')
    : feitos === 0 && !contato ? 'Ligar para o primeiro lead' : 'Ligar para o próximo';
  // Os botões de atendimento aparecem sempre que há um lead na tela sem resultado,
  // inclusive quando a ligação deu erro (ex.: para descartar um número inválido)
  const pendente = emLigacao || semDisparo;
  if (!pendente) tela.wpp = false;
  mostrar('caixaModelos', tela.modelos);
  mostrar('caixaResultado', pendente && !tela.anotando && !tela.wpp && !tela.modelos);
  mostrar('caixaAnotacao', pendente && tela.anotando && !tela.wpp && !tela.modelos);
  mostrar('caixaWhatsapp', pendente && tela.wpp && !tela.modelos);
  mostrar('lnkDiscarDeNovo', emLigacao && !tela.anotando && !tela.wpp && !tela.modelos);
  mostrar('caixaErro', semDisparo && !tela.discando && !tela.anotando);
  mostrar('caixaFim', acabou);

  for (const id of ['btnIniciar', 'btnNaoAtendeu', 'btnAtendeu', 'btnAgendou', 'btnDescartar', 'btnWhatsapp', 'btnDiscarDeNovo', 'btnPular', 'lnkDiscarDeNovo', 'modoAuto']) {
    $(id).disabled = tela.discando || tela.gravando;
  }
  $('btnSalvarProximo').disabled = $('btnSoSalvar').disabled = tela.gravando;

  renderTabelas(comLista, indices);
  renderLista(comLista, indices);
  renderDashy();
  renderProxima();
}

const ICONE_BANDEIRA = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4m0 0h11l-2 4 2 4H5"/></svg>';
const ICONE_TELEFONE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';

// Lista de todos os leads da etapa, com busca e o telefone para ligar
function renderLista(comLista, indices) {
  mostrar('listaLeads', comLista);
  if (!comLista) return;
  const termo = semAcento($('buscaLista').value);
  const digitosBusca = $('buscaLista').value.replace(/\D/g, '');
  const achados = indices.filter((i) => {
    const c = estado.contatos[i];
    if (!termo) return true;
    return semAcento(c.nome).includes(termo) || (digitosBusca.length >= 3 && c.numero.includes(digitosBusca));
  });
  const mostrados = achados.slice(0, 300);
  $('contaLista').textContent = achados.length > mostrados.length
    ? `${mostrados.length} de ${achados.length} (use a busca)` : plural(achados.length, 'lead', 'leads');
  const marcados = Object.keys(estado.naoLigar).length;
  const naEtapa = indices.filter((i) => naoLigar(estado.contatos[i])).length;
  mostrar('infoNaoLigar', marcados > 0);
  $('txtNaoLigar').textContent = `${plural(marcados, 'lead marcado', 'leads marcados')} para não ligar` +
    (estado.filtroEtapa && naEtapa !== marcados ? ` (${naEtapa} nesta etapa)` : '') + '.';
  $('itensLista').replaceChildren(...mostrados.map((i) => {
    const c = estado.contatos[i];
    const li = document.createElement('li');
    const marcado = naoLigar(c);
    li.className = [i === estado.atual ? 'atual' : '', marcado ? 'nao-ligar' : ''].join(' ').trim();
    const dados = document.createElement('div');
    dados.className = 'dados-lead';
    const nome = document.createElement('strong');
    nome.textContent = c.nome || '—';
    const info = document.createElement('small');
    info.textContent = `${telefoneLegivel(c)} · ${etapaDe(c)}`;
    dados.append(nome, info);
    const status = c.resultado || (ligado(c) ? 'Em ligação' : marcado ? 'Não ligar' : 'Na fila');
    const pilula = document.createElement('span');
    pilula.className = 'pilula ' + (CLASSE_STATUS[status] || '');
    pilula.textContent = status;
    // Bandeira: marca/desmarca "não ligar" (fica fora da fila, no automático e no manual)
    const bandeira = document.createElement('button');
    bandeira.type = 'button';
    bandeira.className = 'marcar-lead' + (marcado ? ' marcado' : '');
    bandeira.title = marcado ? 'Marcado para não ligar. Clique para voltar à fila.' : 'Não ligar para este lead (tira da fila)';
    bandeira.setAttribute('aria-label', bandeira.title);
    bandeira.setAttribute('aria-pressed', String(marcado));
    bandeira.dataset.marcar = i;
    bandeira.innerHTML = ICONE_BANDEIRA;
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.className = 'ligar-lead';
    botao.title = `Ligar para ${c.nome || telefoneLegivel(c)}`;
    botao.setAttribute('aria-label', botao.title);
    botao.dataset.indice = i;
    botao.disabled = tela.discando;
    botao.innerHTML = ICONE_TELEFONE;
    li.append(dados, pilula, bandeira, botao);
    return li;
  }));
}

// Extensão: situação da ponte com a Planilha Google (gravada pelo background.js)
async function mostrarSituacaoPonte() {
  const { ponteStatus: p } = await chrome.storage.local.get('ponteStatus');
  mostrar('statusPonte', Boolean(p));
  if (!p) return;
  $('statusPonte').textContent = `Ponte com a Planilha Google: última busca às ${hora(p.quando)}` +
    (p.feitas ? ` · ${plural(p.feitas, 'tarefa criada', 'tarefas criadas')} hoje` : '') +
    (p.mensagem ? ` · ${p.mensagem}` : '');
}

function renderDashy() {
  if (MODO_GOOGLE) {
    mostrar('avisoTeste', Boolean(estado.config.modoTeste));
    mostrar('caixaDashy', Boolean(tela.dashy));
    if (tela.dashy) {
      $('statusDashy').textContent = tela.dashy.texto;
      $('caixaDashy').className = 'caixa-dashy ' + (tela.dashy.tipo || '');
    }
    return;
  }
  if (!EH_EXTENSAO) return;
  mostrar('avisoTeste', Boolean(estado.config.modoTeste));
  mostrar('btnLerDashy', true);
  $('btnLerDashy').disabled = tela.lendoDashy;
  mostrar('progressoDashy', tela.lendoDashy);
  mostrar('btnPararDashy', tela.lendoDashy);
  mostrar('caixaDashy', Boolean(tela.dashy));
  if (tela.dashy) {
    $('statusDashy').textContent = tela.dashy.texto;
    $('caixaDashy').className = 'caixa-dashy ' + (tela.dashy.tipo || '');
  }
  mostrar('btnRepetirDashy', tela.dashy?.tipo === 'erro' && Boolean(tela.dashy.contato && tela.dashy.acao));
}

// ---------- Tabelas: últimos 10 e próximos 10 ----------

const CLASSE_STATUS = {
  Atendeu: 'atendeu', 'Não atendeu': 'nao-atendeu', Agendou: 'agendou', Descartado: 'descartado',
  'Em ligação': 'em-ligacao', 'Na fila': 'na-fila', 'Não ligar': 'nao-ligar', Pulado: 'na-fila',
};

function linhaTabela(c, status) {
  const tr = document.createElement('tr');
  for (const texto of [c.nome || '—', etapaDe(c), telefoneLegivel(c)]) {
    const td = document.createElement('td');
    td.textContent = texto;
    tr.append(td);
  }
  const td = document.createElement('td');
  const pilula = document.createElement('span');
  pilula.className = 'pilula ' + (CLASSE_STATUS[status] || '');
  pilula.textContent = status;
  if (status === 'Agendou' && c.agendamento) pilula.title = 'Reunião: ' + dataHora(c.agendamento);
  td.append(pilula);
  tr.append(td);
  return tr;
}

function renderTabelas(comLista, indices) {
  mostrar('historico', comLista);
  if (!comLista) return;

  // Últimos 10: as ligações mais recentes (todas as etapas)
  const ultimos = estado.contatos
    .filter((c) => c.numero && c.ligadoEm)
    .sort((a, b) => b.ligadoEm - a.ligadoEm)
    .slice(0, 10);
  $('tabelaUltimos').replaceChildren(...ultimos.map((c) => linhaTabela(c, c.resultado || 'Em ligação')));
  mostrar('vazioUltimos', ultimos.length === 0);

  // Próximos 10: quem vem depois na fila da etapa selecionada
  const proximos = indices
    .filter((i) => i !== estado.atual && !trabalhado(estado.contatos[i]) && !naoLigar(estado.contatos[i]))
    .slice(0, 10)
    .map((i) => estado.contatos[i]);
  $('tabelaProximos').replaceChildren(...proximos.map((c) => linhaTabela(c, 'Na fila')));
  mostrar('vazioProximos', proximos.length === 0);
}

// ---------- Configurações ----------

async function sha256(texto) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function renderConfig() {
  const liberada = tela.configLiberada;
  const aberta = liberada ? !$('conteudoConfig').hidden : !$('formSenha').hidden;
  $('cadeado').classList.toggle('aberto', liberada);
  $('cadeado').setAttribute('aria-label', liberada ? 'desbloqueado' : 'bloqueado');
  $('abrirConfig').setAttribute('aria-expanded', String(aberta));
  $('infoToken').textContent = MODO_GOOGLE
    ? (tela.tokenNoServidor
      ? 'O token da Api4Com está salvo na sua conta Google. O ramal é descoberto pelo token. Para trocar, cole o novo e clique em Salvar.'
      : 'Nenhum token salvo. Cole o SEU token da Api4Com e clique em Salvar: o ramal é descoberto sozinho e tudo fica salvo na sua conta Google.')
    : EH_EXTENSAO
    ? 'Na extensão, preencha o token da Api4Com (ou gere com e-mail e senha) para ligar sozinha.'
    : tela.tokenNoServidor
      ? 'O token da Api4Com já está guardado no servidor: não precisa preencher.'
      : 'Nenhum token guardado no servidor. Preencha o token (ou gere com e-mail e senha) para ligar sozinha.';
}

function alternarConfig() {
  if (tela.configLiberada) {
    $('conteudoConfig').hidden = !$('conteudoConfig').hidden;
  } else {
    $('formSenha').hidden = !$('formSenha').hidden;
    if (!$('formSenha').hidden) $('senhaConfig').focus();
  }
  renderConfig();
}

async function conferirSenha(evento) {
  evento.preventDefault();
  if (await sha256($('senhaConfig').value.trim()) !== HASH_SENHA_CONFIG) {
    $('erroSenha').textContent = 'Senha incorreta.';
    $('senhaConfig').select();
    return;
  }
  tela.configLiberada = true;
  $('senhaConfig').value = '';
  $('erroSenha').textContent = '';
  $('formSenha').hidden = true;
  $('conteudoConfig').hidden = false;
  renderConfig();
}

function trancarConfig() {
  tela.configLiberada = false;
  $('conteudoConfig').hidden = true;
  $('statusConfig').textContent = '';
  renderConfig();
}

function lerFormulario() {
  return {
    ramal: $('ramal').value.trim(),
    token: $('token').value.trim(),
    dashyTarefa: $('dashyTarefa').checked,
    dashySeletorCard: $('dashySeletorCard').value.trim(),
    modoTeste: $('modoTeste').checked,
    ponteUrl: $('ponteUrl').value.trim(),
    contagemDesde: $('contagemDesde').value || CONFIG_PADRAO.contagemDesde,
  };
}

function preencherFormulario(c) {
  $('ramal').value = c.ramal;
  $('token').value = c.token;
  $('dashyTarefa').checked = c.dashyTarefa !== false;
  $('dashySeletorCard').value = c.dashySeletorCard || '';
  $('modoTeste').checked = Boolean(c.modoTeste);
  $('ponteUrl').value = c.ponteUrl || '';
  $('contagemDesde').value = c.contagemDesde || CONFIG_PADRAO.contagemDesde;
}

// Mudou a data inicial da contagem: conta de novo as tentativas do lead atual
function aoMudarContagem(antes) {
  if ((estado.config.contagemDesde || '') === antes) return;
  const c = contatoAtual();
  if (c) { c.tentativas = null; atualizarTentativas(c); }
}

async function salvarConfig() {
  if (!tela.configLiberada) return;
  if (MODO_GOOGLE) {
    // Ramal e token ficam na conta Google (valem no celular e no PC); o token não volta para a tela
    try {
      const formulario = lerFormulario();
      const r = await servidor('salvarConfig', formulario);
      const antes = estado.config.contagemDesde;
      estado.config.contagemDesde = formulario.contagemDesde;
      aoMudarContagem(antes);
      estado.config.ramal = r.ramal;
      $('ramal').value = r.ramal || '';
      tela.tokenNoServidor = r.tokenSalvo;
      $('token').value = '';
      atualizarPonte();
      $('statusConfig').textContent = !r.tokenSalvo ? 'Salvo. Falta colar o token da Api4Com.'
        : r.ramal ? `Salvo na sua conta Google. Ramal ${r.ramal}${r.ramalDetectado ? ' (descoberto pelo token)' : ''}.`
          : 'Token salvo, mas não encontrei o ramal dele na Api4Com. Confira se o token é do seu usuário.';
    } catch (erro) {
      $('statusConfig').textContent = 'Não consegui salvar: ' + (erro.message || erro);
    }
    renderConfig();
    return;
  }
  const tokenAnterior = estado.config.token;
  const contagemAnterior = estado.config.contagemDesde;
  // Mantém o que não está no formulário (modelos de WhatsApp, seu nome, XPaths do Dashy)
  estado.config = { ...estado.config, ...lerFormulario() };
  let aviso = 'Configurações salvas.';
  // Na extensão, o ramal é descoberto pelo token (cada colaborador só cola o próprio token)
  if (EH_EXTENSAO && estado.config.token && estado.config.token !== tokenAnterior) {
    const ramal = await ramalPeloToken(estado.config.token);
    if (ramal) {
      estado.config.ramal = ramal;
      $('ramal').value = ramal;
      aviso = `Configurações salvas. Ramal ${ramal} (descoberto pelo token).`;
    }
  }
  await armazenamento.set({ config: estado.config });
  $('statusConfig').textContent = aviso;
  aoMudarContagem(contagemAnterior);
  render();
}

// Login da Api4Com: devolve o token de acesso (campo "id" da resposta)
async function gerarToken() {
  const email = $('email').value.trim();
  const senha = $('senha').value;
  if (!email || !senha) { $('statusConfig').textContent = 'Preencha o e-mail e a senha.'; return; }
  $('statusConfig').textContent = 'Gerando token…';
  if (MODO_GOOGLE) {
    const r = await servidor('gerarToken', email, senha).catch((e) => ({ erro: e.message || String(e) }));
    $('senha').value = '';
    if (r.erro) {
      $('statusConfig').textContent = `Não consegui gerar o token (${r.erro}). Confira e-mail e senha, ou cole o token.`;
    } else {
      tela.tokenNoServidor = true;
      if (r.ramal) { estado.config.ramal = r.ramal; $('ramal').value = r.ramal; }
      $('statusConfig').textContent = 'Token gerado e salvo na sua conta Google.' + (r.ramal ? ` Ramal ${r.ramal}.` : '');
      renderConfig();
    }
    return;
  }
  try {
    const resposta = await fetch(URL_LOGIN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: senha }),
    });
    const dados = await resposta.json().catch(() => ({}));
    if (!resposta.ok || !dados.id) throw new Error(`HTTP ${resposta.status}`);
    let token = dados.id;
    if (EH_EXTENSAO) {
      // Troca o token do login (temporário) por um que nunca expira
      const permanente = await fetch(`${API4COM}/users/accessTokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: token },
        body: JSON.stringify({ ttl: -1 }),
      }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
      token = permanente.id || token;
    }
    $('token').value = token;
    $('senha').value = '';
    await salvarConfig();
    $('statusConfig').textContent = 'Token gerado e salvo.';
  } catch (erro) {
    $('statusConfig').textContent = `Não consegui gerar o token (${erro.message}). ` +
      'Confira e-mail e senha, ou peça o token de API ao administrador da Api4Com e cole no campo Token.';
  }
}

// ---------- Início ----------

async function iniciar() {
  const chaves = ['arquivo', 'cabecalho', 'colRegistro', 'contatos', 'atual', 'ultimaChamada', 'filtroEtapa', 'ignoradas', 'config',
    'proximaAcao', 'naoLigar', 'modoAuto', 'tema'];
  const salvo = await armazenamento.get(chaves).catch(() => ({}));
  // Listas salvas pela versão anterior não tinham estes campos
  const contatos = (salvo.contatos || []).map((c) => ({
    linha: [c.nome, c.telefone, c.etapa, c.campanha], ligadoEm: null, ligadoEmTexto: '', resultado: '', anotacao: '',
    agendamento: null, agendamentoTexto: '', ...c,
  }));
  Object.assign(estado, {
    arquivo: salvo.arquivo || '',
    cabecalho: salvo.cabecalho || (salvo.contatos ? ['Nome', 'Telefone', 'Etapa', 'Campanha'] : null),
    colRegistro: salvo.colRegistro || {},
    contatos,
    atual: Number.isInteger(salvo.atual) ? salvo.atual : -1,
    ultimaChamada: salvo.ultimaChamada || '',
    proximaAcao: salvo.proximaAcao || null,
    filtroEtapa: salvo.filtroEtapa || '',
    ignoradas: salvo.ignoradas || 0,
    naoLigar: salvo.naoLigar && typeof salvo.naoLigar === 'object' ? salvo.naoLigar : {},
    modoAuto: Boolean(salvo.modoAuto),
    config: {
      ...CONFIG_PADRAO,
      ...(salvo.config || {}),
      ramal: salvo.config?.ramal || CONFIG_PADRAO.ramal,
      token: salvo.config?.token || CONFIG_PADRAO.token,
    },
  });
  aplicarTema(salvo.tema);
  preencherFormulario(estado.config);
  if (MODO_GOOGLE) {
    // A planilha Google é a fonte dos leads: sem importar, exportar nem modelo
    for (const id of ['baixarModelo', 'rotuloImportar', 'exportar', 'btnExportarFim']) mostrar(id, false);
    mostrar('btnAtualizar', true);
    $('textoFim').textContent = 'Todos os leads selecionados já foram trabalhados. Os registros estão na planilha.';
    $('token').placeholder = 'cole o token novo (vazio = manter o salvo)';
    $('ramal').value = '';
    $('ramal').placeholder = 'automático (descoberto pelo token)';
  }
  $('versao').textContent = `Discadora Life v${VERSAO} · ${MODO_GOOGLE ? 'Planilha Google' : EH_EXTENSAO ? 'extensão do Chrome' : 'site'}`;
  render();
  renderConfig();

  if (!MODO_GOOGLE && !EH_EXTENSAO) {
    // No site, pergunta ao servidor se o token padrão está configurado
    try {
      const r = await fetch('/api/status', { cache: 'no-store' });
      tela.tokenNoServidor = Boolean((await r.json()).tokenNoServidor);
    } catch { /* sem servidor: segue sem token padrão */ }
    renderConfig();
  }

  $('arquivo').addEventListener('change', importar);
  $('exportar').addEventListener('click', exportar);
  $('btnExportarFim').addEventListener('click', exportar);
  $('filtroEtapa').addEventListener('change', async (e) => {
    estado.filtroEtapa = e.target.value;
    render();
    await salvar();
  });
  $('btnIniciar').addEventListener('click', () => comTrava(ligarParaProximo));
  $('btnNaoAtendeu').addEventListener('click', naoAtendeu);
  $('btnAtendeu').addEventListener('click', () => abrirAnotacao('Atendeu'));
  $('btnAgendou').addEventListener('click', () => abrirAnotacao('Agendou'));
  $('btnDescartar').addEventListener('click', () => abrirAnotacao('Descartado'));
  $('btnWhatsapp').addEventListener('click', abrirWhatsapp);
  $('proximaData').addEventListener('change', aoMudarProxima);
  $('proximaHora').addEventListener('change', aoMudarProxima);
  $('modeloWpp').addEventListener('change', trocarModeloWhatsapp);
  $('btnEnviarWpp').addEventListener('click', enviarWhatsapp);
  $('btnVoltarWpp').addEventListener('click', () => { tela.wpp = false; render(); retomarAutomatico(); });
  // Modo automático e visual
  $('modoAuto').addEventListener('change', alternarModoAuto);
  $('btnTema').addEventListener('click', trocarTema);
  // Modelos de WhatsApp (engrenagem): chips com as chaves que o modelo troca pelos dados do lead
  $('chavesModelo').replaceChildren(...Object.entries(CHAVES_WPP).map(([chave, rotulo]) => {
    const chip = Object.assign(document.createElement('button'), { type: 'button', className: 'chip-chave', textContent: rotulo, title: `{${chave}}` });
    chip.dataset.chave = chave;
    return chip;
  }));
  $('btnModelosWpp').addEventListener('click', abrirModelos);
  $('btnFecharModelos').addEventListener('click', fecharModelos);
  $('btnNovoModelo').addEventListener('click', () => editarModelo('novo'));
  $('btnSalvarModelo').addEventListener('click', salvarModelo);
  $('btnCancelarModelo').addEventListener('click', () => { tela.editandoModelo = null; renderModelos(); });
  $('btnRestaurarModelos').addEventListener('click', restaurarModelos);
  $('textoModelo').addEventListener('input', atualizarPrevia);
  $('consultor').addEventListener('change', () => guardarModelos(modelosWhatsapp(), $('consultor').value.trim()));
  $('chavesModelo').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-chave]');
    if (chip) inserirChave(`{${chip.dataset.chave}}`);
  });
  $('listaModelos').addEventListener('click', (e) => {
    const editar = e.target.closest('[data-editar]');
    const apagar = e.target.closest('[data-excluir]');
    if (editar) editarModelo(editar.dataset.editar);
    if (apagar) excluirModelo(apagar.dataset.excluir);
  });
  $('buscaLista').addEventListener('input', () => render());
  $('itensLista').addEventListener('click', (e) => {
    const marcar = e.target.closest('.marcar-lead');
    if (marcar) { alternarNaoLigar(Number(marcar.dataset.marcar)); return; }
    const botao = e.target.closest('.ligar-lead');
    if (botao) ligarPara(Number(botao.dataset.indice));
  });
  $('btnLimparNaoLigar').addEventListener('click', limparNaoLigar);
  $('btnSalvarProximo').addEventListener('click', () => salvarAnotacao(true));
  $('btnSoSalvar').addEventListener('click', () => salvarAnotacao(false));
  $('btnCancelarAnotacao').addEventListener('click', () => { tela.anotando = false; render(); retomarAutomatico(); });
  $('btnDiscarDeNovo').addEventListener('click', discarAtual);
  $('lnkDiscarDeNovo').addEventListener('click', discarAtual);
  $('btnPular').addEventListener('click', pular);
  if (MODO_GOOGLE) {
    mostrar('cfgDashy', true);
    for (const id of ['rotuloSeletorCard', 'rotuloPonteUrl']) mostrar(id, false);
    // Modo teste: só nesta tela, sem salvar (desliga ao recarregar a página)
    estado.config.modoTeste = false;
    $('modoTeste').checked = false;
    $('modoTeste').addEventListener('change', () => { estado.config.modoTeste = $('modoTeste').checked; render(); });
    $('rotuloModoTeste').querySelector('span').innerHTML =
      '<strong>Modo teste:</strong> não faz ligações (vale só nesta tela e desliga ao recarregar). Serve para testar os botões e as tarefas no Dashy.';
    $('textoDashyTarefa').textContent = 'Registrar no Dashy a atividade de cada resultado (Não atendeu, Atendeu, Agendou, Descartado e WhatsApp), ' +
      'com a próxima ação na data e hora fixadas. Quem registra é a extensão da Discadora no PC, com o Chrome e o Dashy abertos (em até 30 s).';
    $('dashyTarefa').addEventListener('change', salvarConfig);
    setInterval(() => { if (tela.ponte?.ativa) atualizarPonte(); }, 30000);
  }
  if (EH_EXTENSAO) {
    mostrar('cfgDashy', true);
    mostrarSituacaoPonte();
    chrome.storage.onChanged.addListener((mudou) => {
      if (mudou.ponteStatus) mostrarSituacaoPonte();
      if (mudou.config?.newValue?.ponteUrl !== undefined && mudou.config.newValue.ponteUrl !== $('ponteUrl').value) {
        estado.config.ponteUrl = mudou.config.newValue.ponteUrl;
        $('ponteUrl').value = estado.config.ponteUrl;
      }
    });
    $('ponteUrl').addEventListener('change', async () => { await salvarConfig(); chrome.runtime.sendMessage({ tipo: 'ponte:agora' }).catch(() => {}); });
    $('btnLerDashy').addEventListener('click', lerPipelineDashy);
    $('btnPararDashy').addEventListener('click', () => conversaDashy?.postMessage({ tipo: 'cancelar' }));
    $('btnRepetirDashy').addEventListener('click', () => tela.dashy?.contato && acaoDashy(tela.dashy.contato, tela.dashy.acao));
    $('dashyTarefa').addEventListener('change', salvarConfig);
    $('dashySeletorCard').addEventListener('change', salvarConfig);
    $('modoTeste').addEventListener('change', async () => { await salvarConfig(); render(); });
  }
  $('abrirConfig').addEventListener('click', alternarConfig);
  $('formSenha').addEventListener('submit', conferirSenha);
  $('trancarConfig').addEventListener('click', trancarConfig);
  $('salvar').addEventListener('click', salvarConfig);
  $('gerarToken').addEventListener('click', gerarToken);
  $('ramal').addEventListener('change', salvarConfig);
  $('token').addEventListener('change', salvarConfig);
  $('contagemDesde').addEventListener('change', salvarConfig);

  if (MODO_GOOGLE) {
    $('btnAtualizar').addEventListener('click', carregarPlanilhaGoogle);
    await carregarPlanilhaGoogle();
    return;
  }
  // Ligações que estavam em andamento quando o painel foi fechado: continua acompanhando
  if (chamadasAbertas().length) acompanharLigacoes();
  const atual = contatoAtual();
  if (atual) atualizarTentativas(atual);
  retomarAutomatico();
}

iniciar();
