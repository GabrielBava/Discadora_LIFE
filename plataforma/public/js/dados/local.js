// Banco local do MVP: IndexedDB (uma "tabela" por store) com espelho em memória.
// Várias abas ficam em sincronia pelo BroadcastChannel (ex.: o admin vê o SDR
// discando em tempo real). No Marco 2 este módulo dá lugar ao Supabase.

import { emissor, uuid } from '../util.js';

const NOME_DB = 'discadora-life-mvp';
const VERSAO_DB = 1;
export const TABELAS = [
  'usuarios', 'campanhas', 'bases', 'leads', 'chamadas', 'eventos', 'pausas',
  'sessoes', 'estado_operador', 'transbordo', 'fechamentos', 'config', 'meta',
];

const comoPromessa = (req) => new Promise((ok, erro) => {
  req.onsuccess = () => ok(req.result);
  req.onerror = () => erro(req.error);
});

function abrirIdb() {
  return new Promise((ok, erro) => {
    const req = indexedDB.open(NOME_DB, VERSAO_DB);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const t of TABELAS) {
        if (!db.objectStoreNames.contains(t)) db.createObjectStore(t, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => erro(req.error);
    req.onblocked = () => erro(new Error('Feche as outras abas da Discadora para atualizar o banco local.'));
  });
}

function transacao(db, tabelas, modo, corpo) {
  return new Promise((ok, erro) => {
    const tx = db.transaction(tabelas, modo);
    corpo(tx);
    tx.oncomplete = () => ok();
    tx.onerror = () => erro(tx.error);
    tx.onabort = () => erro(tx.error || new Error('Transação abortada'));
  });
}

export async function abrirBanco() {
  const db = await abrirIdb();
  const memoria = {};
  const tx = db.transaction(TABELAS, 'readonly');
  await Promise.all(TABELAS.map(async (t) => {
    const linhas = await comoPromessa(tx.objectStore(t).getAll());
    memoria[t] = new Map(linhas.map((r) => [r.id, r]));
  }));

  const aba = uuid();
  const eventos = emissor();
  const canal = 'BroadcastChannel' in window ? new BroadcastChannel('dpl-dados') : null;

  canal?.addEventListener('message', async ({ data }) => {
    if (!data || data.aba === aba) return;
    if (data.tipo === 'reset') {
      eventos.emit('reset', {});
      return;
    }
    const store = db.transaction(data.tabela, 'readonly').objectStore(data.tabela);
    for (const id of data.ids) {
      const r = await comoPromessa(store.get(id)).catch(() => null);
      if (r) memoria[data.tabela].set(id, r);
      else memoria[data.tabela].delete(id);
    }
    eventos.emit('mudou', { tabela: data.tabela, remoto: true });
  });

  function avisar(tabela, ids) {
    canal?.postMessage({ aba, tabela, ids });
    eventos.emit('mudou', { tabela, remoto: false });
  }

  return {
    todos: (t) => [...memoria[t].values()],
    obter: (t, id) => memoria[t].get(id) ?? null,
    contar: (t) => memoria[t].size,

    async gravar(t, registros) {
      const lista = Array.isArray(registros) ? registros : [registros];
      if (!lista.length) return;
      for (const r of lista) memoria[t].set(r.id, r);
      await transacao(db, [t], 'readwrite', (x) => {
        const store = x.objectStore(t);
        for (const r of lista) store.put(r);
      });
      avisar(t, lista.map((r) => r.id));
    },

    async apagar(t, ids) {
      const lista = Array.isArray(ids) ? ids : [ids];
      for (const id of lista) memoria[t].delete(id);
      await transacao(db, [t], 'readwrite', (x) => {
        const store = x.objectStore(t);
        for (const id of lista) store.delete(id);
      });
      avisar(t, lista);
    },

    // Troca todo o conteúdo (semente de demonstração).
    async substituirTudo(dados) {
      await transacao(db, TABELAS, 'readwrite', (x) => {
        for (const t of TABELAS) {
          const store = x.objectStore(t);
          store.clear();
          for (const r of dados[t] || []) store.put(r);
        }
      });
      for (const t of TABELAS) memoria[t] = new Map((dados[t] || []).map((r) => [r.id, r]));
      canal?.postMessage({ aba, tipo: 'reset' });
      eventos.emit('mudou', { tabela: '*', remoto: false });
    },

    aoMudar: (fn) => eventos.on('mudou', fn),
    aoReset: (fn) => eventos.on('reset', fn),
  };
}
