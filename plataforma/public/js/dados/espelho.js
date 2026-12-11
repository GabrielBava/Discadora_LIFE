// Espelho em memória dos dados do Supabase (modo produção).
// Mesma interface do banco local (todos, obter, contar, aoMudar), então as telas
// do MVP funcionam sem mudança. Carrega o que a RLS deixa ver (com janelas de
// tempo para o histórico), recebe as mudanças pelo Realtime e, se o Realtime
// cair, atualiza por consulta periódica.

import { emissor, chaveDia } from '../util.js';
import { daLinha, configDasLinhas, TABELA_APP } from './formato.js';
import { lerTudo } from './nuvem.js';

export const TABELAS = [
  'usuarios', 'campanhas', 'bases', 'leads', 'chamadas', 'eventos', 'pausas',
  'sessoes', 'estado_operador', 'transbordo', 'fechamentos', 'config', 'meta',
];

// Tabelas publicadas no Realtime (migration: bloco "Realtime").
const PUBLICADAS = ['chamadas', 'sessoes', 'operador_estado', 'pausas', 'leads', 'transbordo', 'perfis', 'bases', 'campanhas', 'configuracoes'];

const MIN = 60 * 1000;
const HORA = 60 * MIN;
const DIA = 24 * HORA;
// Janelas da carga: os dashboards comparam o mês atual com o anterior.
const JANELA = { historico: 70 * DIA, leads: 90 * DIA, fechamentos: 120 * DIA };
const iso = (ms) => new Date(ms).toISOString();

export function criarEspelho(sb) {
  const memoria = Object.fromEntries(TABELAS.map((t) => [t, new Map()]));
  let config = configDasLinhas([]);
  const eventos = emissor();
  let canal = null;
  let statusRealtime = 'desligado';
  let timerSync = null;
  let ultimoSync = 0;
  let sincronizando = false;
  let destruido = false;

  const chaveDe = (tabela, r) => (tabela === 'estado_operador' ? r.usuario_id : r.id);

  // Uma leitura antiga (consulta periódica) não pode desfazer o que o Realtime já
  // trouxe: campos que só andam para a frente e carimbos de atualização.
  const FIM = { chamadas: ['api4com_id', 'atendida_em', 'encerrada_em', 'tabulado_em'], sessoes: ['encerrada_em'], pausas: ['fim'], transbordo: ['tratado_em'] };
  const CARIMBO = { leads: 'atualizado_em', usuarios: 'atualizado_em', campanhas: 'atualizado_em', estado_operador: 'desde' };
  function antiga(tabela, antes, r) {
    if (!antes) return false;
    if ((FIM[tabela] || []).some((c) => antes[c] != null && r[c] == null && c in r)) return true;
    const c = CARIMBO[tabela];
    return Boolean(c && antes[c] != null && r[c] != null && r[c] < antes[c]);
  }

  // O heartbeat (a cada 15 s por pessoa online) só muda ultimo_heartbeat, que
  // nenhuma tela mostra: guarda sem avisar, para as telas não redesenharem à toa.
  const SILENCIOSOS = { sessoes: ['ultimo_heartbeat'] };
  function soSilenciosos(tabela, antes, novo) {
    const campos = SILENCIOSOS[tabela];
    if (!campos || !antes) return false;
    const limpar = (r) => {
      const c = { ...r };
      for (const k of campos) delete c[k];
      return JSON.stringify(c);
    };
    return limpar(antes) === limpar(novo);
  }

  function aplicar(tabela, linhas, { remoto = false, sql = false } = {}) {
    const lista = (Array.isArray(linhas) ? linhas : [linhas]).filter(Boolean);
    if (!lista.length) return [];
    const mapa = memoria[tabela];
    const feitos = [];
    const mudaram = [];
    for (const linha of lista) {
      const r = sql ? daLinha(tabela, linha) : linha;
      const id = chaveDe(tabela, r);
      if (!id) continue;
      const antes = mapa.get(id);
      if (antiga(tabela, antes, r)) { feitos.push(antes); continue; }
      const novo = { ...(antes || {}), ...r, id };
      feitos.push(novo);
      // Só avisa o que mudou de fato (a conferência periódica relê linhas iguais).
      if (antes && JSON.stringify(antes) === JSON.stringify(novo)) continue;
      mapa.set(id, novo);
      if (soSilenciosos(tabela, antes, novo)) continue;
      mudaram.push(novo);
    }
    for (const r of mudaram) eventos.emit(`linha:${tabela}`, { linha: r, remoto });
    if (mudaram.length) eventos.emit('mudou', { tabela, remoto });
    return feitos;
  }

  function remover(tabela, ids, { remoto = false } = {}) {
    const lista = Array.isArray(ids) ? ids : [ids];
    const removidos = lista.filter((id) => memoria[tabela].delete(id));
    for (const id of removidos) eventos.emit(`removida:${tabela}`, id);
    if (removidos.length) eventos.emit('mudou', { tabela, remoto });
  }

  function substituir(tabela, linhasSql) {
    memoria[tabela] = new Map(linhasSql.map((l) => {
      const r = daLinha(tabela, l);
      return [chaveDe(tabela, r), { ...r, id: chaveDe(tabela, r) }];
    }));
  }

  function aplicarConfig(linhas, remoto) {
    const novo = configDasLinhas([...Object.entries(config).filter(([k]) => k !== 'id').map(([chave, valor]) => ({ chave, valor })), ...linhas]);
    if (JSON.stringify(novo) === JSON.stringify(config)) return;
    config = novo;
    eventos.emit('mudou', { tabela: 'config', remoto });
  }

  // ---------------- Carga inicial ----------------

  const consultas = {
    usuarios: () => sb.from('perfis').select('*').order('id'),
    campanhas: () => sb.from('campanhas').select('*').order('id'),
    bases: () => sb.from('bases').select('*').order('id'),
    leads: (agora) => sb.from('leads').select('*')
      .or(`status.in.(novo,em_tentativa,agendado,transbordo),atualizado_em.gte.${iso(agora - JANELA.leads)}`).order('id'),
    chamadas: (agora) => sb.from('chamadas').select('*')
      .or(`iniciada_em.gte.${iso(agora - JANELA.historico)},tabulado_em.is.null`).order('id'),
    pausas: (agora) => sb.from('pausas').select('*').or(`fim.is.null,inicio.gte.${iso(agora - JANELA.historico)}`).order('id'),
    sessoes: (agora) => sb.from('sessoes').select('*').or(`encerrada_em.is.null,iniciada_em.gte.${iso(agora - JANELA.historico)}`).order('id'),
    estado_operador: () => sb.from('operador_estado').select('*').order('usuario_id'),
    transbordo: (agora) => sb.from('transbordo').select('*').or(`status.eq.pendente,criado_em.gte.${iso(agora - JANELA.historico)}`).order('id'),
    fechamentos: (agora) => sb.from('fechamentos').select('*').gte('dia', chaveDia(agora - JANELA.fechamentos)).order('id'),
  };

  async function carregar() {
    const agora = Date.now();
    const nomes = Object.keys(consultas);
    const [resultados, configs] = await Promise.all([
      Promise.all(nomes.map((t) => lerTudo(() => consultas[t](agora)))),
      lerTudo(() => sb.from('configuracoes').select('chave,valor').order('chave')),
    ]);
    nomes.forEach((t, i) => substituir(t, resultados[i]));
    config = configDasLinhas(configs);
    ultimoSync = Date.now();
    eventos.emit('mudou', { tabela: '*', remoto: true });
  }

  // ---------------- Realtime ----------------

  function aoEventoRealtime(tabelaSql, p) {
    if (tabelaSql === 'configuracoes') {
      if (p.eventType !== 'DELETE' && p.new?.chave) aplicarConfig([{ chave: p.new.chave, valor: p.new.valor }], true);
      return;
    }
    const tabela = TABELA_APP[tabelaSql];
    if (!tabela) return;
    if (p.eventType === 'DELETE') {
      const id = tabela === 'estado_operador' ? p.old?.usuario_id : p.old?.id;
      if (id) remover(tabela, id, { remoto: true });
      return;
    }
    if (p.new) aplicar(tabela, [p.new], { remoto: true, sql: true });
  }

  function assinar() {
    if (canal || destruido) return;
    canal = sb.channel('dpl-dados');
    for (const t of PUBLICADAS) {
      canal.on('postgres_changes', { event: '*', schema: 'public', table: t }, (p) => aoEventoRealtime(t, p));
    }
    canal.subscribe((status) => {
      const antes = statusRealtime;
      statusRealtime = status;
      eventos.emit('realtime', { status });
      // Voltou depois de cair: busca o que mudou nesse meio-tempo.
      if (status === 'SUBSCRIBED' && antes !== 'SUBSCRIBED' && antes !== 'desligado') sincronizar().catch(() => {});
      agendarSync();
    });
    agendarSync();
  }

  // ---------------- Consulta periódica (reserva do Realtime) ----------------

  function agendarSync() {
    clearTimeout(timerSync);
    if (destruido) return;
    const ms = statusRealtime === 'SUBSCRIBED' ? 120000 : 15000;
    timerSync = setTimeout(() => { sincronizar().catch(() => {}).finally(agendarSync); }, ms);
  }

  // Dados "quentes": o que mudou desde a última conferência (com folga).
  async function sincronizar() {
    if (destruido || sincronizando) return;
    sincronizando = true;
    try {
      const inicio = Date.now();
      const desde = Math.max(ultimoSync - MIN, inicio - 2 * DIA);
      // Chamadas recentes mudam (atendeu, desligou, tabulou): relê a última hora inteira.
      const janelaChamadas = desde - HORA;
      const [estados, sessoes, chamadas, leads, transbordo, perfis, pausas, campanhas, bases, configs] = await Promise.all([
        lerTudo(() => sb.from('operador_estado').select('*').order('usuario_id')),
        lerTudo(() => sb.from('sessoes').select('*').or(`encerrada_em.is.null,iniciada_em.gte.${iso(desde)},encerrada_em.gte.${iso(desde)}`).order('id')),
        lerTudo(() => sb.from('chamadas').select('*')
          .or(`iniciada_em.gte.${iso(janelaChamadas)},encerrada_em.gte.${iso(desde)},tabulado_em.gte.${iso(desde)}`).order('id')),
        lerTudo(() => sb.from('leads').select('*').gte('atualizado_em', iso(desde)).order('id')),
        lerTudo(() => sb.from('transbordo').select('*').or(`status.eq.pendente,criado_em.gte.${iso(desde)},tratado_em.gte.${iso(desde)}`).order('id')),
        lerTudo(() => sb.from('perfis').select('*').order('id')),
        lerTudo(() => sb.from('pausas').select('*').or(`fim.is.null,inicio.gte.${iso(desde)},fim.gte.${iso(desde)}`).order('id')),
        lerTudo(() => sb.from('campanhas').select('*').order('id')),
        lerTudo(() => sb.from('bases').select('*').gte('criado_em', iso(desde)).order('id')),
        lerTudo(() => sb.from('configuracoes').select('chave,valor').order('chave')),
      ]);
      // Chamadas que sumiram (a ligação não saiu e o servidor desfez). Folga de
      // 2 min para não apagar uma chamada criada enquanto esta leitura rodava.
      const vistas = new Set(chamadas.map((c) => c.id));
      const sumiram = [...memoria.chamadas.values()]
        .filter((c) => c.iniciada_em >= janelaChamadas + MIN && c.iniciada_em < inicio - 2 * MIN && !vistas.has(c.id))
        .map((c) => c.id);
      if (sumiram.length) remover('chamadas', sumiram, { remoto: true });
      aplicar('usuarios', perfis, { remoto: true, sql: true });
      aplicar('campanhas', campanhas, { remoto: true, sql: true });
      aplicar('bases', bases, { remoto: true, sql: true });
      aplicar('estado_operador', estados, { remoto: true, sql: true });
      aplicar('sessoes', sessoes, { remoto: true, sql: true });
      aplicar('pausas', pausas, { remoto: true, sql: true });
      aplicar('leads', leads, { remoto: true, sql: true });
      aplicar('chamadas', chamadas, { remoto: true, sql: true });
      aplicar('transbordo', transbordo, { remoto: true, sql: true });
      aplicarConfig(configs, true);
      ultimoSync = inicio;
    } finally {
      sincronizando = false;
    }
  }

  // Aba voltou a ficar visível (o navegador segura timers de abas escondidas).
  function aoVoltarVisivel() {
    if (document.visibilityState === 'visible' && Date.now() - ultimoSync > 20000) sincronizar().catch(() => {});
  }
  document.addEventListener('visibilitychange', aoVoltarVisivel);

  // Uma linha direto do servidor (ex.: lead fora da janela carregada).
  // null = não existe (ou a RLS não deixa ver); undefined = a leitura falhou.
  async function buscarLinha(tabela, id) {
    const sqlTabela = { usuarios: 'perfis', estado_operador: 'operador_estado', eventos: 'eventos_lead' }[tabela] || tabela;
    const coluna = tabela === 'estado_operador' ? 'usuario_id' : 'id';
    const { data, error } = await sb.from(sqlTabela).select('*').eq(coluna, id).maybeSingle();
    if (error) return undefined;
    if (!data) return null;
    return aplicar(tabela, [data], { remoto: true, sql: true })[0] || null;
  }

  return {
    todos: (t) => (t === 'config' ? [config] : [...memoria[t].values()]),
    obter: (t, id) => (t === 'config' ? config : memoria[t].get(id) ?? null),
    contar: (t) => memoria[t].size,
    config: () => config,
    aplicar: (t, linhas, opcoes = {}) => aplicar(t, linhas, { sql: true, ...opcoes }),
    aplicarConfig: (linhas) => aplicarConfig(linhas, false),
    remover,
    buscarLinha,
    carregar,
    assinar,
    sincronizar,
    statusRealtime: () => statusRealtime,
    aoMudar: (fn) => eventos.on('mudou', fn),
    aoLinha: (tabela, fn) => eventos.on(`linha:${tabela}`, fn),
    aoRemover: (tabela, fn) => eventos.on(`removida:${tabela}`, fn),
    aoRealtime: (fn) => eventos.on('realtime', fn),
    aoReset: () => () => {},
    async destruir() {
      destruido = true;
      clearTimeout(timerSync);
      document.removeEventListener('visibilitychange', aoVoltarVisivel);
      if (canal) await sb.removeChannel(canal).catch(() => {});
      canal = null;
    },
  };
}
