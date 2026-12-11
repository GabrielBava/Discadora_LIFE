// Tela de operação do SDR: Play/Pausa, modo preditiva × manual, ligação atual,
// fila, últimas ligações, webphone (ramal, cota), turno e discagem manual.

import { html, montar, hora, telefone, duracao, moeda, numero, inicioDoDia, normalizar, soma, emHorario } from '../util.js';
import { MOTIVOS_PAUSA, MOTIVO_PAUSA, TURNOS, RETORNOS, TABULACAO, LIMITES_API4COM, DDDS } from '../config.js';
import { agora, simulado, velocidade } from '../relogio.js';
import { turnoDe, textoHoraLocal } from '../dominio/turnos.js';
import { normalizarTelefone } from '../dominio/importacao.js';
import { ehContato } from '../dominio/custos.js';
import { icone } from './icones.js';
import { abrirModal, toast, segmentado, vazio, aviso, pilulaFonte } from './componentes.js';
import { fonteDaBase, GRUPOS_FONTE } from '../dominio/fonte.js';
import { abrirSaude, verificarSilencioso, montarResumo } from './saude.js';
import { verificarAudio } from '../sessao/saude.js';

const TECLAS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];
const ESTADO_FONE = {
  online: { rotulo: 'Online', classe: 'bom' },
  conectando: { rotulo: 'Conectando…', classe: 'info pulsa' },
  erro: { rotulo: 'Com problema', classe: 'critico' },
  desligado: { rotulo: 'Offline', classe: '' },
};

const ROTULO_BLOQUEIO = {
  intervalo: 'no intervalo mínimo',
  turno_usado: 'já tentados neste turno',
  janela_ddd: 'fora da janela do DDD',
  teto: 'no teto de tentativas',
  trava: 'com trava',
  turno_campanha: 'campanha não liga neste turno',
  fora_turno: 'fora do turno',
  campanha: 'campanha inativa',
};

export default {
  async montar(raiz, ctx) {
    const { discador, repo } = ctx;
    let verificando = false;
    let destruida = false;

    montar(raiz, html`
      <div class="painel-op">
        <div class="grade">
          <section class="palco" id="palco" aria-live="polite"></section>
          <section class="cartao">
            <div class="cab"><h3>Próximos da fila</h3><span class="sub" id="fila-resumo"></span><div class="acoes" id="fila-fonte"></div></div>
            <div class="corpo" id="fila"></div>
          </section>
          <section class="cartao">
            <div class="cab"><h3>Últimas ligações de hoje</h3><div class="acoes"><a class="btn p fantasma" href="#/leads">Meus leads ${icone('seta', 'p')}</a></div></div>
            <div class="corpo" id="ultimas"></div>
          </section>
        </div>
        <div class="grade">
          <section class="cartao">
            <div class="cab"><h3>Webphone</h3><div class="acoes" id="posto-resumo"></div></div>
            <div class="corpo webphone"><div class="webphone" id="webphone"></div><div id="webphone-discar"></div></div>
          </section>
          <section class="cartao">
            <div class="cab"><h3>Turno</h3></div>
            <div class="corpo" id="turno"></div>
          </section>
          <section class="cartao">
            <div class="cab"><h3>Discagem manual</h3></div>
            <div class="corpo" style="display:grid;gap:10px">
              <label class="rotulo">Buscar lead ou digitar número
                <input class="campo" id="busca-manual" type="search" placeholder="Nome ou telefone com DDD" autocomplete="off">
              </label>
              <ul class="lista-fila" id="resultados-manual"></ul>
              <p class="fraco pequeno">A ligação manual usa o mesmo pop-up e a mesma tabulação, e conta separada da preditiva.</p>
            </div>
          </section>
        </div>
      </div>`);

    const el = (id) => raiz.querySelector(`#${id}`);

    // ---------- Palco ----------

    function descrever(e) {
      const ch = e.chamada;
      const nome = ch?.lead.nome;
      if (e.estado === 'pausado') {
        const motivo = MOTIVO_PAUSA[e.motivoPausa];
        const texto = {
          aguardando_play: 'Dê Play para começar. Antes de discar, o posto é conferido (token, webphone e áudio).',
          queda_conexao: 'Pausa automática: a conexão caiu. Confira a internet e dê Play para voltar.',
          erro_telefonia: 'Pausa automática por erro de telefonia. Veja o aviso acima e dê Play quando resolver.',
        }[e.motivoPausa] || `Pausa: ${motivo?.rotulo || e.motivoPausa}${motivo?.limiteMin ? ` (até ${motivo.limiteMin} min)` : ''}.`;
        return { classe: 'pausado', ico: 'pausa', titulo: motivo?.sistema ? motivo.rotulo : `Em pausa · ${motivo?.rotulo || ''}`, texto, desde: e.pausaDesde, limite: motivo?.limiteMin ? motivo.limiteMin * 60 : null };
      }
      if (e.estado === 'disponivel') {
        if (e.modo === 'manual') return { classe: 'disponivel', ico: 'fone', titulo: 'Disponível · modo manual', texto: 'Escolha um lead em “Meus leads” ou use a discagem manual ao lado.' };
        const a = e.aguardo;
        if (a?.tipo === 'sem_leads') return { classe: 'disponivel', ico: 'relogio', titulo: 'Sem leads elegíveis agora', texto: `${a.texto}${a.ate ? ` O próximo libera às ${hora(a.ate)}.` : ' Importe uma base ou aguarde os intervalos.'}` };
        if (a?.tipo === 'fora_turno') return { classe: 'disponivel', ico: 'turno', titulo: 'Fora do turno de discagem', texto: `${a.texto}${a.ate ? ` Próximo turno às ${hora(a.ate)}.` : ''}` };
        if (a?.tipo === 'limite') return { classe: 'disponivel', ico: 'relogio', titulo: 'Aguardando a cota da Api4Com', texto: a.texto };
        return { classe: 'disponivel', ico: 'fone', titulo: 'Disponível', texto: `Buscando o próximo lead da fila (fonte ${GRUPOS_FONTE[e.fonte]?.rotulo || 'Bases'})…` };
      }
      if (e.estado === 'discando') return { classe: 'discando', ico: 'fone', titulo: 'Discando…', texto: `Pedindo a ligação para ${nome} (POST /calls).` };
      if (e.estado === 'chamando') return { classe: 'chamando', ico: 'fone', titulo: 'Chamando', texto: `${nome} · ${telefone(ch.lead.telefone)} · o pop-up abre quando atender.`, desde: ch.registro.iniciada_em };
      if (e.estado === 'em_ligacao') return { classe: 'em_ligacao', ico: 'headset', titulo: 'Em ligação', texto: `${nome} · ${ch.campanha.nome}`, desde: ch.registro.atendida_em || ch.registro.iniciada_em };
      if (e.estado === 'pos_atendimento') return { classe: 'pos_atendimento', ico: 'fechamento', titulo: 'Tabule a ligação', texto: ch?.recuperada ? `${nome}: esta ligação ficou aberta na última visita. Tabule no pop-up.` : `${nome} · a ligação terminou. Tabule no pop-up para seguir.` };
      return { classe: '', ico: 'info', titulo: e.estado, texto: '' };
    }

    function renderPalco() {
      const e = discador.estado();
      const d = descrever(e);
      const ch = e.chamada;
      const ativa = ch && !ch.registro.encerrada_em;
      el('palco').classList.toggle('ativo', e.estado !== 'pausado');
      montar(el('palco'), html`
        ${e.aviso ? aviso(html`<strong>${e.aviso.tipo === 'queda' ? 'Conexão' : `Api4Com${e.aviso.status ? ` respondeu ${e.aviso.status}` : ''}`}:</strong> ${e.aviso.texto}`, 'critico', html`<button type="button" class="btn p" data-acao="limpar-aviso">Ok</button>`) : ''}
        ${e.pausaAgendada ? aviso(html`Pausa <strong>${MOTIVO_PAUSA[e.pausaAgendada.motivo]?.rotulo}</strong> agendada: entra assim que você tabular a ligação atual.`, 'atencao', html`<button type="button" class="btn p" data-acao="cancelar-pausa">Cancelar</button>`) : ''}
        <div class="palco-topo">
          <div class="estado-grande ${d.classe}">
            <span class="bolha">${icone(d.ico)}</span>
            <div>
              <h2>${d.titulo}${d.desde ? html` <span class="num fraco" style="font-weight:600" data-desde="${d.desde}" ${d.limite ? html`data-limite="${d.limite}"` : ''}>${duracao((agora() - d.desde) / 1000)}</span>` : ''}</h2>
              <p>${d.texto}</p>
            </div>
          </div>
          <div class="grupo-botoes">
            ${e.modo === 'preditiva' ? html`<span class="pilula fonte ${e.fonte === 'dashy' ? 'fonte-dashy' : 'fonte-base'}" data-fila-fonte="${e.fonte}" title="Fonte da fila da preditiva (troque em “Próximos da fila”)">${icone(e.fonte === 'dashy' ? 'dashy' : 'upload', 'p')}Fila: ${GRUPOS_FONTE[e.fonte]?.rotulo || 'Bases'}</span>` : ''}
            ${segmentado('modo', [{ valor: 'preditiva', rotulo: 'Preditiva' }, { valor: 'manual', rotulo: 'Manual' }], e.modo, 'Modo de discagem')}
            ${e.estado === 'pausado'
              ? html`<button type="button" class="btn btn-play" data-acao="play" ${verificando || ch ? 'disabled' : ''}>${icone(verificando ? 'atualizar' : 'play')} ${verificando ? 'Verificando o posto…' : 'Play'}</button>`
              : html`<button type="button" class="btn g" data-acao="pausar" ${e.pausaAgendada ? 'disabled' : ''}>${icone('pausa')} Pausar</button>`}
          </div>
        </div>
        ${ch ? html`<div class="linha-ligacao">
          <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
            <span class="nome">${ch.lead.nome}</span>
            <span class="pilula ${ch.registro.modo === 'manual' ? 'marca' : 'info'}">${ch.registro.modo === 'manual' ? 'Manual' : 'Preditiva'}</span>
            ${pilulaFonte(ch.lead.dashy_id ? 'dashy' : fonteDaBase(basesPorId.get(ch.lead.base_id)))}
            <span class="pilula">${ch.registro.tentativa_n}ª de ${ch.campanha.max_tentativas} tentativas</span>
            ${ch.registro.retorno ? html`<span class="pilula">${RETORNOS[ch.registro.retorno]?.rotulo}</span>` : ''}
            <span style="margin-left:auto" class="grupo-botoes">
              ${ativa && ch.registro.api4com_id ? html`<button type="button" class="btn perigo p" data-acao="desligar">${icone('desligar', 'p')} Desligar</button>` : ''}
            </span>
          </div>
          <span class="mudo">${telefone(ch.lead.telefone)} · ${ch.campanha.nome} · origem ${ch.lead.origem}</span>
        </div>` : ''}
        <div class="mini-kpis" id="mini-kpis"></div>`);
      renderKpis();
    }

    // ---------- Indicadores do dia ----------

    let kpisCache = null;
    async function calcularKpis() {
      const hoje = await repo.chamadas.listar({ desde: inicioDoDia(agora()), usuarioId: ctx.usuario.id });
      kpisCache = {
        hoje,
        discagens: hoje.length,
        contatos: hoje.filter(ehContato).length,
        agendamentos: hoje.filter((c) => c.tabulacao === 'agendou').length,
        falado: soma(hoje.filter((c) => c.atendida_em), (c) => c.duracao_seg),
        custo: soma(hoje, (c) => c.custo),
      };
    }

    function renderKpis() {
      const alvo = el('mini-kpis');
      if (!alvo || !kpisCache) return;
      const k = kpisCache;
      montar(alvo, html`
        <div><span>Discagens hoje</span><strong class="num">${numero(k.discagens)}</strong></div>
        <div><span>Contatos efetivos</span><strong class="num">${numero(k.contatos)}</strong></div>
        <div><span>Agendamentos</span><strong class="num">${numero(k.agendamentos)}</strong></div>
        <div><span>Tempo falado</span><strong class="num">${duracao(k.falado)}</strong></div>
        <div><span>Custo de telefonia</span><strong class="num">${moeda(k.custo)}</strong></div>`);
    }

    function renderUltimas() {
      const lista = [...(kpisCache?.hoje || [])].filter((c) => c.encerrada_em).sort((a, b) => b.iniciada_em - a.iniciada_em).slice(0, 8);
      if (!lista.length) { montar(el('ultimas'), vazio('Nenhuma ligação hoje ainda', 'Dê Play para começar a discar.')); return; }
      montar(el('ultimas'), html`<div class="tabela-wrap"><table class="tabela">
        <thead><tr><th>Hora</th><th>Lead</th><th>Modo</th><th>Retorno do PABX</th><th>Tabulação</th><th class="num">Duração</th><th class="num">Custo</th></tr></thead>
        <tbody>${lista.map((c) => html`<tr class="clicavel" data-lead="${c.lead_id}">
          <td class="num">${hora(c.iniciada_em)}</td>
          <td class="nome-lead">${nomeLead(c.lead_id)}</td>
          <td>${c.modo === 'manual' ? 'Manual' : 'Preditiva'}</td>
          <td>${RETORNOS[c.retorno]?.rotulo || '—'}${c.caixa_postal && c.retorno !== 'caixa_postal' ? ' (caixa postal)' : ''}</td>
          <td>${TABULACAO[c.tabulacao]?.rotulo || '—'}${c.tabulado_por === 'sistema' ? html` <span class="fraco pequeno">(sistema)</span>` : ''}</td>
          <td class="num">${c.atendida_em ? duracao(c.duracao_seg) : '—'}</td>
          <td class="num">${moeda(c.custo)}</td>
        </tr>`)}</tbody></table></div>`);
    }

    let mapaLeads = new Map();
    let basesPorId = new Map();
    async function carregarLeads() {
      const [meus, bases] = await Promise.all([repo.leads.listar({ donoId: ctx.usuario.id }), repo.bases.listar()]);
      mapaLeads = new Map(meus.map((l) => [l.id, l]));
      basesPorId = new Map(bases.map((b) => [b.id, b]));
    }
    const nomeLead = (id) => mapaLeads.get(id)?.nome || '—';

    // ---------- Fila ----------

    async function renderFila() {
      const { fila, bloqueios, proximoLiberado, ctx: c, fonte, porFonte, ativosPorFonte } = await discador.filaAtual();
      if (destruida) return;
      const resumo = [...bloqueios.entries()].sort((a, b) => b[1] - a[1]);
      const rotuloFonte = GRUPOS_FONTE[fonte].rotulo;
      montar(el('fila-resumo'), html`${numero(fila.length)} elegíveis agora · fonte ${rotuloFonte}`);
      // Fonte da operação: a preditiva liga um a um só os leads da fonte escolhida.
      montar(el('fila-fonte'), html`<span class="rotulo-inline">Fonte</span>${segmentado('fonte', [
        { valor: 'bases', rotulo: html`${icone('upload', 'p')} Bases <span class="n">${numero(porFonte.bases)}</span>` },
        { valor: 'dashy', rotulo: html`${icone('dashy', 'p')} Dashy <span class="n">${numero(porFonte.dashy)}</span>` },
      ], fonte, 'Fonte da operação')}`);
      raiz.querySelectorAll('#fila-fonte [data-segmentado="fonte"] button').forEach((b) => { b.title = `${GRUPOS_FONTE[b.dataset.valor].dica} (elegíveis agora)`; });
      montar(el('fila'), html`
        ${fila.length ? html`<ol class="lista-fila">${fila.slice(0, 5).map((l, i) => html`<li>
            <span class="ordem">${i + 1}</span>
            <span class="info"><strong>${l.nome}</strong><small>${telefone(l.telefone)} · DDD ${l.ddd} ${DDDS[l.ddd]?.[0] || ''} (lá ${textoHoraLocal(c.agora, l.ddd)}) · ${(l.tentativas || 0) + 1}ª tentativa</small></span>
            <button type="button" class="btn p fantasma" data-ver-lead="${l.id}">Ver</button>
          </li>`)}</ol>`
          : !ativosPorFonte[fonte]
            ? vazio(`Nenhum lead ativo na fonte ${rotuloFonte}`, fonte === 'dashy' ? 'Importe os leads lidos do Dashy pelo botão “Importar leads” no menu, ou troque a fonte para Bases.' : 'Importe uma base por planilha, ou troque a fonte para Dashy.')
            : vazio('Fila vazia agora', c.turno ? `Todos os leads ativos da fonte ${rotuloFonte} estão bloqueados por alguma regra (veja abaixo).` : 'Fora do turno de discagem.')}
        ${resumo.length ? html`<div class="bloqueios" style="margin-top:12px">${resumo.map(([k, n]) => html`<span class="pilula">${numero(n)} ${ROTULO_BLOQUEIO[k] || k}</span>`)}${proximoLiberado ? html`<span class="pilula info">${icone('relogio', 'p')} próximo libera às ${hora(proximoLiberado)}</span>` : ''}</div>` : ''}
        <p class="fraco pequeno" style="margin-top:10px">Fonte: a preditiva liga só os leads da fonte escolhida (Bases = planilhas; Dashy = importados do Dashy). Ordem: menos tentativas primeiro, depois quem espera há mais tempo. Regras: turno, janela do DDD, intervalo mínimo, 1 tentativa por turno e teto da campanha.</p>`);
    }

    // ---------- Webphone, cota e turno ----------

    function renderWebphone() {
      const e = discador.estado();
      const u = ctx.usuario;
      const ch = e.chamada;
      const cotaLig = ctx.limitador.uso('POST /calls');
      const cotaDes = ctx.limitador.uso('POST /calls/hangup');
      const barra = (uso) => {
        const p = Math.min(100, (uso.usados / uso.limite) * 100);
        return html`<div class="cota ${p >= 80 ? 'alta' : ''}"><i style="width:${p.toFixed(0)}%"></i></div>`;
      };
      let visor = 'Livre';
      if (e.estado === 'discando') visor = `Discando ${telefone(ch.lead.telefone)}`;
      if (e.estado === 'chamando') visor = `Chamando ${telefone(ch.lead.telefone)}`;
      if (e.estado === 'em_ligacao') visor = `Em ligação · ${telefone(ch.lead.telefone)}`;
      if (e.estado === 'pos_atendimento') visor = 'Ligação encerrada';
      if (e.estado === 'pausado') visor = 'Em pausa';
      const desde = e.estado === 'em_ligacao' ? ch.registro.atendida_em : e.estado === 'chamando' ? ch.registro.iniciada_em : null;
      const extensao = u.modo_webphone === 'extensao';
      const fone = ctx.telefonia?.webphone;
      const rf = fone?.retrato();
      const ef = rf ? ESTADO_FONE[rf.estado] || ESTADO_FONE.desligado : null;
      montarResumo(el('posto-resumo'), ctx);
      montar(el('webphone'), html`
        <div class="visor">
          <small>Ramal ${u.ramal || '—'} · BINA ${telefone(u.bina) || '—'} · ${extensao ? 'extensão Api4Com' : 'webphone da Discadora'}</small>
          <strong>${visor}</strong>
          <span class="tempo" ${desde ? html`data-desde="${desde}"` : ''}>${desde ? duracao((agora() - desde) / 1000) : '0:00'}</span>
        </div>
        <div>
          <span class="rotulo" style="margin-bottom:6px">Áudio da ligação</span>
          ${segmentado('webphone', [{ valor: 'embutido', rotulo: 'Webphone da Discadora' }, { valor: 'extensao', rotulo: 'Extensão Api4Com' }], extensao ? 'extensao' : 'embutido', 'Modo do webphone')}
          ${extensao
            ? html`<p class="pequeno" style="margin:6px 0 0">${icone('headset', 'p')} Extensão <strong>Webphone Api4Com</strong> no Chrome: uma janela só, mostrando “Você está online”.</p>`
            : rf ? html`<div class="wp-status">
                <span class="pilula ${ef.classe}"><span class="ponto"></span>${ef.rotulo}</span>
                ${rf.estado === 'online'
                  ? (rf.chamada ? '' : html`<button type="button" class="btn p fantasma" data-acao="webphone-parar">Ficar offline</button>`)
                  : rf.estado === 'conectando' ? '' : html`<button type="button" class="btn p" data-acao="webphone-conectar">${icone('sinal', 'p')} ${rf.estado === 'erro' ? 'Reconectar' : 'Ficar online'}</button>`}
              </div>
              <p class="fraco pequeno" style="margin:4px 0 0">${rf.detalhe}</p>`
            : html`<p class="fraco pequeno" style="margin:6px 0 0">O áudio sai aqui no navegador, com fone e microfone.</p>`}
        </div>
        <div class="linha"><span>Ligações no último minuto</span><strong class="num">${cotaLig.usados}/${LIMITES_API4COM['POST /calls']}</strong></div>
        ${barra(cotaLig)}
        <div class="linha"><span>Desligamentos no último minuto</span><strong class="num">${cotaDes.usados}/${LIMITES_API4COM['POST /calls/hangup']}</strong></div>
        ${barra(cotaDes)}
        <button type="button" class="btn p" data-acao="verificar-posto">${icone('headset', 'p')} Verificar posto</button>`);
    }

    function renderTurno() {
      const t = agora();
      const atual = turnoDe(t);
      const fimAtual = atual ? emHorario(t, atual.fim) : null;
      montar(el('turno'), html`
        <div style="display:grid;gap:10px">
          ${atual
            ? html`<div class="linha" style="display:flex;justify-content:space-between;align-items:center"><span><strong style="font-size:18px">${atual.rotulo}</strong> <span class="mudo">${atual.inicio}–${atual.fim}</span></span><span class="pilula bom">termina em <span class="num" data-ate="${fimAtual}">${duracao((fimAtual - t) / 1000)}</span></span></div>`
            : html`<div><strong style="font-size:18px">Fora do turno</strong><p class="mudo">A preditiva só disca dentro dos turnos.</p></div>`}
          <div class="bloqueios">${TURNOS.map((x) => html`<span class="pilula ${atual?.codigo === x.codigo ? 'marca' : ''}">${x.rotulo} ${x.inicio}–${x.fim}</span>`)}</div>
          ${simulado() ? html`<p class="fraco pequeno">${icone('laboratorio', 'p')} Relógio simulado${velocidade() > 1 ? ` (${velocidade()}x)` : ''}: mude na gaveta Simulação.</p>` : ''}
        </div>`);
    }

    // ---------- Teclado do webphone ----------

    function renderDiscar() {
      montar(el('webphone-discar'), html`
        <form class="wp-discar" data-form="discar" autocomplete="off">
          <span class="rotulo">Discar pelo teclado</span>
          <div class="wp-visor-discar">
            <input class="campo num" name="numero" inputmode="tel" maxlength="20" placeholder="Digite um número" aria-label="Número com DDD">
            <button type="button" class="btn p fantasma" data-tecla-apagar aria-label="Apagar o último dígito" title="Apagar">${icone('desfazer', 'p')}</button>
          </div>
          <div class="wp-teclas">${TECLAS.map((t) => html`<button type="button" class="wp-tecla" data-tecla="${t}">${t}</button>`)}</div>
          <button type="submit" class="btn sucesso">${icone('fone', 'p')} Ligar</button>
        </form>`);
    }

    async function discarDoTeclado(numeroDigitado) {
      const tel = normalizarTelefone(numeroDigitado);
      if (tel.erro) { toast(tel.erro, 'atencao'); return; }
      const lead = [...mapaLeads.values()].find((l) => l.telefone === tel.e164);
      if (lead) await ligar(lead.id);
      else await ligarAvulso(tel.e164);
      if (discador.estado().chamada) el('webphone-discar').querySelector('[name="numero"]').value = '';
    }

    async function ficarOnline() {
      const fone = ctx.telefonia?.webphone;
      if (!fone) return;
      const audio = await verificarAudio();
      if (!audio.ok) { toast(audio.detalhe, 'critico', 6000); return; }
      const r = await fone.conectar();
      toast(r.detalhe, r.ok ? 'bom' : 'critico', r.ok ? 4200 : 7000);
    }

    // ---------- Discagem manual ----------

    async function buscarManual() {
      const termo = el('busca-manual').value.trim();
      const alvo = el('resultados-manual');
      if (termo.length < 2) { montar(alvo, ''); return; }
      const digitos = termo.replace(/\D/g, '');
      const n = normalizar(termo);
      const achados = [...mapaLeads.values()]
        .filter((l) => (digitos.length >= 4 && l.telefone.replace(/\D/g, '').includes(digitos)) || (n.length >= 2 && normalizar(l.nome).includes(n)))
        .slice(0, 6);
      const tel = normalizarTelefone(termo);
      const avulso = !tel.erro && digitos.length >= 10 && ![...mapaLeads.values()].some((l) => l.telefone === tel.e164);
      montar(alvo, html`
        ${achados.map((l) => html`<li>
          <span class="info"><strong>${l.nome}</strong><small>${telefone(l.telefone)} · ${l.tentativas || 0} tentativa(s)${(l.travas || []).length ? ' · com trava' : ''}</small></span>
          <button type="button" class="btn p sucesso" data-ligar="${l.id}" title="${(l.travas || []).length ? 'Lead com trava de discagem' : ''}" ${(l.travas || []).length ? 'disabled' : ''}>${icone('fone', 'p')} Ligar</button>
        </li>`)}
        ${avulso ? html`<li><span class="info"><strong>${telefone(tel.e164)}</strong><small>Número avulso: vira um lead novo seu</small></span><button type="button" class="btn p sucesso" data-avulso="${tel.e164}">${icone('fone', 'p')} Ligar</button></li>` : ''}
        ${!achados.length && !avulso ? html`<li><span class="info"><small>${tel.erro && digitos.length >= 8 ? tel.erro : 'Nenhum lead encontrado.'}</small></span></li>` : ''}`);
    }

    async function ligar(leadId) {
      try {
        await discador.discarManual(leadId);
        el('busca-manual').value = '';
        montar(el('resultados-manual'), '');
      } catch (e) {
        toast(e.message, 'atencao');
      }
    }

    async function ligarAvulso(e164) {
      const campanhas = (await repo.campanhas.listar()).filter((c) => c.ativa);
      const m = abrirModal({
        titulo: 'Ligar para número avulso',
        corpo: html`<p class="mudo">${telefone(e164)} ainda não é um lead seu. Ele entra na base “Discagem avulsa” para ter esteira e custo.</p>
          <label class="rotulo">Nome do contato <input class="campo" name="nome" placeholder="Opcional" maxlength="120"></label>
          <label class="rotulo">Campanha <select class="campo" name="campanha">${campanhas.map((c) => html`<option value="${c.id}">${c.nome}</option>`)}</select></label>`,
        rodape: html`<button type="button" class="btn" data-acao="fechar-modal">Cancelar</button><button type="button" class="btn sucesso" data-acao="ligar">${icone('fone', 'p')} Ligar</button>`,
      });
      m.el.querySelector('[data-acao="ligar"]').addEventListener('click', async () => {
        const nome = m.el.querySelector('[name="nome"]').value.trim() || `Contato ${telefone(e164)}`;
        const campanhaId = m.el.querySelector('[name="campanha"]').value;
        const ddd = Number(e164.slice(3, 5));
        try {
          if (discador.estado().estado === 'pausado') throw new Error('Você está em pausa. Escolha o modo Manual e dê Play para ligar.');
          const lead = await repo.leads.criarAvulso({ nome, telefone: e164, ddd, campanhaId });
          m.fechar();
          await carregarLeads();
          await ligar(lead.id);
        } catch (err) {
          toast(err.message, 'atencao');
        }
      });
    }

    // ---------- Ações ----------

    async function aoPlay() {
      if (verificando) return;
      verificando = true;
      renderPalco();
      const r = await verificarSilencioso(ctx);
      verificando = false;
      renderWebphone();
      if (!r.ok) {
        renderPalco();
        const ok = await abrirSaude(ctx, { motivo: 'play', resultado: r });
        if (!ok) return;
      }
      await discador.play();
    }

    function menuPausa() {
      const e = discador.estado();
      const m = abrirModal({
        titulo: 'Motivo da pausa',
        corpo: html`
          ${e.chamada ? aviso('Você está em uma ligação: a pausa entra assim que você tabular.', 'atencao') : ''}
          <div class="tabulacoes" style="grid-template-columns:repeat(2,minmax(0,1fr))">
            ${MOTIVOS_PAUSA.filter((x) => !x.sistema).map((x) => html`<button type="button" class="tab-btn" data-motivo="${x.codigo}"><strong>${x.rotulo}</strong><small>${x.limiteMin ? `até ${x.limiteMin} min` : 'sem limite de tempo'}</small></button>`)}
          </div>
          <p class="fraco pequeno">O tempo em pausa aparece no painel por motivo. Pausas automáticas (queda de conexão, erro de telefonia) são marcadas à parte.</p>`,
      });
      m.el.addEventListener('click', async (ev) => {
        const b = ev.target.closest('[data-motivo]');
        if (!b) return;
        m.fechar();
        const r = await discador.pausar(b.dataset.motivo);
        toast(r === 'agendada' ? `Pausa ${MOTIVO_PAUSA[b.dataset.motivo].rotulo} agendada para depois da ligação.` : `Em pausa: ${MOTIVO_PAUSA[b.dataset.motivo].rotulo}.`, 'info');
      });
    }

    raiz.addEventListener('click', async (ev) => {
      const b = ev.target.closest('button, tr[data-lead]');
      if (!b) return;
      if (b.matches('tr[data-lead]')) { ctx.abrirLead(b.dataset.lead); return; }
      const seg = b.closest('[data-segmentado]')?.dataset.segmentado;
      if (seg === 'modo') { await discador.definirModo(b.dataset.valor); return; }
      if (seg === 'fonte') {
        if (b.dataset.valor === discador.estado().fonte) return;
        discador.definirFonte(b.dataset.valor);
        renderFila();
        toast(`Fila da operação: ${GRUPOS_FONTE[b.dataset.valor].rotulo}. A preditiva segue um a um com os leads dessa fonte.`, 'info');
        return;
      }
      if (seg === 'webphone') {
        await repo.usuarios.definirModoWebphone(b.dataset.valor);
        // Um ramal registrado em dois lugares toca nos dois: a extensão assume sozinha.
        if (b.dataset.valor === 'extensao') ctx.telefonia?.webphone?.parar();
        ctx.posto = { verificado: false, ok: false, itens: {} };
        renderWebphone();
        toast(b.dataset.valor === 'extensao' ? 'Áudio pela extensão Webphone Api4Com. O posto será conferido no próximo Play.' : 'Áudio pelo webphone da Discadora. O posto será conferido no próximo Play.', 'info');
        return;
      }
      if (b.dataset.verLead) { ctx.abrirLead(b.dataset.verLead); return; }
      if (b.dataset.ligar) { ligar(b.dataset.ligar); return; }
      if (b.dataset.avulso) { ligarAvulso(b.dataset.avulso); return; }
      if (b.dataset.tecla || b.matches('[data-tecla-apagar]')) {
        const campo = el('webphone-discar').querySelector('[name="numero"]');
        campo.value = b.dataset.tecla ? (campo.value + b.dataset.tecla).slice(0, 20) : campo.value.slice(0, -1);
        return;
      }
      const acao = b.dataset.acao;
      try {
        if (acao === 'play') await aoPlay();
        if (acao === 'pausar') menuPausa();
        if (acao === 'cancelar-pausa') discador.cancelarPausaAgendada();
        if (acao === 'limpar-aviso') discador.limparAviso();
        if (acao === 'desligar') await discador.desligar();
        if (acao === 'verificar-posto') { await abrirSaude(ctx, { motivo: 'manual' }); renderWebphone(); }
        if (acao === 'webphone-conectar') await ficarOnline();
        if (acao === 'webphone-parar') ctx.telefonia?.webphone?.parar();
      } catch (e) {
        toast(e.message, 'critico');
      }
    });

    raiz.addEventListener('submit', (ev) => {
      if (!ev.target.matches('[data-form="discar"]')) return;
      ev.preventDefault();
      discarDoTeclado(ev.target.numero.value).catch((e) => toast(e.message, 'critico'));
    });

    let timerBusca = null;
    el('busca-manual').addEventListener('input', () => {
      clearTimeout(timerBusca);
      timerBusca = setTimeout(buscarManual, 150);
    });

    // ---------- Ciclo de vida ----------

    await Promise.all([calcularKpis(), carregarLeads()]);
    renderPalco();
    renderUltimas();
    renderWebphone();
    renderDiscar();
    renderTurno();
    renderFila();

    let ultimoEstado = discador.estado().estado;
    const desligarEstado = discador.on('mudou', (e) => {
      renderPalco();
      renderWebphone();
      if (e.estado !== ultimoEstado && ['disponivel', 'pausado'].includes(e.estado)) renderFila();
      ultimoEstado = e.estado;
    });
    const intervaloCota = setInterval(() => { renderWebphone(); }, 5000);
    const desligarFone = ctx.telefonia?.webphone?.aoMudar(() => renderWebphone()) || (() => {});
    document.addEventListener('dpl:posto', renderWebphone);
    const intervaloFila = setInterval(() => { renderFila(); renderTurno(); }, 20000);

    return {
      async aoMudarDados(tabelas) {
        if (tabelas.has('chamadas') || tabelas.has('leads') || tabelas.has('*')) {
          await Promise.all([calcularKpis(), carregarLeads()]);
          if (destruida) return;
          renderKpis();
          renderUltimas();
        }
        if (tabelas.has('usuarios')) renderWebphone();
        // Base nova (planilha ou Dashy): a fila e as contagens por fonte mudam.
        if (tabelas.has('bases') && !tabelas.has('*')) { await carregarLeads(); if (!destruida) renderFila(); }
      },
      destruir() {
        destruida = true;
        desligarEstado();
        desligarFone();
        clearInterval(intervaloCota);
        document.removeEventListener('dpl:posto', renderWebphone);
        clearInterval(intervaloFila);
      },
    };
  },
};
