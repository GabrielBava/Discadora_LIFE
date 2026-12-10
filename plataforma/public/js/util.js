// Utilitários sem dependência de DOM (exceto as funções marcadas), usados no
// navegador e, a partir do Marco 3, também nas rotas /api.

// ---------- HTML seguro ----------
// Tudo que entra em html`` é escapado, a não ser que venha de outro html``.

export class Seguro {
  constructor(texto) { this.texto = texto; }
  toString() { return this.texto; }
}

export function esc(valor) {
  return String(valor)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderizar(valor) {
  if (valor === null || valor === undefined || valor === false) return '';
  if (valor instanceof Seguro) return valor.texto;
  if (Array.isArray(valor)) return valor.map(renderizar).join('');
  return esc(valor);
}

export function html(partes, ...valores) {
  let saida = '';
  partes.forEach((parte, i) => {
    saida += parte;
    if (i < valores.length) saida += renderizar(valores[i]);
  });
  return new Seguro(saida);
}

// SVG/markup gerado pelo próprio código (nunca com texto do usuário sem esc).
export function cru(texto) { return new Seguro(texto); }

// DOM
export function montar(elemento, conteudo) { elemento.innerHTML = renderizar(conteudo); }
export const $ = (seletor, raiz = document) => raiz.querySelector(seletor);
export const $$ = (seletor, raiz = document) => [...raiz.querySelectorAll(seletor)];

// ---------- Identificadores e aleatoriedade ----------

export function uuid() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return 'id-' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function gerarCallRef() {
  return 'cr_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

// PRNG determinístico (mulberry32) para a semente de demonstração.
export function prng(semente) {
  let a = semente >>> 0;
  const proximo = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  proximo.entre = (min, max) => min + proximo() * (max - min);
  proximo.inteiro = (min, max) => Math.floor(min + proximo() * (max - min + 1));
  proximo.escolher = (lista) => lista[Math.floor(proximo() * lista.length)];
  proximo.ponderado = (pares) => {
    const total = pares.reduce((s, [, p]) => s + p, 0);
    let r = proximo() * total;
    for (const [valor, peso] of pares) {
      r -= peso;
      if (r <= 0) return valor;
    }
    return pares[pares.length - 1][0];
  };
  return proximo;
}

export function hashTexto(texto) {
  let h = 2166136261;
  for (let i = 0; i < texto.length; i++) {
    h ^= texto.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// ---------- Texto ----------

export function normalizar(texto) {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

export function primeiroNome(nome) {
  const p = String(nome || '').trim().split(/\s+/)[0] || '';
  return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
}

// Preenche {chave} com os dados; chaves desconhecidas ficam como estão.
export function preencherModelo(modelo, dados) {
  return String(modelo || '').replace(/\{(\w+)\}/g, (inteiro, chave) =>
    Object.prototype.hasOwnProperty.call(dados, chave) && dados[chave] != null ? String(dados[chave]) : inteiro);
}

// ---------- Números ----------

const fmtMoeda = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtNumero = new Intl.NumberFormat('pt-BR');
const fmtCompacto = new Intl.NumberFormat('pt-BR', { notation: 'compact', maximumFractionDigits: 1 });

export const moeda = (v) => fmtMoeda.format(Number(v) || 0);
export const numero = (v) => fmtNumero.format(Math.round(Number(v) || 0));
export const compacto = (v) => (Math.abs(v) >= 10000 ? fmtCompacto.format(v) : numero(v));
export function pct(v, casas = 1) {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return (v * 100).toLocaleString('pt-BR', { minimumFractionDigits: casas, maximumFractionDigits: casas }) + '%';
}
export const dividir = (a, b) => (b ? a / b : null);
export const arred = (v, casas = 2) => Math.round((Number(v) + Number.EPSILON) * 10 ** casas) / 10 ** casas;
export const limitar = (v, min, max) => Math.min(max, Math.max(min, v));

// ---------- Tempo ----------

export const SEG = 1000;
export const MIN = 60 * SEG;
export const HORA = 60 * MIN;
export const DIA = 24 * HORA;

const p2 = (n) => String(n).padStart(2, '0');

// Duração em segundos -> "4:05" ou "1:02:09"
export function duracao(segundos) {
  if (segundos === null || segundos === undefined || !Number.isFinite(segundos)) return '—';
  const s = Math.max(0, Math.round(segundos));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${p2(m)}:${p2(s % 60)}` : `${m}:${p2(s % 60)}`;
}

// Duração longa em segundos -> "3h 12min" / "45min"
export function horasMin(segundos) {
  if (!Number.isFinite(segundos)) return '—';
  const totalMin = Math.round(Math.max(0, segundos) / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h ? `${h}h ${p2(m)}min` : `${m}min`;
}

export function data(ms) { const d = new Date(ms); return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}`; }
export function dataCompleta(ms) { const d = new Date(ms); return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`; }
export function hora(ms) { const d = new Date(ms); return `${p2(d.getHours())}:${p2(d.getMinutes())}`; }
export function dataHora(ms) { return ms ? `${data(ms)} ${hora(ms)}` : '—'; }
export function chaveDia(ms) { const d = new Date(ms); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; }
export function diaDeChave(chave) { const [a, m, d] = chave.split('-').map(Number); return new Date(a, m - 1, d).getTime(); }

export function inicioDoDia(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
export function somarDias(ms, dias) { const d = new Date(ms); d.setDate(d.getDate() + dias); return d.getTime(); }
export function minutosDoDia(ms) { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); }
export function hhmmParaMin(hhmm) { const [h, m] = String(hhmm).split(':').map(Number); return h * 60 + (m || 0); }
export function emHorario(ms, hhmm) { const d = new Date(inicioDoDia(ms)); return d.getTime() + hhmmParaMin(hhmm) * MIN; }

const DIAS_SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
export const diaSemana = (ms) => DIAS_SEMANA[new Date(ms).getDay()];
export const ehDiaUtil = (ms) => { const d = new Date(ms).getDay(); return d >= 1 && d <= 5; };

export function relativo(ms, agora) {
  const s = Math.round((agora - ms) / 1000);
  if (s < 60) return 'agora';
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
  return `há ${Math.floor(s / 86400)} d`;
}

// ---------- Telefone ----------

// "+5511987654321" -> "(11) 98765-4321"
export function telefone(e164) {
  const d = String(e164 || '').replace(/\D/g, '').replace(/^55/, '');
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return e164 || '';
}

// ---------- Diversos ----------

export const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

export function agrupar(lista, chave) {
  const mapa = new Map();
  for (const item of lista) {
    const k = typeof chave === 'function' ? chave(item) : item[chave];
    if (!mapa.has(k)) mapa.set(k, []);
    mapa.get(k).push(item);
  }
  return mapa;
}

export const soma = (lista, f = (x) => x) => lista.reduce((s, x) => s + (Number(f(x)) || 0), 0);
export const media = (lista, f = (x) => x) => (lista.length ? soma(lista, f) / lista.length : null);

// CSV (separador ;) para baixar no navegador.
export function paraCsv(linhas) {
  const celula = (v) => {
    const t = v === null || v === undefined ? '' : String(v);
    return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  return linhas.map((l) => l.map(celula).join(';')).join('\r\n');
}

// DOM: baixa um arquivo de texto.
export function baixarArquivo(nome, conteudo, tipo = 'text/csv;charset=utf-8') {
  const blob = new Blob(['﻿' + conteudo], { type: tipo });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Emissor de eventos mínimo.
export function emissor() {
  const ouvintes = new Map();
  return {
    on(evento, fn) {
      if (!ouvintes.has(evento)) ouvintes.set(evento, new Set());
      ouvintes.get(evento).add(fn);
      return () => ouvintes.get(evento)?.delete(fn);
    },
    emit(evento, dados) {
      for (const fn of ouvintes.get(evento) || []) {
        try { fn(dados); } catch (e) { console.error(e); }
      }
    },
  };
}
