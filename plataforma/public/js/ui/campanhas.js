// Campanhas: script/quebra-gelo, cadência do motor, tarifação e stop-loss.
// No Marco 2 o salvar vira um update em public.campanhas (só admin, pela RLS).

import { html, montar, moeda, pct, numero, preencherModelo, normalizar, arred } from '../util.js';
import { CAMPANHA_PADRAO, CHAVES_SCRIPT, TURNOS, TURNO } from '../config.js';
import { custoChamada, custoPorRespostaMensagem } from '../dominio/custos.js';
import { icone } from './icones.js';
import { abrirModal, toast, vazio } from './componentes.js';

const EXEMPLO = { primeiro_nome: 'Mariana', nome: 'Mariana Costa', sdr: 'Ana', origem: 'Site' };

// Campos numéricos com os mesmos limites do schema (check constraints).
const NUMEROS = {
  max_tentativas: { min: 1, max: 30, inteiro: true, rotulo: 'Máximo de tentativas' },
  max_por_turno_dia: { min: 1, max: 10, inteiro: true, rotulo: 'Tentativas por turno no dia' },
  intervalo_min_minutos: { min: 0, max: 10080, inteiro: true, rotulo: 'Intervalo mínimo' },
  toque_seg: { min: 10, max: 90, inteiro: true, rotulo: 'Tempo de toque' },
  pos_atendimento_seg: { min: 0, max: 300, inteiro: true, rotulo: 'Pós-atendimento' },
  tarifa_tentativa: { min: 0, max: 100, rotulo: 'Tarifa por tentativa' },
  tarifa_caixa_postal: { min: 0, max: 100, rotulo: 'Adicional de caixa postal' },
  tarifa_atendida: { min: 0, max: 100, rotulo: 'Adicional de atendida' },
  tarifa_minuto: { min: 0, max: 100, rotulo: 'Tarifa por minuto' },
  franquia_seg: { min: 0, max: 600, inteiro: true, rotulo: 'Franquia' },
  incremento_seg: { min: 1, max: 600, inteiro: true, rotulo: 'Incremento' },
  sl_custo_max_sem_contato: { min: 0, max: 1000, rotulo: 'Teto de custo sem contato' },
  sl_max_caixa_postal_seguidas: { min: 0, max: 30, inteiro: true, rotulo: 'Caixas postais seguidas' },
  custo_mensagem: { min: 0, max: 100, rotulo: 'Custo da mensagem' },
  taxa_resposta_pct: { min: 0.1, max: 100, rotulo: 'Taxa de resposta da mensagem' },
};

function campoNumero(nome, valor, { sufixo = '', passo = '1', dica = '' } = {}) {
  const def = NUMEROS[nome];
  return html`<label class="rotulo">${def.rotulo}${dica ? html` <span class="dica">${dica}</span>` : ''}
    <span class="com-sufixo"><input class="campo num" type="number" name="${nome}" value="${valor}" min="${def.min}" max="${def.max}" step="${passo}" required>${sufixo ? html`<span>${sufixo}</span>` : ''}</span>
  </label>`;
}

function chips(alvo) {
  return html`<div class="chips-chave" aria-label="Inserir chave">${CHAVES_SCRIPT.map((k) => html`<button type="button" class="chip-chave" data-chave="${k}" data-alvo="${alvo}">{${k}}</button>`)}</div>`;
}

function chavesDesconhecidas(texto) {
  return [...new Set([...String(texto).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).filter((k) => !CHAVES_SCRIPT.includes(k)))];
}

function formulario(c) {
  return html`<form class="form-campanha" data-form="campanha" novalidate>
    <fieldset class="grupo"><legend>Campanha</legend>
      <div class="linha-form">
        <label class="rotulo" style="grid-column:span 2">Nome<input class="campo" name="nome" value="${c.nome}" maxlength="60" required autocomplete="off"></label>
        <label class="check" style="align-self:end;min-height:38px"><input type="checkbox" name="ativa" ${c.ativa ? 'checked' : ''}> Campanha ativa (inativa não entra na fila)</label>
      </div>
    </fieldset>

    <fieldset class="grupo"><legend>Script / quebra-gelo</legend>
      <label class="rotulo">Texto que aparece no pop-up do lead<textarea class="campo" name="script" rows="3" maxlength="1200">${c.script}</textarea></label>
      ${chips('script')}
      <div class="previa"><span class="rotulo-previa">Prévia com um lead de exemplo</span><p data-previa="script"></p></div>
    </fieldset>

    <fieldset class="grupo"><legend>Cadência do motor</legend>
      <div class="rotulo">Turnos em que a campanha liga
        <div class="grupo-botoes">${TURNOS.map((t) => html`<label class="check"><input type="checkbox" name="turno" value="${t.codigo}" ${c.turnos.includes(t.codigo) ? 'checked' : ''}> ${t.rotulo} <span class="fraco">${t.inicio}–${t.fim}</span></label>`)}</div>
      </div>
      <div class="linha-form">
        ${campoNumero('max_tentativas', c.max_tentativas)}
        ${campoNumero('max_por_turno_dia', c.max_por_turno_dia)}
        ${campoNumero('intervalo_min_minutos', c.intervalo_min_minutos, { sufixo: 'min', dica: 'entre tentativas' })}
        ${campoNumero('toque_seg', c.toque_seg, { sufixo: 's', dica: 'antes de desistir' })}
        ${campoNumero('pos_atendimento_seg', c.pos_atendimento_seg, { sufixo: 's', dica: '0 = zero-wait' })}
      </div>
    </fieldset>

    <fieldset class="grupo"><legend>Tarifação (custo por número)</legend>
      <div class="linha-form">
        ${campoNumero('tarifa_tentativa', c.tarifa_tentativa, { sufixo: 'R$', passo: '0.01', dica: 'cada discagem' })}
        ${campoNumero('tarifa_caixa_postal', c.tarifa_caixa_postal, { sufixo: 'R$', passo: '0.01' })}
        ${campoNumero('tarifa_atendida', c.tarifa_atendida, { sufixo: 'R$', passo: '0.01' })}
        ${campoNumero('tarifa_minuto', c.tarifa_minuto, { sufixo: 'R$/min', passo: '0.01' })}
        ${campoNumero('franquia_seg', c.franquia_seg, { sufixo: 's', dica: 'mínimo cobrado' })}
        ${campoNumero('incremento_seg', c.incremento_seg, { sufixo: 's', dica: 'blocos após a franquia' })}
      </div>
      <div class="previa" data-previa="custos"></div>
    </fieldset>

    <fieldset class="grupo"><legend>Stop-loss e transbordo para mensagem</legend>
      <div class="linha-form">
        ${campoNumero('sl_custo_max_sem_contato', c.sl_custo_max_sem_contato, { sufixo: 'R$', passo: '0.10', dica: '0 = desligado' })}
        ${campoNumero('sl_max_caixa_postal_seguidas', c.sl_max_caixa_postal_seguidas, { dica: '0 = desligado' })}
        ${campoNumero('custo_mensagem', c.custo_mensagem, { sufixo: 'R$', passo: '0.01', dica: 'por envio' })}
        ${campoNumero('taxa_resposta_pct', arred((c.taxa_resposta_mensagem || 0) * 100, 1), { sufixo: '%', passo: '0.1' })}
      </div>
      <label class="check"><input type="checkbox" name="sl_usar_recomendacao" ${c.sl_usar_recomendacao ? 'checked' : ''}> Também mandar para mensagem quando a próxima tentativa sair mais cara que uma resposta por mensagem (curva de custo)</label>
      <label class="rotulo">Mensagem de transbordo<textarea class="campo" name="mensagem_transbordo" rows="2" maxlength="1000">${c.mensagem_transbordo}</textarea></label>
      ${chips('mensagem_transbordo')}
      <div class="previa"><span class="rotulo-previa">Prévia</span><p data-previa="mensagem"></p><span class="fraco pequeno" data-previa="custo-resposta"></span></div>
    </fieldset>
    <div data-erros></div>
  </form>`;
}

// Lê o formulário. Devolve { valores, erros }.
function ler(form, campanhas, id) {
  const fd = new FormData(form);
  const erros = [];
  const v = {
    nome: String(fd.get('nome') || '').trim(),
    ativa: fd.get('ativa') === 'on',
    script: String(fd.get('script') || '').trim(),
    turnos: TURNOS.map((t) => t.codigo).filter((t) => fd.getAll('turno').includes(t)),
    sl_usar_recomendacao: fd.get('sl_usar_recomendacao') === 'on',
    mensagem_transbordo: String(fd.get('mensagem_transbordo') || '').trim(),
  };
  if (!v.nome) erros.push('Dê um nome para a campanha.');
  else if (campanhas.some((c) => c.id !== id && normalizar(c.nome) === normalizar(v.nome))) erros.push('Já existe uma campanha com esse nome.');
  if (!v.turnos.length) erros.push('Escolha pelo menos um turno.');
  for (const [nome, def] of Object.entries(NUMEROS)) {
    const bruto = String(fd.get(nome) ?? '').replace(',', '.');
    const n = Number(bruto);
    if (bruto === '' || !Number.isFinite(n) || n < def.min || n > def.max || (def.inteiro && !Number.isInteger(n))) {
      erros.push(`${def.rotulo}: use ${def.inteiro ? 'um número inteiro' : 'um número'} entre ${def.min} e ${def.max}.`);
    } else v[nome] = n;
  }
  for (const k of chavesDesconhecidas(`${v.script} ${v.mensagem_transbordo}`)) erros.push(`Chave desconhecida: {${k}}. Use só ${CHAVES_SCRIPT.map((c) => `{${c}}`).join(', ')}.`);
  if (v.taxa_resposta_pct !== undefined) { v.taxa_resposta_mensagem = arred(v.taxa_resposta_pct / 100, 4); delete v.taxa_resposta_pct; }
  return { valores: v, erros };
}

function abrirEditor(ctx, campanha, campanhas, aoSalvar) {
  const nova = !campanha;
  const c = { ...CAMPANHA_PADRAO, nome: '', ...(campanha || {}) };
  const modal = abrirModal({
    titulo: nova ? 'Nova campanha' : `Editar campanha · ${c.nome}`,
    tamanho: 'medio',
    corpo: formulario(c),
    rodape: html`<span class="fraco pequeno" style="margin-right:auto">As regras valem a partir da próxima discagem.</span>
      <button type="button" class="btn" data-acao="fechar-modal">Cancelar</button>
      <button type="button" class="btn primario" data-acao="salvar">${icone('ok', 'p')} Salvar campanha</button>`,
  });
  const form = modal.el.querySelector('form');

  function atualizarPrevias() {
    const { valores: v } = ler(form, campanhas, c.id);
    const dados = { ...EXEMPLO, campanha: v.nome || 'Nome da campanha' };
    const pScript = form.querySelector('[data-previa="script"]');
    pScript.textContent = v.script ? preencherModelo(v.script, dados) : '(sem script)';
    form.querySelector('[data-previa="mensagem"]').textContent = v.mensagem_transbordo ? preencherModelo(v.mensagem_transbordo, dados) : '(sem mensagem)';
    const t = { ...c, ...v };
    const tentativa = custoChamada({ retorno: 'nao_atende' }, t);
    const caixa = custoChamada({ retorno: 'caixa_postal' }, t);
    const atendida = custoChamada({ retorno: 'atendida', atendida_em: 1, duracao_seg: 150 }, t);
    montar(form.querySelector('[data-previa="custos"]'), html`<span class="rotulo-previa">Exemplos com essas tarifas</span>
      <div class="exemplos-custo">
        <span>Não atendeu <strong class="num">${moeda(tentativa)}</strong></span>
        <span>Caixa postal <strong class="num">${moeda(caixa)}</strong></span>
        <span>Atendida, 2min30 <strong class="num">${moeda(atendida)}</strong></span>
        <span>${numero(t.max_tentativas)} tentativas sem contato <strong class="num">${moeda(tentativa * t.max_tentativas)}</strong></span>
      </div>`);
    const cr = custoPorRespostaMensagem(t);
    form.querySelector('[data-previa="custo-resposta"]').textContent = cr === null ? '' : `Custo por resposta de mensagem: ${moeda(cr)} (${moeda(t.custo_mensagem)} ÷ ${pct(t.taxa_resposta_mensagem)} de resposta).`;
  }

  form.addEventListener('input', atualizarPrevias);
  // Antes do primeiro foco o cursor do textarea fica na posição 0; nesse caso a chave vai para o fim do texto.
  const tocados = new WeakSet();
  form.addEventListener('focusin', (e) => { if (e.target.tagName === 'TEXTAREA') tocados.add(e.target); });
  form.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip-chave');
    if (!chip) return;
    const alvo = form.elements[chip.dataset.alvo];
    const tocado = tocados.has(alvo);
    const ini = tocado ? alvo.selectionStart : alvo.value.length;
    const fim = tocado ? alvo.selectionEnd : ini;
    const antes = alvo.value.slice(0, ini);
    const ins = `${antes && !/\s$/.test(antes) ? ' ' : ''}{${chip.dataset.chave}}`;
    alvo.setRangeText(ins, ini, fim, 'end');
    alvo.focus();
    atualizarPrevias();
  });
  atualizarPrevias();

  modal.el.querySelector('[data-acao="salvar"]').addEventListener('click', async (e) => {
    const { valores, erros } = ler(form, campanhas, c.id);
    const caixa = form.querySelector('[data-erros]');
    if (erros.length) {
      montar(caixa, html`<div class="aviso critico">${icone('critico')}<div><strong>Revise antes de salvar:</strong><ul class="lista-erros">${erros.map((x) => html`<li>${x}</li>`)}</ul></div></div>`);
      caixa.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return;
    }
    e.currentTarget.disabled = true;
    try {
      const salva = await ctx.repo.campanhas.salvar(nova ? valores : { ...valores, id: c.id });
      toast(nova ? `Campanha “${salva.nome}” criada.` : `Campanha “${salva.nome}” atualizada.`, 'bom');
      modal.fechar();
      aoSalvar();
    } catch (erro) {
      e.currentTarget.disabled = false;
      toast(erro.message, 'critico');
    }
  });
}

export default {
  async montar(raiz, ctx) {
    const { repo } = ctx;
    montar(raiz, html`<div class="grade" data-corpo></div>`);
    const corpo = raiz.querySelector('[data-corpo]');
    let campanhas = [];

    async function render() {
      const [lista, leads] = await Promise.all([repo.campanhas.listar(), repo.leads.listar()]);
      campanhas = lista;
      const porCampanha = new Map();
      for (const l of leads) {
        const m = porCampanha.get(l.campanha_id) || { total: 0, ativos: 0 };
        m.total++;
        if (['novo', 'em_tentativa'].includes(l.status)) m.ativos++;
        porCampanha.set(l.campanha_id, m);
      }
      montar(corpo, html`
        <section class="cartao"><div class="cab"><h3>Campanhas</h3><span class="sub">${numero(campanhas.length)} cadastradas · ${numero(campanhas.filter((c) => c.ativa).length)} ativas</span>
          <div class="acoes"><button type="button" class="btn primario" data-acao="nova">${icone('mais', 'p')} Nova campanha</button></div></div>
          <div class="corpo">${campanhas.length ? html`<div class="tabela-wrap"><table class="tabela">
            <thead><tr><th>Campanha</th><th>Turnos</th><th class="num">Tentativas</th><th class="num">Intervalo</th><th>Tarifa</th><th>Stop-loss</th><th>Mensagem</th><th class="num">Leads em discagem</th><th></th></tr></thead>
            <tbody>${campanhas.map((c) => {
              const m = porCampanha.get(c.id) || { total: 0, ativos: 0 };
              const cr = custoPorRespostaMensagem(c);
              return html`<tr>
                <td><strong>${c.nome}</strong><br>${c.ativa ? html`<span class="pilula bom">${icone('ok', 'p')} Ativa</span>` : html`<span class="pilula">${icone('pausa', 'p')} Inativa</span>`}</td>
                <td>${c.turnos.map((t) => TURNO[t]?.rotulo || t).join(', ')}</td>
                <td class="num">${c.max_tentativas}<br><small class="fraco">${c.max_por_turno_dia}/turno no dia</small></td>
                <td class="num">${c.intervalo_min_minutos >= 60 ? `${arred(c.intervalo_min_minutos / 60, 1)} h` : `${c.intervalo_min_minutos} min`}</td>
                <td>${moeda(c.tarifa_tentativa)} + ${moeda(c.tarifa_minuto)}/min<br><small class="fraco">franquia ${c.franquia_seg}s / ${c.incremento_seg}s</small></td>
                <td>${Number(c.sl_custo_max_sem_contato) > 0 ? `teto ${moeda(c.sl_custo_max_sem_contato)}` : 'sem teto'}<br><small class="fraco">${Number(c.sl_max_caixa_postal_seguidas) > 0 ? `${c.sl_max_caixa_postal_seguidas} caixas postais seguidas` : 'caixa postal: desligado'}${c.sl_usar_recomendacao ? ' · curva de custo' : ''}</small></td>
                <td>${moeda(c.custo_mensagem)} · ${pct(c.taxa_resposta_mensagem, 0)} resposta<br><small class="fraco">${cr === null ? '—' : `${moeda(cr)} por resposta`}</small></td>
                <td class="num">${numero(m.ativos)}<br><small class="fraco">de ${numero(m.total)}</small></td>
                <td><button type="button" class="btn p" data-editar="${c.id}">${icone('ajustes', 'p')} Editar</button></td>
              </tr>`;
            })}</tbody></table></div>` : vazio('Nenhuma campanha', 'Crie a primeira campanha para importar bases.')}</div></section>
        <section class="cartao"><div class="cab"><h3>Como as regras funcionam</h3></div><div class="corpo texto-ajuda">
          <p><strong>Cadência:</strong> o motor só disca um lead dentro dos turnos da campanha, respeitando o intervalo mínimo entre tentativas, o limite por turno no dia, a janela do DDD e o teto de tentativas.</p>
          <p><strong>Custo por número:</strong> cada discagem soma a tarifa por tentativa; a parte falada é cobrada por minuto, com franquia e incremento (ex.: 30/6). O custo acumulado aparece no pop-up e na ficha do lead.</p>
          <p><strong>Stop-loss:</strong> ao bater o teto de custo sem contato, as caixas postais seguidas ou o teto de tentativas, o lead sai da discagem e vai para a fila de mensagem (Transbordo) com o texto acima já preenchido.</p>
        </div></section>`);
    }

    raiz.addEventListener('click', (e) => {
      const ed = e.target.closest('[data-editar]');
      if (ed) { abrirEditor(ctx, campanhas.find((c) => c.id === ed.dataset.editar), campanhas, render); return; }
      if (e.target.closest('[data-acao="nova"]')) abrirEditor(ctx, null, campanhas, render);
    });
    await render();
    return {
      aoMudarDados(tabelas) { if (tabelas.has('campanhas')) render(); },
    };
  },
};
