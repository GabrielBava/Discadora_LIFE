/**
 * Discadora Life (Grupo Life Brasil) — versão Planilhas Google (Google Apps Script).
 *
 * Cole este arquivo em Extensões → Apps Script da planilha de leads, junto com o
 * arquivo HTML "Discadora". Ele:
 *  - mostra a Discadora (doGet), que abre no celular e no PC;
 *  - lê os leads da primeira aba da planilha;
 *  - liga pela API da Api4Com com o token salvo na sua conta Google; o ramal é descoberto
 *    pelo próprio token (e buscado de novo se mudar), então cada colaborador só cola o token;
 *  - grava "Data/hora da ligação", "Resultado", "Anotação" e "Reunião agendada" nas
 *    colunas ao lado dos dados e, quando a ligação termina, os dados dela que a Api4Com
 *    devolve (ID, ramal, início, fim, duração, motivo do desligamento e gravação);
 *  - consulta a lista de chamadas da Api4Com (GET /calls) para o modo automático e para
 *    contar as tentativas de contato de cada lead;
 *  - guarda os leads marcados para não ligar na aba "Não ligar" (pelo telefone, então a
 *    marcação continua quando a base muda).
 *
 * Ponte com o Dashy CRM: com a opção ligada, cada resultado (Não atendeu, Atendeu, Agendou,
 * Descartado) e cada WhatsApp enviado vira um pedido de atividade (com a próxima ação) na aba
 * "Fila Dashy". A extensão do Chrome, no PC com o Dashy aberto, busca os pedidos por este
 * mesmo link (?acao=fila), cria a tarefa "Ligação - Nova Tentativa" no Dashy e devolve o
 * resultado (?acao=concluir). O link só responde para a sua conta Google.
 *
 * O token NÃO fica neste código: ele é salvo pela tela de Configurações da Discadora
 * (PropertiesService, privado da sua conta).
 *
 * Ligações (documentação oficial: developers.api4com.com, "Integração utilizando Webphone
 * API4COM"): POST /calls liga primeiro para o ramal, o Webphone atende sozinho e então a
 * Api4Com liga para o lead. A Api4Com aceita uma ligação por vez por usuário; por isso,
 * quando o usuário clica para ligar de novo, a ligação anterior (se ainda estiver ativa)
 * é encerrada antes. Fora isso, a Discadora não desliga nada.
 */

// Precisa ser igual ao VERSAO do Discadora.html (a tela avisa se não for)
const VERSAO = '1.9.0';
const API4COM = 'https://api.api4com.com/api/v1';
const TITULOS_REGISTRO = {
  ligadoEm: 'Data/hora da ligação', resultado: 'Resultado', anotacao: 'Anotação', agendamento: 'Reunião agendada',
};
// Dados da ligação (GET /calls da Api4Com), em colunas criadas quando chegam
const TITULOS_LIGACAO = {
  id: 'ID da ligação', ramal: 'Ramal', inicio: 'Início da ligação', fim: 'Fim da ligação',
  duracao: 'Duração', motivo: 'Motivo do desligamento', gravacao: 'Gravação',
};
const GATEWAY = 'discadora-life';
const ABA_NAO_LIGAR = 'Não ligar';
const CAB_NAO_LIGAR = ['Telefone', 'Nome', 'Marcado em'];
const CONTAGEM_PADRAO = '2026-09-01';
const ABA_FILA = 'Fila Dashy';
const CAB_FILA = ['ID', 'Pedido em', 'Nome', 'Telefone', 'Dia', 'Horário', 'Situação', 'Detalhe', 'Atualizado em', 'Tipo', 'Título', 'Texto', 'Próxima ação', 'Canal'];
const TITULO_PADRAO = 'Ligação - Nova Tentativa';

function doGet(e) {
  // Pedidos da extensão (ponte com o Dashy): respondem em JSON
  const acao = e && e.parameter && e.parameter.acao;
  if (acao) {
    let resposta;
    try { resposta = apiPonte_(e.parameter); } catch (erro) { resposta = { ok: false, erro: erro.message }; }
    return ContentService.createTextOutput(JSON.stringify(resposta)).setMimeType(ContentService.MimeType.JSON);
  }
  return HtmlService.createHtmlOutputFromFile('Discadora')
    .setTitle('Discadora Life · Grupo Life Brasil')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// ---------- Leitura ----------

function lerPlanilha() {
  const planilha = SpreadsheetApp.getActiveSpreadsheet();
  const aba = aba_();
  const linhas = aba.getDataRange().getValues().map((linha) => linha.map(texto_));
  const config = config_();
  const props = PropertiesService.getUserProperties();
  let modelos = null;
  try { modelos = JSON.parse(props.getProperty('MODELOS_WPP') || 'null'); } catch (e) { /* modelos padrão */ }
  return {
    nome: `${planilha.getName()} · ${aba.getName()}`,
    linhas,
    ramal: config.ramal,
    tokenSalvo: Boolean(config.token),
    ponte: statusPonte(),
    versao: VERSAO,
    consultor: props.getProperty('CONSULTOR') || '',
    modelosWhatsapp: modelos,
    contagemDesde: props.getProperty('CONTAGEM_DESDE') || CONTAGEM_PADRAO,
    naoLigar: lerNaoLigar_(),
  };
}

// ---------- Ligação ----------

/**
 * Liga para o lead e grava a data/hora do disparo na planilha.
 * ref = { linha, numero, colTelefone } (o servidor confere a linha pelo telefone).
 * dados = { telefone, callRef } (telefone no formato +55DDDNUMERO; callRef vai nos metadados
 * da ligação e ajuda a achá-la na lista de chamadas). Devolve { ligadoEm, ramal, id }.
 */
function discar(ref, dados) {
  const config = config_();
  if (!config.token) {
    return { erro: 'Nenhum token da Api4Com salvo. Abra Configurações, cole o token e clique em Salvar.' };
  }
  const trava = LockService.getScriptLock();
  trava.waitLock(30000);
  try {
    const aba = aba_();
    const linha = localizar_(aba, ref);
    const props = PropertiesService.getUserProperties();

    // Uma ligação por vez: encerra a anterior, se ainda estiver ativa
    const anterior = props.getProperty('ULTIMA_CHAMADA');
    if (anterior) {
      if (encerrar_(anterior, config.token)) Utilities.sleep(1500);
      props.deleteProperty('ULTIMA_CHAMADA');
    }

    // O ramal vem do token; se ainda não foi descoberto, descobre agora
    let ramal = config.ramal || atualizarRamal_(config.token);
    if (!ramal) return { erro: 'Não encontrei o seu ramal na Api4Com. Confira se o token é do seu usuário (com plano ativo).' };

    let resposta = ligar_(config.token, ramal, dados.telefone, dados.callRef);
    if (resposta.getResponseCode() === 404) {
      // Ramal não encontrado: ele mudou. Busca o atual pelo token e tenta uma vez de novo.
      const novo = atualizarRamal_(config.token);
      if (novo && novo !== ramal) {
        ramal = novo;
        resposta = ligar_(config.token, ramal, dados.telefone, dados.callRef);
      }
    }
    const status = resposta.getResponseCode();
    if (status < 200 || status >= 300) return { erro: mensagemErro_(status, resposta.getContentText()) };

    let id = '';
    try { id = JSON.parse(resposta.getContentText()).id || ''; } catch (e) { /* sem id */ }
    if (id) props.setProperty('ULTIMA_CHAMADA', id);

    const agora = new Date();
    const col = colunasRegistro_(aba);
    aba.getRange(linha, col.ligadoEm).setValue(agora).setNumberFormat('dd/mm/yyyy hh:mm');
    return { ligadoEm: agora.getTime(), ramal, id: String(id || '') };
  } finally {
    trava.releaseLock();
  }
}

/**
 * Grava o resultado do lead. campos = { resultado?, anotacao?, agendamento?, ligacao? }
 * resultado: Não atendeu, Atendeu, Agendou, Descartado ou Pulado. agendamento: data/hora da
 * reunião em milissegundos (só quando agendou). ligacao: dados da ligação que a Api4Com
 * devolveu { id, ramal, inicio, fim, duracao (s), motivo, gravacao }.
 */
function registrar(ref, campos) {
  const trava = LockService.getScriptLock();
  trava.waitLock(20000);
  try {
    const aba = aba_();
    const linha = localizar_(aba, ref);
    const col = colunasRegistro_(aba);
    if ('resultado' in campos) aba.getRange(linha, col.resultado).setValue(textoSeguro_(campos.resultado));
    if ('anotacao' in campos) aba.getRange(linha, col.anotacao).setValue(textoSeguro_(campos.anotacao));
    if (campos.agendamento) {
      aba.getRange(linha, col.agendamento).setValue(new Date(Number(campos.agendamento))).setNumberFormat('dd/mm/yyyy hh:mm');
    }
    if (campos.ligacao) gravarLigacao_(aba, linha, campos.ligacao);
    return true;
  } finally {
    trava.releaseLock();
  }
}

// ---------- Configurações (ficam na sua conta Google, valem em todos os aparelhos) ----------

// Ao salvar um token, o ramal é descoberto por ele. O ramal digitado só vale se não der
// para descobrir (ou se só o ramal foi alterado).
function salvarConfig(novo) {
  const props = PropertiesService.getUserProperties();
  novo = novo || {};
  let detectado = '';
  if (novo.token) {
    props.setProperty('API4COM_TOKEN', String(novo.token).trim());
    detectado = atualizarRamal_(String(novo.token).trim());
  }
  if (!detectado && novo.ramal) props.setProperty('RAMAL', String(novo.ramal).trim());
  if ('dashyTarefa' in novo) props.setProperty('DASHY_PONTE', novo.dashyTarefa ? 'sim' : 'nao');
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(novo.contagemDesde || ''))) props.setProperty('CONTAGEM_DESDE', novo.contagemDesde);
  const config = config_();
  return { ramal: config.ramal, tokenSalvo: Boolean(config.token), ramalDetectado: Boolean(detectado) };
}

/**
 * Gera um token que nunca expira com e-mail e senha da Api4Com (login + /users/accessTokens).
 * A senha não é salva.
 */
function gerarToken(email, senha) {
  const login = UrlFetchApp.fetch(`${API4COM}/users/login`, {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify({ email, password: senha }),
    muteHttpExceptions: true,
  });
  const temporario = json_(login).id;
  if (login.getResponseCode() !== 200 || !temporario) return { erro: `HTTP ${login.getResponseCode()}` };

  const permanente = UrlFetchApp.fetch(`${API4COM}/users/accessTokens`, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: temporario },
    payload: JSON.stringify({ ttl: -1 }),
    muteHttpExceptions: true,
  });
  const token = (permanente.getResponseCode() === 200 && json_(permanente).id) || temporario;
  PropertiesService.getUserProperties().setProperty('API4COM_TOKEN', token);
  const ramal = atualizarRamal_(token);
  return { tokenSalvo: true, semValidade: token !== temporario, ramal };
}

/**
 * Modelos de WhatsApp criados pelo usuário (engrenagem na caixa do WhatsApp) e o nome dele.
 * modelos = [{ id, titulo, texto }]. Ficam na sua conta Google.
 */
function salvarModelosWhatsapp(modelos, consultor) {
  if (!Array.isArray(modelos)) throw new Error('Modelos inválidos.');
  const limpos = modelos.slice(0, 40).map((m) => ({
    id: String(m.id || '').slice(0, 40), titulo: String(m.titulo || '').slice(0, 60), texto: String(m.texto || '').slice(0, 2000),
  })).filter((m) => m.titulo && m.texto);
  const json = JSON.stringify(limpos);
  if (json.length > 8500) throw new Error('Os modelos passaram do limite da conta Google (8.500 caracteres somados). Encurte ou apague algum.');
  const props = PropertiesService.getUserProperties();
  props.setProperty('MODELOS_WPP', json);
  props.setProperty('CONSULTOR', String(consultor || '').trim().slice(0, 60));
  return true;
}

// ---------- Lista de chamadas da Api4Com (modo automático e tentativas) ----------

/**
 * GET /calls com o filtro da tela ({ where, order, limit }). Devolve { status, reset, corpo }:
 * a tela trata o limite de consultas (15 por minuto na Api4Com) e os erros.
 */
function consultarChamadas(filtro) {
  const config = config_();
  if (!config.token) return { status: 401, reset: 0, corpo: null };
  const f = filtro && typeof filtro === 'object' ? filtro : {};
  f.limit = Math.min(Math.max(Number(f.limit) || 20, 1), 100);
  const r = UrlFetchApp.fetch(`${API4COM}/calls?page=1&filter=${encodeURIComponent(JSON.stringify(f))}`, {
    headers: { Authorization: config.token },
    muteHttpExceptions: true,
  });
  const cab = r.getHeaders() || {};
  const reset = Number(cab['RateLimit-Reset'] || cab['ratelimit-reset'] || cab['Ratelimit-Reset'] || 0) || 0;
  let corpo = json_(r);
  const lista = Array.isArray(corpo) ? corpo : Array.isArray(corpo.data) ? corpo.data : null;
  corpo = lista ? { data: lista.map(resumoChamada_), meta: corpo.meta || {} } : null;
  return { status: r.getResponseCode(), reset, corpo };
}

// Só o que a tela usa de cada ligação
function resumoChamada_(c) {
  const meta = c && c.metadata && typeof c.metadata === 'object' ? c.metadata : {};
  return {
    id: String(c.id || ''), to: String(c.to || ''), from: String(c.from || ''),
    started_at: c.started_at || null, ended_at: c.ended_at || null, duration: Number(c.duration) || 0,
    hangup_cause: c.hangup_cause || '', record_url: c.record_url || '',
    metadata: { callRef: meta.callRef || '', gateway: meta.gateway || '' },
  };
}

// Dados da ligação nas colunas ao lado dos registros
function gravarLigacao_(aba, linha, d) {
  const col = colunasLigacao_(aba);
  const data = (ms) => (ms ? new Date(Number(ms)) : '');
  const s = Math.max(0, Math.round(Number(d.duracao) || 0));
  const h = Math.floor(s / 3600);
  const duracao = h ? `${h}:${dois_(Math.floor((s % 3600) / 60))}:${dois_(s % 60)}` : `${dois_(Math.floor(s / 60))}:${dois_(s % 60)}`;
  const textos = { id: d.id, ramal: d.ramal, duracao, motivo: d.motivo, gravacao: d.gravacao };
  Object.keys(textos).forEach((k) => {
    aba.getRange(linha, col[k]).setNumberFormat('@').setValue(textoSeguro_(textos[k] || ''));
  });
  aba.getRange(linha, col.inicio).setValue(data(d.inicio)).setNumberFormat('dd/mm/yyyy hh:mm:ss');
  aba.getRange(linha, col.fim).setValue(data(d.fim)).setNumberFormat('dd/mm/yyyy hh:mm:ss');
}

// ---------- Não ligar (aba "Não ligar": um telefone por linha) ----------

/** Marca (marcar = true) ou desmarca o lead. lead = { numero, nome } */
function marcarNaoLigar(lead, marcar) {
  const chave = chaveTelefone_(lead && lead.numero);
  if (!chave) throw new Error('Lead sem telefone.');
  const trava = LockService.getScriptLock();
  trava.waitLock(20000);
  try {
    const aba = abaNaoLigar_();
    const ultima = aba.getLastRow();
    if (ultima > 1) {
      const valores = aba.getRange(2, 1, ultima - 1, 1).getValues();
      for (let i = valores.length - 1; i >= 0; i--) {
        if (chaveTelefone_(valores[i][0]) === chave) aba.deleteRow(i + 2);
      }
    }
    if (marcar) {
      const linha = aba.getLastRow() + 1;
      aba.getRange(linha, 1).setNumberFormat('@');
      aba.getRange(linha, 1, 1, 3).setValues([[chave, textoSeguro_(lead.nome || ''), new Date()]]);
      aba.getRange(linha, 3).setNumberFormat('dd/mm/yyyy hh:mm');
    }
    return true;
  } finally {
    trava.releaseLock();
  }
}

/** Tira todas as marcações */
function limparNaoLigar() {
  const aba = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ABA_NAO_LIGAR);
  if (aba && aba.getLastRow() > 1) aba.deleteRows(2, aba.getLastRow() - 1);
  return true;
}

function lerNaoLigar_() {
  const aba = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ABA_NAO_LIGAR);
  if (!aba || aba.getLastRow() < 2) return [];
  return aba.getRange(2, 1, aba.getLastRow() - 1, 3).getValues()
    .filter((l) => chaveTelefone_(l[0]))
    .map((l) => ({ numero: chaveTelefone_(l[0]), nome: String(l[1] || ''), em: l[2] instanceof Date ? l[2].getTime() : 0 }));
}

function abaNaoLigar_() {
  const planilha = SpreadsheetApp.getActiveSpreadsheet();
  let aba = planilha.getSheetByName(ABA_NAO_LIGAR);
  if (!aba) {
    aba = planilha.insertSheet(ABA_NAO_LIGAR, planilha.getSheets().length);
    aba.appendRow(CAB_NAO_LIGAR);
    aba.getRange(1, 1, 1, CAB_NAO_LIGAR.length).setFontWeight('bold');
    aba.setFrozenRows(1);
  }
  return aba;
}

// Telefone sem país e sem zeros na frente (mesma regra da tela)
function chaveTelefone_(v) {
  let d = digitos_(v == null ? '' : v).replace(/^0+/, '');
  if ((d.length === 12 || d.length === 13) && d.indexOf('55') === 0) d = d.slice(2);
  return d;
}

// ---------- Ponte com o Dashy (feita pela extensão no PC) ----------

/**
 * Pede uma ação no Dashy (se a ponte estiver ligada). A extensão no PC executa.
 * acao = { tipo: 'atividade', titulo, texto, canal, proxima: { titulo, quando: { ano, mes, dia, hora } } }
 *   (versões anteriores: { tipo: 'tarefa', titulo?, quando }  ou  { tipo: 'nota', titulo, texto })
 */
function pedirAcaoDashy(lead, acao) {
  if (PropertiesService.getUserProperties().getProperty('DASHY_PONTE') !== 'sim') return { pedida: false };
  const trava = LockService.getScriptLock();
  trava.waitLock(20000);
  try {
    const fila = abaFila_();
    const id = `t${Date.now()}${Math.floor(Math.random() * 1000)}`;
    const q = acao.tipo === 'atividade' ? acao.proxima && acao.proxima.quando : acao.quando;
    const dia = q ? `${dois_(q.dia)}/${dois_(q.mes)}/${q.ano}` : '';
    const linha = fila.getLastRow() + 1;
    fila.getRange(linha, 4, 1, 3).setNumberFormat('@'); // telefone, dia e horário como texto
    fila.getRange(linha, 1, 1, CAB_FILA.length).setValues([[
      id, new Date(), textoSeguro_(lead.nome), String(lead.telefone || ''), dia, q ? q.hora : '', 'pendente', '', new Date(),
      ['nota', 'atividade'].includes(acao.tipo) ? acao.tipo : 'tarefa', textoSeguro_(acao.titulo || TITULO_PADRAO), textoSeguro_(acao.texto || ''),
      textoSeguro_((acao.proxima && acao.proxima.titulo) || ''), acao.canal || '',
    ]]);
    return { pedida: true, id };
  } finally {
    trava.releaseLock();
  }
}

/** Compatibilidade: tarefa de nova tentativa */
function pedirTarefaDashy(lead, quando) {
  return pedirAcaoDashy(lead, { tipo: 'tarefa', titulo: TITULO_PADRAO, quando });
}

/** Situação da ponte, para a tela avisar se a extensão do PC parou de buscar os pedidos */
function statusPonte() {
  const props = PropertiesService.getUserProperties();
  const ativa = props.getProperty('DASHY_PONTE') === 'sim';
  const vista = Number(props.getProperty('PONTE_VISTA') || 0);
  let pendentes = 0;
  let erros = 0;
  const fila = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ABA_FILA);
  if (fila && fila.getLastRow() > 1) {
    const umDia = Date.now() - 24 * 3600000;
    for (const linha of fila.getRange(2, 7, fila.getLastRow() - 1, 3).getValues()) {
      if (linha[0] === 'pendente' || linha[0] === 'executando') pendentes++;
      if (linha[0] === 'erro' && linha[2] instanceof Date && linha[2].getTime() > umDia) erros++;
    }
  }
  const semDashy = Number(props.getProperty('PONTE_SEM_DASHY') || 0);
  return {
    ativa, pendentes, erros,
    vistaHaMin: vista ? Math.floor((Date.now() - vista) / 60000) : null,
    semDashy: Boolean(semDashy && Date.now() - semDashy < 2 * 60000),
  };
}

function apiPonte_(p) {
  if (p.acao === 'ping') return { ok: true, discadora: true, versao: VERSAO, ativa: statusPonte().ativa };
  if (p.acao === 'fila') {
    // semDashy: a extensão está ligada, mas o Dashy não está aberto no PC (não pega pedidos)
    PropertiesService.getUserProperties().setProperty('PONTE_SEM_DASHY', p.semDashy ? String(Date.now()) : '');
    return { ok: true, ativa: statusPonte().ativa, tarefas: pegarPendentes_(p.max === undefined ? 5 : Number(p.max)) };
  }
  if (p.acao === 'concluir') {
    concluir_(p.id, p.ok === '1', p.msg || '');
    return { ok: true };
  }
  return { ok: false, erro: 'Ação desconhecida.' };
}

// Entrega os pedidos pendentes (e os "executando" esquecidos há mais de 10 min) e marca "executando"
function pegarPendentes_(max) {
  PropertiesService.getUserProperties().setProperty('PONTE_VISTA', String(Date.now()));
  const fila = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ABA_FILA);
  if (!max || !fila || fila.getLastRow() < 2) return [];
  const trava = LockService.getScriptLock();
  trava.waitLock(20000);
  try {
    const linhas = fila.getRange(2, 1, fila.getLastRow() - 1, CAB_FILA.length).getValues();
    const agora = Date.now();
    const tarefas = [];
    linhas.forEach((l, i) => {
      if (tarefas.length >= max) return;
      const atualizado = l[8] instanceof Date ? l[8].getTime() : 0;
      if (!(l[6] === 'pendente' || (l[6] === 'executando' && agora - atualizado > 10 * 60000))) return;
      const [d, m, a] = String(l[4]).split('/').map(Number);
      const tipo = ['nota', 'atividade'].includes(l[9]) ? l[9] : 'tarefa';
      const quando = tipo === 'nota' ? null : { ano: a, mes: m, dia: d, hora: String(l[5]) };
      tarefas.push({
        id: String(l[0]), tipo, nome: String(l[2]), telefone: String(l[3]), numero: digitos_(l[3]),
        titulo: String(l[10] || TITULO_PADRAO), texto: String(l[11] || ''), quando,
        proxima: tipo === 'atividade' ? { titulo: String(l[12] || ''), quando } : null,
        canal: String(l[13] || ''),
      });
      fila.getRange(i + 2, 7, 1, 3).setValues([['executando', '', new Date()]]);
    });
    return tarefas;
  } finally {
    trava.releaseLock();
  }
}

function concluir_(id, deuCerto, mensagem) {
  const fila = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(ABA_FILA);
  if (!fila || fila.getLastRow() < 2) return;
  const ids = fila.getRange(2, 1, fila.getLastRow() - 1, 1).getValues().map((l) => String(l[0]));
  const i = ids.indexOf(String(id));
  if (i < 0) return;
  fila.getRange(i + 2, 7, 1, 3).setValues([[deuCerto ? 'feita' : 'erro', textoSeguro_(String(mensagem).slice(0, 300)), new Date()]]);
}

// A aba da fila fica no fim da planilha (não atrapalha a leitura dos leads)
function abaFila_() {
  const planilha = SpreadsheetApp.getActiveSpreadsheet();
  let fila = planilha.getSheetByName(ABA_FILA);
  if (!fila) {
    fila = planilha.insertSheet(ABA_FILA, planilha.getSheets().length);
    fila.appendRow(CAB_FILA);
    fila.getRange(1, 1, 1, CAB_FILA.length).setFontWeight('bold');
    fila.setFrozenRows(1);
  } else if (fila.getRange(1, CAB_FILA.length).getValue() !== CAB_FILA[CAB_FILA.length - 1]) {
    fila.getRange(1, 1, 1, CAB_FILA.length).setValues([CAB_FILA]).setFontWeight('bold');
  }
  return fila;
}

function dois_(n) {
  return String(n).padStart(2, '0');
}

// ---------- Auxiliares (o "_" no fim esconde a função da página) ----------

function ligar_(token, ramal, telefone, callRef) {
  return UrlFetchApp.fetch(`${API4COM}/calls`, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: token },
    payload: JSON.stringify({
      extension: ramal,
      caller: ramal,
      called: String(telefone),
      metadata: { gateway: GATEWAY, callRef: String(callRef || `dl-${Date.now()}`) },
    }),
    muteHttpExceptions: true,
  });
}

// Descobre o ramal do dono do token (GET /integrations, gateway "sippulse") e guarda.
// Devolve '' se não encontrar.
function atualizarRamal_(token) {
  const r = UrlFetchApp.fetch(`${API4COM}/integrations?${encodeURIComponent('filter[where][gateway]')}=sippulse`, {
    headers: { Authorization: token },
    muteHttpExceptions: true,
  });
  if (r.getResponseCode() !== 200) return '';
  const lista = json_(r);
  const ramal = Array.isArray(lista) && lista[0] && lista[0].metadata ? String(lista[0].metadata.username || '') : '';
  if (ramal) PropertiesService.getUserProperties().setProperty('RAMAL', ramal);
  return ramal;
}

// Encerra uma ligação feita por POST /calls. Devolve true se ela ainda estava ativa.
function encerrar_(id, token) {
  const r = UrlFetchApp.fetch(`${API4COM}/calls/${encodeURIComponent(id)}/hangup`, {
    method: 'post',
    headers: { Authorization: token },
    muteHttpExceptions: true,
  });
  return r.getResponseCode() === 200; // 404 = já tinha terminado
}

// Respostas de POST /calls, conforme a documentação da Api4Com
function mensagemErro_(status, corpo) {
  const mensagens = {
    401: 'A Api4Com recusou o token (inválido, removido ou vencido). Salve um token novo em Configurações.',
    402: 'O plano ou a situação do seu usuário na Api4Com não permite ligar agora. Fale com o administrador da conta.',
    403: 'O plano ou a situação do seu usuário na Api4Com não permite ligar agora. Fale com o administrador da conta.',
    404: 'Ramal não encontrado na Api4Com. Confira o ramal em Configurações.',
    422: 'A Api4Com não aceitou o número. Confira o telefone deste lead na planilha.',
    424: 'O Webphone não atendeu. Deixe o Webphone da Api4Com aberto e "Online" no PC (em um navegador só) e tente de novo.',
    429: 'Muitas ligações em pouco tempo (limite da Api4Com: 15 por minuto). Espere um pouco e tente de novo.',
    503: 'A Api4Com está temporariamente indisponível. Tente de novo em alguns segundos.',
  };
  return mensagens[status] || `A Api4Com recusou a ligação (HTTP ${status}). ${String(corpo || '').slice(0, 200)}`;
}

function json_(resposta) {
  try { return JSON.parse(resposta.getContentText()) || {}; } catch (e) { return {}; }
}

function config_() {
  const props = PropertiesService.getUserProperties();
  return {
    ramal: props.getProperty('RAMAL') || '',
    token: props.getProperty('API4COM_TOKEN') || '',
  };
}

// A primeira aba da planilha (ou a aba com o nome salvo na propriedade ABA)
function aba_() {
  const planilha = SpreadsheetApp.getActiveSpreadsheet();
  const nome = PropertiesService.getScriptProperties().getProperty('ABA');
  return (nome && planilha.getSheetByName(nome)) ||
    planilha.getSheets().find((a) => a.getName() !== ABA_FILA && a.getName() !== ABA_NAO_LIGAR) || planilha.getSheets()[0];
}

// Datas vão em ISO (independe do fuso do aparelho); números sem notação científica
function texto_(v) {
  if (v instanceof Date) return isNaN(v) ? '' : v.toISOString();
  if (typeof v === 'number') return Number.isInteger(v) ? v.toFixed(0) : String(v);
  return String(v);
}

function normalizar_(t) {
  return String(t).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
}

// Primeiro telefone da célula, só os dígitos (mesma regra da tela)
function digitos_(v) {
  const t = typeof v === 'number' ? v.toFixed(0) : String(v);
  return t.split(/[\/;|,]/)[0].replace(/\D/g, '');
}

// Evita que um texto começando com = + - @ vire fórmula
function textoSeguro_(t) {
  const s = String(t == null ? '' : t);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

// Confere se a linha ainda é do mesmo lead; se a planilha mudou, procura pelo telefone
function localizar_(aba, ref) {
  const col = Number(ref.colTelefone) + 1;
  const ultima = aba.getLastRow();
  if (ref.linha >= 2 && ref.linha <= ultima && digitos_(aba.getRange(ref.linha, col).getValue()) === ref.numero) {
    return ref.linha;
  }
  if (ultima >= 2) {
    const valores = aba.getRange(2, col, ultima - 1, 1).getValues();
    const i = valores.findIndex((l) => digitos_(l[0]) === ref.numero);
    if (i >= 0) return i + 2;
  }
  throw new Error('Não encontrei este lead na planilha. Clique em "Atualizar planilha".');
}

// Colunas de registro: usa as que já existem; senão cria logo depois da última coluna
function colunasRegistro_(aba) {
  const ultima = Math.max(aba.getLastColumn(), 1);
  const titulos = aba.getRange(1, 1, 1, ultima).getValues()[0].map(normalizar_);
  const col = {};
  let proxima = ultima + 1;
  Object.keys(TITULOS_REGISTRO).forEach((chave) => {
    const i = titulos.indexOf(normalizar_(TITULOS_REGISTRO[chave]));
    if (i >= 0) {
      col[chave] = i + 1;
    } else {
      col[chave] = proxima++;
      aba.getRange(1, col[chave]).setValue(TITULOS_REGISTRO[chave]).setFontWeight('bold');
    }
  });
  return col;
}

// Colunas dos dados da ligação: usa as que já existem; senão cria depois da última coluna
function colunasLigacao_(aba) {
  colunasRegistro_(aba); // os registros vêm antes
  const ultima = Math.max(aba.getLastColumn(), 1);
  const titulos = aba.getRange(1, 1, 1, ultima).getValues()[0].map(normalizar_);
  const col = {};
  let proxima = ultima + 1;
  Object.keys(TITULOS_LIGACAO).forEach((chave) => {
    const i = titulos.indexOf(normalizar_(TITULOS_LIGACAO[chave]));
    if (i >= 0) {
      col[chave] = i + 1;
    } else {
      col[chave] = proxima++;
      aba.getRange(1, col[chave]).setValue(TITULOS_LIGACAO[chave]).setFontWeight('bold');
    }
  });
  return col;
}
