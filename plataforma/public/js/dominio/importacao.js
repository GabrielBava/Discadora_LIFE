// Importação de base com padrão rígido de colunas.
// Cabeçalho exato e nesta ordem: nome; telefone; email; campanha; origem; observacao

import { COLUNAS_IMPORTACAO, DDDS, MAX_LINHAS_IMPORTACAO } from '../config.js';
import { normalizar, paraCsv } from '../util.js';

// Telefone brasileiro -> E.164 (+55DDNÚMERO) ou erro.
export function normalizarTelefone(bruto) {
  let d = String(bruto ?? '').replace(/\D/g, '');
  if (!d) return { erro: 'Telefone vazio' };
  d = d.replace(/^0+/, '');
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  if (d.length !== 10 && d.length !== 11) return { erro: 'Telefone precisa de DDD + número (10 ou 11 dígitos)' };
  const ddd = Number(d.slice(0, 2));
  if (!DDDS[ddd]) return { erro: `DDD ${d.slice(0, 2)} não existe` };
  if (d.length === 11 && d[2] !== '9') return { erro: 'Celular com 11 dígitos deve ter 9 depois do DDD' };
  if (d.length === 10 && /[6-9]/.test(d[2])) return { erro: 'Celular sem o 9 na frente' };
  return { e164: `+55${d}`, ddd };
}

const EMAIL_OK = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function validarCabecalho(linha) {
  const encontrado = (linha || []).map((c) => normalizar(c)).filter((c, i, todos) => c || i < todos.length - 1);
  while (encontrado.length && !encontrado[encontrado.length - 1]) encontrado.pop();
  const ok = encontrado.length === COLUNAS_IMPORTACAO.length && COLUNAS_IMPORTACAO.every((c, i) => encontrado[i] === c);
  return {
    ok,
    esperado: COLUNAS_IMPORTACAO,
    encontrado,
    erro: ok ? null : `Cabeçalho fora do padrão. Esperado: ${COLUNAS_IMPORTACAO.join(';')}. Encontrado: ${encontrado.join(';') || '(vazio)'}.`,
  };
}

// matriz = [[cabeçalho], [linha], ...] (vinda de Planilha.lerArquivo)
// campanhas = lista de campanhas que o usuário pode usar
// existentes = Set com `${campanha_id}|${telefone}` já cadastrados
export function validarPlanilha(matriz, { campanhas, existentes = new Set() }) {
  const cabecalho = validarCabecalho(matriz[0]);
  if (!cabecalho.ok) return { cabecalho, linhas: [], resumo: { total: 0, validas: 0, erros: 0, duplicadas: 0, existentes: 0 } };

  const porNome = new Map(campanhas.map((c) => [normalizar(c.nome), c]));
  const vistos = new Set();
  const linhas = [];
  const corpo = matriz.slice(1);
  if (corpo.length > MAX_LINHAS_IMPORTACAO) {
    return {
      cabecalho: { ...cabecalho, ok: false, erro: `Limite de ${MAX_LINHAS_IMPORTACAO} linhas por arquivo (o arquivo tem ${corpo.length}). Divida a base.` },
      linhas: [],
      resumo: { total: corpo.length, validas: 0, erros: 0, duplicadas: 0, existentes: 0 },
    };
  }

  corpo.forEach((celulas, i) => {
    const valores = COLUNAS_IMPORTACAO.map((_, j) => String(celulas?.[j] ?? '').trim());
    if (valores.every((v) => !v)) return; // linha vazia
    const [nome, telefoneBruto, email, campanhaNome, origem, observacao] = valores;
    const erros = [];
    if (nome.length < 2) erros.push('Nome vazio');
    if (nome.length > 120) erros.push('Nome com mais de 120 caracteres');
    const tel = normalizarTelefone(telefoneBruto);
    if (tel.erro) erros.push(tel.erro);
    if (email && !EMAIL_OK.test(email)) erros.push('E-mail inválido');
    const campanha = porNome.get(normalizar(campanhaNome));
    if (!campanhaNome) erros.push('Campanha vazia');
    else if (!campanha) erros.push(`Campanha "${campanhaNome}" não existe ou está inativa`);
    if (!origem) erros.push('Origem vazia');

    let status = erros.length ? 'erro' : 'ok';
    if (status === 'ok') {
      const chave = `${campanha.id}|${tel.e164}`;
      if (vistos.has(chave)) status = 'duplicada';
      else if (existentes.has(chave)) status = 'existente';
      vistos.add(chave);
    }
    linhas.push({
      n: i + 2,
      status,
      erros,
      dados: { nome, telefone: tel.e164 || telefoneBruto, ddd: tel.ddd, email: email || null, campanha_id: campanha?.id, campanha_nome: campanha?.nome || campanhaNome, origem, observacao: observacao || null },
    });
  });

  const contar = (s) => linhas.filter((l) => l.status === s).length;
  return {
    cabecalho,
    linhas,
    resumo: { total: linhas.length, validas: contar('ok'), erros: contar('erro'), duplicadas: contar('duplicada'), existentes: contar('existente') },
  };
}

export function modeloCsv(campanhas) {
  const exemplo = campanhas[0]?.nome || 'Nome da campanha';
  return paraCsv([
    COLUNAS_IMPORTACAO,
    ['Maria da Silva', '(11) 98765-4321', 'maria@example.com', exemplo, 'Site', ''],
    ['João Pereira', '21 99876-5432', '', exemplo, 'Indicação', 'Pediu ligação à tarde'],
  ]);
}
