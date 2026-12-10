// Saúde de Bina por ramal (queda da taxa de atendimento) e mapa DDD × hora local.

import { html, montar, numero, pct, data, diaSemana, telefone, inicioDoDia, somarDias } from '../util.js';
import { DDDS } from '../config.js';
import { agora } from '../relogio.js';
import { saudeBina, mapaDDD, filtrarChamadas } from '../dominio/metricas.js';
import { janelaDDD } from '../dominio/turnos.js';
import { icone } from './icones.js';
import { estadoBina, aviso, segmentado, textoDica, vazio } from './componentes.js';
import { cartaoGrafico, mapaCalor, minigrafico, tabelaDados } from './graficos.js';

export default {
  async montar(raiz, ctx) {
    const { repo } = ctx;
    const f = { dias: '30' };
    montar(raiz, html`<div class="grade" data-corpo></div>`);
    const corpo = raiz.querySelector('[data-corpo]');

    async function render() {
      const t = agora();
      const [chamadas, usuarios, config] = await Promise.all([repo.chamadas.listar(), repo.usuarios.listar(), repo.config.obter()]);
      const sdrs = usuarios.filter((u) => u.papel === 'sdr');
      const bina = saudeBina(chamadas, sdrs, { agora: t, alerta: config.bina_alerta });
      const alertas = bina.filter((b) => b.status === 'critico' || b.status === 'atencao');
      const desde = somarDias(inicioDoDia(t), -(Number(f.dias) - 1));
      const mapa = mapaDDD(filtrarChamadas(chamadas, { desde }));
      const j = config.janelas_ddd;
      const excecoes = Object.entries(j.excecoes || {});

      montar(corpo, html`
        ${alertas.map((b) => aviso(html`<strong>Ramal ${b.usuario.ramal} (${b.usuario.nome}): ${b.status === 'critico' ? 'queda forte' : 'queda'} de ${pct(-b.variacao, 0)} na taxa de atendimento</strong> em ${diaSemana(b.diaRecente)} ${data(b.diaRecente)}: ${pct(b.recente.taxa)} contra ${pct(b.recente.esperada)} esperados pelo histórico. Provável BINA ${telefone(b.usuario.bina)} marcada como spam pelas operadoras: troque o número de saída ou reduza o volume desse ramal.`, b.status === 'critico' ? 'critico' : 'atencao'))}
        <section class="cartao"><div class="cab"><h3>Saúde de Bina por ramal</h3><span class="sub">atendimento humano no dia mais recente com amostra × esperado pelos 7 dias anteriores, no mesmo mix de tentativa e turno</span></div>
          <div class="corpo"><div class="tabela-wrap"><table class="tabela">
            <thead><tr><th>SDR</th><th>Ramal · BINA</th><th>Dia</th><th class="num">Discagens</th><th class="num">Atendimento</th><th class="num">Esperado</th><th class="num">Variação</th><th>Estado</th><th>14 dias</th></tr></thead>
            <tbody>${bina.map((b) => html`<tr>
              <td><strong>${b.usuario.nome}</strong>${b.usuario.status !== 'ativo' ? html` <span class="pilula">inativo</span>` : ''}</td>
              <td>${b.usuario.ramal}<br><small class="fraco">${telefone(b.usuario.bina)}</small></td>
              <td>${diaSemana(b.diaRecente)} ${data(b.diaRecente)}</td>
              <td class="num">${numero(b.recente.discagens)}</td>
              <td class="num">${pct(b.recente.taxa)}</td>
              <td class="num">${pct(b.recente.esperada)}</td>
              <td class="num">${b.variacao === null ? '—' : `${b.variacao > 0 ? '+' : ''}${pct(b.variacao, 0)}`}</td>
              <td>${estadoBina(b.status)}</td>
              <td>${minigrafico(b.serie14.map((p) => ({ valor: p.taxa, dica: textoDica(`${diaSemana(p.dia)} ${p.rotulo}`, [{ nome: 'atendimento humano', valor: pct(p.taxa) }, { nome: 'discagens', valor: numero(p.discagens) }]) })))}</td>
            </tr>`)}</tbody></table></div>
            <p class="fraco pequeno" style="margin-top:10px">Alertas: atenção a partir de ${pct(config.bina_alerta.atencao, 0)} de queda, crítico a partir de ${pct(config.bina_alerta.critico, 0)}; mínimo de ${config.bina_alerta.amostra_minima} discagens. Ajuste em Configurações.</p>
          </div></section>
        <div class="filtros">${segmentado('dias', [{ valor: '7', rotulo: '7 dias' }, { valor: '30', rotulo: '30 dias' }], f.dias, 'Período do mapa')}</div>
        ${mapa.linhas.length ? cartaoGrafico({
          titulo: 'Taxa de contato efetivo por DDD e hora local',
          sub: `10 DDDs com mais discagens · ${f.dias} dias · hora no fuso do lead`,
          grafico: mapaCalor({
            colunas: mapa.horas.map((h) => `${h}h`),
            linhas: mapa.linhas.map((l) => ({
              rotulo: `${l.ddd} · ${DDDS[l.ddd]?.[0] || ''}`,
              destaque: l.melhor ? mapa.horas.indexOf(l.melhor.hora) : -1,
              celulas: l.celulas.map((c) => ({
                valor: c.taxa,
                dica: textoDica(`DDD ${l.ddd} · ${c.hora}h (hora local)`, c.taxa === null
                  ? [{ nome: 'discagens: amostra pequena', valor: numero(c.discagens) }]
                  : [{ nome: 'de contato efetivo', valor: pct(c.taxa) }, { nome: 'contatos / discagens', valor: `${numero(c.contatos)}/${numero(c.discagens)}` }]),
              })),
            })),
            maximo: mapa.maximo,
            formatoEscala: (x) => pct(x, 0),
            rotuloAria: 'Mapa de calor da taxa de contato por DDD e hora local',
          }),
          tabela: tabelaDados([{ titulo: 'DDD' }, { titulo: 'Discagens', num: true }, { titulo: 'Taxa geral', num: true }, { titulo: 'Melhor hora local' }, { titulo: 'Janela de discagem' }],
            mapa.linhas.map((l) => { const jd = janelaDDD(l.ddd, config); return [`${l.ddd} · ${DDDS[l.ddd]?.[0] || ''}`, numero(l.discagens), pct(l.taxa), l.melhor ? `${l.melhor.hora}h (${pct(l.melhor.taxa)})` : '—', jd.ativo ? `${jd.inicio}–${jd.fim}` : 'bloqueado']; })),
        }) : vazio('Sem ligações no período')}
        <section class="cartao"><div class="cab"><h3>Janelas de discagem por DDD</h3><div class="acoes"><a class="btn p" href="#/config">${icone('engrenagem', 'p')} Editar</a></div></div>
          <div class="corpo" style="display:grid;gap:8px">
            <p>Padrão: <strong>${j.inicio}–${j.fim}</strong> na hora local do lead (o motor converte o fuso de cada DDD: AM, MT, MS, RO e RR estão 1 h atrás de Brasília; o AC, 2 h).</p>
            ${excecoes.length ? html`<div class="bloqueios">${excecoes.map(([ddd, e]) => html`<span class="pilula ${e.ativo === false ? 'critico' : 'info'}">DDD ${ddd}: ${e.ativo === false ? 'bloqueado' : `${e.inicio || j.inicio}–${e.fim || j.fim}`}</span>`)}</div>` : html`<p class="fraco">Nenhuma exceção por DDD.</p>`}
          </div></section>`);
    }

    raiz.addEventListener('click', (e) => {
      const b = e.target.closest('[data-segmentado] button');
      if (!b) return;
      f.dias = b.dataset.valor;
      render();
    });
    await render();
    return {};
  },
};
