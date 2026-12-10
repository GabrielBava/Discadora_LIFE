// Gaveta "Simulação" (só no MVP): relógio, resultado da próxima ligação,
// falhas da Api4Com, queda de conexão, heartbeat, áudio e dados de demonstração.

import { html, dataHora, numero } from '../util.js';
import { TURNOS } from '../config.js';
import { agora, velocidade, turnoForcado, simulado, definirVelocidade, forcarTurno } from '../relogio.js';
import { TIPOS_SIMULADOS } from '../telefonia/simulador.js';
import { icone } from './icones.js';
import { abrirGaveta, confirmar, toast, segmentado } from './componentes.js';

const CHAVE = 'dpl:sim';

export function configSim() {
  try { return { audio: 'real', ...JSON.parse(localStorage.getItem(CHAVE) || '{}') }; } catch { return { audio: 'real' }; }
}

export function salvarConfigSim(patch) {
  localStorage.setItem(CHAVE, JSON.stringify({ ...configSim(), ...patch }));
}

export function abrirSimulacao(ctx, { recriar, contagens }) {
  const sdr = ctx?.discador ? ctx : null;
  const g = abrirGaveta({ titulo: 'Simulação', corpo: html``, larga: false });

  function render() {
    const sim = ctx?.simulador;
    const c = contagens();
    const turno = turnoForcado();
    g.atualizar(html`
      <p class="mudo pequeno">Ferramentas para testar o MVP sem Api4Com e sem relógio real. Nada disto existe em produção.</p>

      <section class="sim-grupo">
        <h3>${icone('relogio', 'p')} Relógio</h3>
        <p>Agora: <strong class="num">${dataHora(agora())}</strong>${simulado() ? ' (simulado)' : ' (real)'}</p>
        <span class="rotulo">Velocidade</span>
        ${segmentado('velocidade', [{ valor: 1, rotulo: '1x' }, { valor: 5, rotulo: '5x' }, { valor: 20, rotulo: '20x' }], velocidade())}
        <span class="rotulo">Levar o relógio para o início de um turno de hoje</span>
        <div class="grupo-botoes">
          ${TURNOS.map((t) => html`<button type="button" class="btn p ${turno === t.codigo ? 'primario' : ''}" data-turno="${t.codigo}">${t.rotulo} (${t.inicio})</button>`)}
          <button type="button" class="btn p ${!simulado() ? 'primario' : ''}" data-turno="">Relógio real</button>
        </div>
        <p>Use para discar fora do horário comercial. A velocidade encurta toques, conversas e intervalos.</p>
      </section>

      <section class="sim-grupo">
        <h3>${icone('fone', 'p')} Api4Com simulada</h3>
        ${sim ? html`
          <label class="rotulo">Resultado da próxima ligação
            <select class="campo" data-campo="proximo">
              <option value="">Sorteio realista (hora, DDD, tentativa, bina)</option>
              ${Object.entries(TIPOS_SIMULADOS).map(([k, v]) => html`<option value="${k}" ${sim.proximoForcado() === k ? 'selected' : ''}>${v}</option>`)}
            </select>
          </label>
          <span class="rotulo">Falhas</span>
          <label class="check"><input type="checkbox" data-falha="token" ${sim.falhas.token ? 'checked' : ''}> Token inválido (401)</label>
          <label class="check"><input type="checkbox" data-falha="webphone" ${sim.falhas.webphone ? 'checked' : ''}> Webphone offline (424)</label>
          <div class="grupo-botoes">
            <button type="button" class="btn p" data-acao="falha-limite">Próxima discagem: 429</button>
            <button type="button" class="btn p" data-acao="falha-sem-resposta">Próxima discagem: sem resposta</button>
          </div>
          <p>Os avisos chegam no formato do webhook v1.8 (channel-answer / channel-hangup), como no Marco 3.</p>`
        : html`<p>Entre como SDR para controlar as ligações simuladas.</p>`}
      </section>

      <section class="sim-grupo">
        <h3>${icone('semRede', 'p')} Sessão e conexão</h3>
        ${ctx ? html`
          <div class="grupo-botoes">
            ${sdr ? html`<button type="button" class="btn p" data-acao="queda">Simular queda de conexão</button>` : ''}
            <button type="button" class="btn p" data-acao="heartbeat" ${ctx.sessao.heartbeatParado() ? 'disabled' : ''}>${ctx.sessao.heartbeatParado() ? 'Heartbeat parado' : 'Parar o heartbeat'}</button>
          </div>
          <p>Sem heartbeat, a sessão é encerrada em até ~60 s (limite de 45 s + rotina a cada 15 s). Para testar a sessão única, abra esta página em outra aba e entre com o mesmo usuário.</p>`
        : html`<p>Entre para testar sessão única, heartbeat e queda.</p>`}
      </section>

      <section class="sim-grupo">
        <h3>${icone('microfone', 'p')} Áudio na verificação do posto</h3>
        ${segmentado('audio', [{ valor: 'real', rotulo: 'Microfone real' }, { valor: 'ok', rotulo: 'Simular OK' }, { valor: 'falha', rotulo: 'Simular falha' }], configSim().audio)}
        <p>“Microfone real” pede permissão ao navegador (precisa de HTTPS ou localhost).</p>
      </section>

      <section class="sim-grupo">
        <h3>${icone('banco', 'p')} Dados de demonstração</h3>
        <p>${numero(c.leads)} leads e ${numero(c.chamadas)} ligações no banco local deste navegador${c.meta ? html`, gerados em ${dataHora(c.meta.gerada_em)}` : ''}. Os dados são recriados automaticamente a cada novo dia.</p>
        <div class="grupo-botoes"><button type="button" class="btn p perigo" data-acao="recriar">${icone('atualizar', 'p')} Recriar dados agora</button></div>
      </section>`);
  }

  g.el.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const seg = t.closest('[data-segmentado]')?.dataset.segmentado;
    if (seg === 'velocidade') { definirVelocidade(Number(t.dataset.valor)); render(); return; }
    if (seg === 'audio') { salvarConfigSim({ audio: t.dataset.valor }); render(); return; }
    if (t.dataset.turno !== undefined) {
      forcarTurno(t.dataset.turno || null);
      toast(t.dataset.turno ? `Relógio levado para o turno ${TURNOS.find((x) => x.codigo === t.dataset.turno).rotulo}.` : 'Relógio real.', 'info');
      render();
      return;
    }
    const acao = t.dataset.acao;
    if (acao === 'falha-limite') { ctx.simulador.definirFalha('limite', true); toast('A próxima discagem vai receber 429 (RateLimit-Reset: 20 s).', 'info'); }
    if (acao === 'falha-sem-resposta') { ctx.simulador.definirFalha('semResposta', true); toast('A próxima discagem vai ficar sem resposta (timeout).', 'info'); }
    if (acao === 'queda') { ctx.sessao.simularQueda(); g.fechar(); }
    if (acao === 'heartbeat') { ctx.sessao.simularHeartbeatParado(); toast('Heartbeat parado. A sessão expira em até um minuto.', 'atencao'); render(); }
    if (acao === 'recriar') {
      const ok = await confirmar({ titulo: 'Recriar os dados de demonstração?', texto: 'Apaga leads, ligações, bases importadas e fechamentos deste navegador e gera 30 dias novos, com o relógio atual.', ok: 'Recriar', perigo: true });
      if (ok) await recriar();
    }
  });
  g.el.addEventListener('change', (e) => {
    const t = e.target;
    if (t.dataset.campo === 'proximo') {
      ctx.simulador.forcarProximo(t.value || null);
      if (t.value) toast(`Próxima ligação: ${TIPOS_SIMULADOS[t.value]}.`, 'info');
    }
    if (t.dataset.falha) ctx.simulador.definirFalha(t.dataset.falha, t.checked);
  });

  render();
  return g;
}
