// Gráficos em SVG/HTML sem bibliotecas, seguindo as regras de visualização:
// - cor pela entidade (Preditiva = azul, Manual = laranja; paleta validada);
// - barras finas (≤ 24px) com ponta arredondada de 4px só na extremidade do dado;
// - 2px de respiro entre segmentos empilhados; linhas de 2px; grade discreta;
// - dica (tooltip) em toda marca, legenda com 2+ séries, rótulos diretos seletivos;
// - todo gráfico tem a alternativa "Tabela" (mesmos números);
// - um eixo só (nunca dois eixos y).

import { html, cru, esc, numero } from '../util.js';
import { icone } from './icones.js';
import { textoDica } from './componentes.js';

export const CORES = {
  preditiva: '#257de0',
  manual: '#f47230',
  serie1: '#257de0',
  serie2: '#f47230',
};
// Rampa sequencial azul (magnitude) e ordinal (funil: começa no passo 400).
export const SEQ = ['#cce3fd', '#9dc8f7', '#6aabf1', '#338ced', '#2370cd', '#1757ac', '#0e3d7e'];
export const ORDINAL = ['#0e3d7e', '#1757ac', '#2370cd', '#338ced'];

const SUPERFICIE = '#ffffff';

export function escalaBonita(maximo, passos = 4) {
  if (!Number.isFinite(maximo) || maximo <= 0) return { max: 1, passo: 0.25 };
  const bruto = maximo / passos;
  const mag = 10 ** Math.floor(Math.log10(bruto));
  const norm = bruto / mag;
  const passo = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  return { max: passo * Math.ceil(maximo / passo - 1e-9), passo };
}

const r1 = (v) => Math.round(v * 10) / 10;

// Retângulo com cantos arredondados só no topo (ponta do dado), base reta.
function barraVertical(x, y, w, h, r) {
  r = Math.max(0, Math.min(r, h, w / 2));
  return `M${r1(x)},${r1(y + h)}V${r1(y + r)}Q${r1(x)},${r1(y)} ${r1(x + r)},${r1(y)}H${r1(x + w - r)}Q${r1(x + w)},${r1(y)} ${r1(x + w)},${r1(y + r)}V${r1(y + h)}Z`;
}

// ---------- Cartão de gráfico (com legenda e alternância para tabela) ----------

export function cartaoGrafico({ titulo, sub = null, legenda = null, grafico, tabela, acoes = null, classe = '' }) {
  return html`<section class="cartao ${classe}">
    <div class="cab">
      <div><h3>${titulo}</h3>${sub ? html`<div class="sub">${sub}</div>` : ''}</div>
      <div class="acoes">${acoes || ''}<button type="button" class="btn p fantasma alternar-tabela" data-acao="alternar-tabela" aria-pressed="false">${icone('tabela', 'p')} Tabela</button></div>
    </div>
    <div class="corpo">
      <div class="vista-grafico">${legenda || ''}${grafico}</div>
      <div class="vista-tabela" hidden>${tabela}</div>
    </div>
  </section>`;
}

export function legenda(series, tipo = 'barra') {
  if (series.length < 2) return '';
  return html`<ul class="legenda">${series.map((s) => html`<li><span class="amostra ${tipo === 'linha' ? 'linha-chave' : ''}" style="background:${s.cor}"></span>${s.nome}</li>`)}</ul>`;
}

// Tabela simples: colunas [{ titulo, num? }], linhas [[célula...]]
export function tabelaDados(colunas, linhas, rodape = null) {
  return html`<div class="tabela-wrap"><table class="tabela">
    <thead><tr>${colunas.map((c) => html`<th class="${c.num ? 'num' : ''}">${c.titulo}</th>`)}</tr></thead>
    <tbody>${linhas.map((l) => html`<tr>${l.map((v, i) => html`<td class="${colunas[i]?.num ? 'num' : ''}">${v}</td>`)}</tr>`)}</tbody>
    ${rodape ? html`<tfoot><tr>${rodape.map((v, i) => html`<td class="${colunas[i]?.num ? 'num' : ''}">${v}</td>`)}</tr></tfoot>` : ''}
  </table></div>`;
}

// ---------- Barras verticais (empilhadas quando há 2+ séries) ----------
// categorias: [{ rotulo, dica? }]; series: [{ nome, cor, valores: [] }]
export function barras({ categorias, series, altura = 230, formato = numero, rotuloAria = 'Gráfico de barras', destacarMaximo = true, referencia = null }) {
  const W = 640;
  const H = altura;
  const m = { t: 16, r: 10, b: 26, l: 46 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const totais = categorias.map((_, i) => series.reduce((s, se) => s + (se.valores[i] || 0), 0));
  const { max, passo } = escalaBonita(Math.max(0, ...totais, referencia?.valor || 0));
  const y = (v) => m.t + ih - (v / max) * ih;
  const banda = iw / Math.max(1, categorias.length);
  const larg = Math.min(24, Math.max(3, banda * 0.62));
  let svg = '';
  for (let v = 0; v <= max + passo / 1000; v += passo) {
    const yy = r1(y(v));
    svg += `<line class="${v === 0 ? 'linha-base' : 'linha-grade'}" x1="${m.l}" x2="${W - m.r}" y1="${yy}" y2="${yy}"/>`;
    svg += `<text x="${m.l - 8}" y="${yy + 4}" text-anchor="end">${esc(formato(v))}</text>`;
  }
  const passoRotulo = Math.max(1, Math.ceil(38 / banda));
  const iMax = destacarMaximo ? totais.indexOf(Math.max(...totais)) : -1;
  let ref = '';
  if (referencia) {
    const yy = r1(y(referencia.valor));
    ref = `<line x1="${m.l}" x2="${W - m.r}" y1="${yy}" y2="${yy}" stroke="#1f1a17" stroke-width="1.5" stroke-dasharray="5 4"/><text class="forte halo" x="${W - m.r}" y="${yy - 6}" text-anchor="end">${esc(referencia.rotulo)}</text>`;
  }
  categorias.forEach((cat, i) => {
    const cx = m.l + banda * i + banda / 2;
    let base = y(0);
    let primeiro = true;
    const ultimoComValor = series.reduce((u, se, k) => ((se.valores[i] || 0) > 0 ? k : u), -1);
    let marcas = '';
    series.forEach((se, k) => {
      const v = se.valores[i] || 0;
      if (v <= 0) return;
      const h = (v / max) * ih;
      const topo = base - h;
      const hh = primeiro ? h : h - 2; // 2px de respiro sobre o segmento de baixo
      if (hh > 0.4) marcas += `<path class="marca-g" fill="${se.cor}" d="${barraVertical(cx - larg / 2, topo, larg, hh, k === ultimoComValor ? 4 : 0)}"/>`;
      base = topo;
      primeiro = false;
    });
    const linhas = series.map((se) => ({ nome: se.nome, cor: series.length > 1 ? se.cor : null, valor: formato(se.valores[i] || 0) }));
    if (series.length > 1) linhas.push({ nome: 'Total', valor: formato(totais[i]) });
    const dica = textoDica(cat.dica || cat.rotulo, linhas);
    svg += `<g class="alvo" tabindex="0" data-dica="${esc(dica)}"><rect x="${r1(m.l + banda * i)}" y="${m.t}" width="${r1(banda)}" height="${ih}" fill="transparent"/>${marcas}</g>`;
    if (i % passoRotulo === 0) svg += `<text x="${r1(cx)}" y="${H - 8}" text-anchor="middle">${esc(cat.rotulo)}</text>`;
    if (i === iMax && totais[i] > 0) svg += `<text class="forte" x="${r1(cx)}" y="${r1(y(totais[i]) - 5)}" text-anchor="middle">${esc(formato(totais[i]))}</text>`;
  });
  return cru(`<div class="grafico"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(rotuloAria)}">${svg}${ref}</svg></div>`);
}

// ---------- Linhas (com mira e pontos ao passar o mouse) ----------
// valores null = sem dado (a linha é interrompida).
export function linhas({ categorias, series, altura = 230, formato = numero, rotuloAria = 'Gráfico de linhas', maximo = null, rotulosNoFim = true, referencia = null }) {
  const W = 640;
  const H = altura;
  const nomesNoFim = rotulosNoFim && series.length > 1 && series.length <= 4;
  const m = { t: 16, r: nomesNoFim ? 84 : 16, b: 26, l: 46 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const todos = series.flatMap((s) => s.valores).filter((v) => v !== null && Number.isFinite(v));
  const { max, passo } = escalaBonita(maximo ?? Math.max(0, ...todos, referencia?.valor || 0));
  const y = (v) => m.t + ih - (v / max) * ih;
  const n = categorias.length;
  const x = (i) => (n === 1 ? m.l + iw / 2 : m.l + (iw * i) / (n - 1));
  let svg = '';
  for (let v = 0; v <= max + passo / 1000; v += passo) {
    const yy = r1(y(v));
    svg += `<line class="${v === 0 ? 'linha-base' : 'linha-grade'}" x1="${m.l}" x2="${W - m.r}" y1="${yy}" y2="${yy}"/>`;
    svg += `<text x="${m.l - 8}" y="${yy + 4}" text-anchor="end">${esc(formato(v))}</text>`;
  }
  if (referencia) {
    const yy = r1(y(referencia.valor));
    svg += `<line x1="${m.l}" x2="${W - m.r}" y1="${yy}" y2="${yy}" stroke="#8f8580" stroke-width="1" stroke-dasharray="4 4"/>`;
    svg += `<text x="${W - m.r}" y="${yy - 5}" text-anchor="end">${esc(referencia.rotulo)}</text>`;
  }
  const passoRotulo = Math.max(1, Math.ceil(42 / (iw / Math.max(1, n - 1))));
  categorias.forEach((cat, i) => {
    if (i % passoRotulo === 0 || i === n - 1) svg += `<text x="${r1(x(i))}" y="${H - 8}" text-anchor="middle">${esc(cat.rotulo)}</text>`;
  });
  const finais = [];
  for (const se of series) {
    let d = '';
    let aberto = false;
    se.valores.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) { aberto = false; return; }
      d += `${aberto ? 'L' : 'M'}${r1(x(i))},${r1(y(v))}`;
      aberto = true;
    });
    svg += `<path d="${d}" fill="none" stroke="${se.cor}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    // pontos isolados (sem vizinhos) viram marcador para não sumirem
    se.valores.forEach((v, i) => {
      const sozinho = v !== null && Number.isFinite(v) && !Number.isFinite(se.valores[i - 1] ?? NaN) && !Number.isFinite(se.valores[i + 1] ?? NaN);
      if (sozinho) svg += `<circle cx="${r1(x(i))}" cy="${r1(y(v))}" r="4" fill="${se.cor}" stroke="${SUPERFICIE}" stroke-width="2"/>`;
    });
    const ultimo = se.valores.reduce((u, v, i) => (v !== null && Number.isFinite(v) ? i : u), -1);
    if (ultimo >= 0) {
      svg += `<circle cx="${r1(x(ultimo))}" cy="${r1(y(se.valores[ultimo]))}" r="4" fill="${se.cor}" stroke="${SUPERFICIE}" stroke-width="2"/>`;
      finais.push({ nome: se.nome, y: y(se.valores[ultimo]), x: x(ultimo) });
    }
  }
  // Nomes no fim das linhas (só se não colidirem).
  if (nomesNoFim) {
    const ordenados = [...finais].sort((a, b) => a.y - b.y);
    const separados = ordenados.every((f, i) => i === 0 || f.y - ordenados[i - 1].y >= 14);
    if (separados) for (const f of finais) svg += `<text class="forte" x="${r1(f.x + 9)}" y="${r1(f.y + 4)}">${esc(f.nome)}</text>`;
  }
  // Alvos de hover: uma faixa por categoria com mira + pontos.
  const faixa = n > 1 ? iw / (n - 1) : iw;
  categorias.forEach((cat, i) => {
    const cx = x(i);
    let pontos = '';
    for (const se of series) {
      const v = se.valores[i];
      if (v !== null && Number.isFinite(v)) pontos += `<circle class="ponto-h" cx="${r1(cx)}" cy="${r1(y(v))}" r="4.5" fill="${se.cor}"/>`;
    }
    const dica = textoDica(cat.dica || cat.rotulo, series.map((se) => ({ nome: se.nome, cor: series.length > 1 ? se.cor : null, valor: se.valores[i] === null || !Number.isFinite(se.valores[i]) ? 'sem dado' : formato(se.valores[i]) })));
    const x0 = Math.max(m.l, cx - faixa / 2);
    const x1 = Math.min(W - m.r, cx + faixa / 2);
    svg += `<g class="alvo" tabindex="0" data-dica="${esc(dica)}"><rect x="${r1(x0)}" y="${m.t}" width="${r1(x1 - x0)}" height="${ih}" fill="transparent"/><line class="cruz" x1="${r1(cx)}" x2="${r1(cx)}" y1="${m.t}" y2="${m.t + ih}"/>${pontos}</g>`;
  });
  return cru(`<div class="grafico"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(rotuloAria)}">${svg}</svg></div>`);
}

// ---------- Barras horizontais (distribuições e rankings) ----------
// itens: [{ rotulo, valor, detalhe?, cor? }]
export function barrasH({ itens, formato = numero, maximo = null, cor = CORES.serie1, rotuloDica = null }) {
  const max = maximo ?? Math.max(0, ...itens.map((i) => i.valor));
  return html`<div class="lista-medidores">${itens.map((i) => {
    const largura = max > 0 ? Math.max(0.5, (i.valor / max) * 100) : 0;
    const dica = textoDica(i.rotulo, [{ nome: rotuloDica || '', valor: formato(i.valor) }, ...(i.detalhe ? [{ nome: '', valor: i.detalhe }] : [])]);
    return html`<div class="lm" tabindex="0" data-dica="${dica}">
      <span class="r">${i.rotulo}</span>
      <div class="barra-h">${i.valor > 0 ? html`<i class="marca-g" style="width:${largura.toFixed(1)}%;background:${i.cor || cor}"></i>` : ''}</div>
      <span class="v num">${formato(i.valor)}</span>
    </div>`;
  })}</div>`;
}

// ---------- Funil (rampa ordinal) ----------
// etapas: [{ rotulo, valor }]
export function funil(etapas, formato = numero) {
  const max = Math.max(1, etapas[0]?.valor || 0);
  return html`<div class="lista-medidores funil">${etapas.map((e, i) => {
    const anterior = i ? etapas[i - 1].valor : null;
    const taxa = anterior ? e.valor / anterior : null;
    const largura = Math.max(0.5, (e.valor / max) * 100);
    const txt = taxa === null ? '' : `${(taxa * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% da etapa anterior`;
    const dica = textoDica(e.rotulo, [{ nome: '', valor: formato(e.valor) }, ...(txt ? [{ nome: '', valor: txt }] : [])]);
    return html`<div class="lm" tabindex="0" data-dica="${dica}">
      <span class="r">${e.rotulo}${txt ? html`<small class="fraco">${txt}</small>` : ''}</span>
      <div class="barra-h">${e.valor > 0 ? html`<i class="marca-g" style="width:${largura.toFixed(1)}%;background:${ORDINAL[Math.min(i, ORDINAL.length - 1)]}"></i>` : ''}</div>
      <span class="v num">${formato(e.valor)}</span>
    </div>`;
  })}</div>`;
}

// ---------- Mapa de calor (DDD × hora local) ----------
// linhas: [{ rotulo, sub?, celulas: [{ valor|null, dica }], destaque: índice }]
export function mapaCalor({ colunas, linhas: lns, maximo, formatoEscala, rotuloAria = 'Mapa de calor' }) {
  const W = 1000;
  const m = { t: 24, r: 8, b: 6, l: 84 };
  const cw = (W - m.l - m.r) / Math.max(1, colunas.length);
  const ch = 30;
  const H = m.t + lns.length * ch + m.b;
  let svg = '';
  colunas.forEach((c, j) => { svg += `<text x="${r1(m.l + cw * j + cw / 2)}" y="${m.t - 9}" text-anchor="middle">${esc(c)}</text>`; });
  lns.forEach((l, i) => {
    const yy = m.t + i * ch;
    svg += `<text class="forte" x="${m.l - 10}" y="${r1(yy + ch / 2 + 4)}" text-anchor="end">${esc(l.rotulo)}</text>`;
    l.celulas.forEach((c, j) => {
      const xx = m.l + cw * j;
      const vazio = c.valor === null || !Number.isFinite(c.valor);
      const nivel = vazio || !maximo ? -1 : Math.min(SEQ.length - 1, Math.floor((c.valor / maximo) * SEQ.length - 1e-9));
      const fill = vazio ? '#f1edea' : SEQ[Math.max(0, nivel)];
      const destaque = l.destaque === j;
      svg += `<g class="alvo" tabindex="0" data-dica="${esc(c.dica)}"><rect class="marca-g foco" x="${r1(xx + 1)}" y="${r1(yy + 1)}" width="${r1(cw - 2)}" height="${ch - 2}" rx="3" fill="${fill}" ${destaque ? 'stroke="#1f1a17" stroke-width="2"' : ''}/>${vazio ? `<path d="M${r1(xx + cw / 2 - 3)},${r1(yy + ch / 2)}h6" stroke="#c9bfb8" stroke-width="1.5"/>` : ''}</g>`;
    });
  });
  const escala = html`<div class="escala-seq"><span>${formatoEscala ? formatoEscala(0) : '0'}</span><span class="faixa"></span><span>${formatoEscala ? formatoEscala(maximo || 0) : ''}</span><span class="fraco">· contorno escuro = melhor hora · traço = amostra pequena</span></div>`;
  return html`${escala}${cru(`<div class="grafico"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(rotuloAria)}">${svg}</svg></div>`)}`;
}

// ---------- Minigráfico (sparkline) ----------
// pontos: [{ valor, dica }]
export function minigrafico(pontos, { cor = CORES.serie1, largura = 132, altura = 30, minimo = 0 } = {}) {
  const validos = pontos.filter((p) => p.valor !== null && Number.isFinite(p.valor));
  if (validos.length < 2) return html`<span class="fraco">—</span>`;
  const max = Math.max(...validos.map((p) => p.valor));
  const min = Math.min(minimo, ...validos.map((p) => p.valor));
  const W = largura;
  const H = altura;
  const x = (i) => 3 + ((W - 6) * i) / Math.max(1, pontos.length - 1);
  const y = (v) => 3 + (H - 6) - ((v - min) / Math.max(1e-9, max - min)) * (H - 6);
  let d = '';
  pontos.forEach((p, i) => { if (Number.isFinite(p.valor)) d += `${d ? 'L' : 'M'}${r1(x(i))},${r1(y(p.valor))}`; });
  const ultimo = pontos.length - 1;
  let alvos = '';
  const faixa = (W - 6) / Math.max(1, pontos.length - 1);
  pontos.forEach((p, i) => {
    alvos += `<g class="alvo" data-dica="${esc(p.dica)}"><rect x="${r1(x(i) - faixa / 2)}" y="0" width="${r1(faixa)}" height="${H}" fill="transparent"/><circle class="ponto-h" cx="${r1(x(i))}" cy="${r1(y(p.valor))}" r="3.5" fill="${cor}"/></g>`;
  });
  return cru(`<svg class="mini" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Tendência de 14 dias"><path d="${d}" fill="none" stroke="${cor}" stroke-width="2" stroke-linejoin="round"/><circle cx="${r1(x(ultimo))}" cy="${r1(y(pontos[ultimo].valor))}" r="3.5" fill="${cor}" stroke="#fff" stroke-width="1.5"/>${alvos}</svg>`);
}
