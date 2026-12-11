// Interface única de dados da aplicação. Hoje usa o banco local (IndexedDB) e
// aplica as mesmas regras da RLS do schema: SDR ativo só enxerga e grava o que
// é dele; admin ativo enxerga tudo; perfil inativo não enxerga nada.
// As operações de sessão/pausa/trava/transbordo espelham as RPCs do schema
// (iniciar_sessao, heartbeat, pausar, retomar, alternar_trava, tratar_transbordo).
// Marco 2: mesmo contrato, com supabase-js por baixo.

import { CONFIG_PADRAO } from '../config.js';
import { uuid } from '../util.js';
import { agora } from '../relogio.js';

export class ErroAcesso extends Error {
  constructor(msg = 'Acesso negado (RLS): este registro não pertence a você.') { super(msg); this.name = 'ErroAcesso'; }
}

export function criarRepositorio(banco, { usuarioAtual }) {
  const eu = () => {
    const u = usuarioAtual();
    return u ? banco.obter('usuarios', u.id) : null; // sempre a versão atual do perfil
  };
  const ativo = () => eu()?.status === 'ativo';
  const admin = () => ativo() && eu().papel === 'admin';
  const dono = (id) => ativo() && (admin() || id === eu().id);
  const exigir = (cond, msg) => { if (!cond) throw new ErroAcesso(msg); };
  const visiveis = (tabela, campo) => {
    if (!ativo()) return [];
    const todos = banco.todos(tabela);
    return admin() ? todos : todos.filter((r) => r[campo] === eu().id);
  };
  const atualizar = async (tabela, id, patch) => {
    const atual = banco.obter(tabela, id);
    if (!atual) throw new Error('Registro não encontrado');
    const novo = { ...atual, ...patch };
    await banco.gravar(tabela, novo);
    return novo;
  };

  // ---------- sessão, pausa e estado (RPCs) ----------

  async function fecharPausasAbertas(usuarioId, momento) {
    const abertas = banco.todos('pausas').filter((p) => p.usuario_id === usuarioId && !p.fim);
    if (abertas.length) await banco.gravar('pausas', abertas.map((p) => ({ ...p, fim: Math.max(p.inicio, momento) })));
  }

  async function definirEstado(usuarioId, patch) {
    const atual = banco.obter('estado_operador', usuarioId) || { id: usuarioId, usuario_id: usuarioId, estado: 'offline', modo: 'preditiva' };
    await banco.gravar('estado_operador', { ...atual, ...patch, desde: patch.desde ?? agora() });
  }

  const repo = {
    // "Servidor": sem RLS. Usado só pelo login (Auth) e por rotinas de sistema
    // (o pg_cron do heartbeat). Nunca exposto às telas.
    sistema: {
      usuarios: () => banco.todos('usuarios'),
      usuario: (id) => banco.obter('usuarios', id),
      sessoes: () => banco.todos('sessoes'),
      async fecharSessoesSemHeartbeat(limiteSeg) {
        const vencidas = banco.todos('sessoes').filter((s) => !s.encerrada_em && Date.now() - (s.hb_real || 0) > limiteSeg * 1000);
        for (const s of vencidas) {
          const fim = Math.max(s.iniciada_em, s.ultimo_heartbeat || s.iniciada_em);
          await banco.gravar('sessoes', { ...s, encerrada_em: fim, motivo_fim: 'sem_heartbeat' });
          await fecharPausasAbertas(s.usuario_id, fim);
          await definirEstado(s.usuario_id, { estado: 'offline', chamada_id: null, motivo_pausa: null, desde: fim });
        }
        return vencidas;
      },
      async encerrarSessao(id, motivo, momento) {
        const s = banco.obter('sessoes', id);
        if (!s || s.encerrada_em) return null;
        const fim = Math.max(s.iniciada_em, momento);
        await banco.gravar('sessoes', { ...s, encerrada_em: fim, motivo_fim: motivo });
        await fecharPausasAbertas(s.usuario_id, fim);
        await definirEstado(s.usuario_id, { estado: 'offline', chamada_id: null, motivo_pausa: null, desde: fim });
        return s;
      },
    },

    usuarios: {
      async listar() { return !ativo() ? (eu() ? [eu()] : []) : admin() ? banco.todos('usuarios') : [eu()]; },
      async obter(id) { exigir(dono(id) || id === eu()?.id); return banco.obter('usuarios', id); },
      async salvar(u) {
        exigir(admin(), 'Só o administrador altera usuários.');
        const atual = banco.obter('usuarios', u.id);
        const novo = { ...(atual || { id: uuid(), criado_em: agora(), token_status: 'ausente' }), ...u };
        await banco.gravar('usuarios', novo);
        return novo;
      },
      // definir_modo_webphone(): o próprio usuário escolhe embutido ou extensão.
      async definirModoWebphone(modo) {
        exigir(ativo());
        return atualizar('usuarios', eu().id, { modo_webphone: modo === 'extensao' ? 'extensao' : 'embutido' });
      },
    },

    campanhas: {
      async listar() { return ativo() ? banco.todos('campanhas').sort((a, b) => a.nome.localeCompare(b.nome)) : []; },
      async obter(id) { return ativo() ? banco.obter('campanhas', id) : null; },
      async salvar(c) {
        exigir(admin(), 'Só o administrador altera campanhas.');
        const atual = c.id ? banco.obter('campanhas', c.id) : null;
        const novo = { ...(atual || { id: uuid(), criado_em: agora() }), ...c, atualizado_em: agora() };
        await banco.gravar('campanhas', novo);
        return novo;
      },
    },

    config: {
      async obter() { return { ...CONFIG_PADRAO, ...(banco.obter('config', 'geral') || {}) }; },
      async salvar(patch) {
        exigir(admin(), 'Só o administrador altera as configurações.');
        const novo = { ...CONFIG_PADRAO, ...(banco.obter('config', 'geral') || {}), ...patch, id: 'geral' };
        await banco.gravar('config', novo);
        return novo;
      },
    },

    bases: {
      async listar() { return visiveis('bases', 'dono_id').sort((a, b) => b.criado_em - a.criado_em); },
      // No Marco 2 isto vira POST /api/importar (validação repetida no servidor).
      async criar({ base, leads, eventos }) {
        exigir(dono(base.dono_id), 'Você só pode importar bases para você mesmo.');
        await banco.gravar('bases', base);
        await banco.gravar('leads', leads);
        await banco.gravar('eventos', eventos);
        return base;
      },
      // Importação da leitura do Dashy: só no modo produção (o Dashy real fica no servidor).
      async resumoDashy() { return { lidos: 0, disponiveis: 0, sem_telefone: 0, ja_importados: 0, grupos: [], conectado: false }; },
      async importarDashy() { throw new Error('A importação do Dashy funciona só na versão em produção.'); },
    },

    leads: {
      async listar(filtro = {}) {
        return visiveis('leads', 'dono_id').filter((l) =>
          (!filtro.donoId || l.dono_id === filtro.donoId)
          && (!filtro.campanhaId || l.campanha_id === filtro.campanhaId)
          && (!filtro.status || (Array.isArray(filtro.status) ? filtro.status.includes(l.status) : l.status === filtro.status)));
      },
      async obter(id) {
        const l = banco.obter('leads', id);
        if (!l || !dono(l.dono_id)) return null;
        return l;
      },
      async atualizar(id, patch) {
        const l = banco.obter('leads', id);
        exigir(l && dono(l.dono_id));
        return atualizar('leads', id, { ...patch, atualizado_em: agora() });
      },
      // alternar_trava()
      async alternarTrava(id, trava, ligada) {
        const l = banco.obter('leads', id);
        exigir(l && dono(l.dono_id));
        const travas = ligada ? [...new Set([...(l.travas || []), trava])] : (l.travas || []).filter((t) => t !== trava);
        const novo = await atualizar('leads', id, { travas, atualizado_em: agora() });
        await banco.gravar('eventos', {
          id: uuid(), lead_id: id, usuario_id: eu().id, tipo: ligada ? 'trava' : 'destrava',
          descricao: `${ligada ? 'Trava adicionada' : 'Trava removida'}: ${trava === 'nao_ligar' ? 'Não ligar' : trava}`, criado_em: agora(),
        });
        return novo;
      },
      existentes() {
        return new Set(banco.todos('leads').map((l) => `${l.campanha_id}|${l.telefone}`));
      },
      // Número digitado na discagem manual que ainda não é lead: entra na base
      // "Discagem avulsa" do próprio usuário (uma por campanha).
      async criarAvulso({ nome, telefone, ddd, campanhaId }) {
        exigir(ativo());
        const id = eu().id;
        const momento = agora();
        let base = banco.todos('bases').find((b) => b.dono_id === id && b.campanha_id === campanhaId && b.origem === 'manual');
        if (!base) {
          base = { id: uuid(), nome: 'Discagem avulsa', dono_id: id, campanha_id: campanhaId, origem: 'manual', arquivo_nome: null, total_linhas: 0, importados: 0, rejeitados: 0, importado_por: id, criado_em: momento };
        }
        base = { ...base, total_linhas: base.total_linhas + 1, importados: base.importados + 1 };
        await banco.gravar('bases', base);
        const lead = {
          id: uuid(), base_id: base.id, campanha_id: campanhaId, dono_id: id, nome, telefone, ddd, email: null, origem: 'Discagem manual', observacao: null,
          status: 'novo', travas: [], tentativas: 0, caixas_postais_seguidas: 0, teve_contato: false, custo_acumulado: 0, ultimo_retorno: null,
          ultima_tentativa_em: null, proxima_tentativa_em: null, agendado_para: null, criado_em: momento, atualizado_em: momento,
        };
        await banco.gravar('leads', lead);
        await banco.gravar('eventos', { id: uuid(), lead_id: lead.id, usuario_id: id, tipo: 'importado', descricao: 'Criado na discagem manual (número avulso)', criado_em: momento });
        return lead;
      },
    },

    chamadas: {
      async listar(filtro = {}) {
        return visiveis('chamadas', 'usuario_id').filter((c) =>
          (filtro.desde === undefined || c.iniciada_em >= filtro.desde)
          && (filtro.ate === undefined || c.iniciada_em < filtro.ate)
          && (!filtro.usuarioId || c.usuario_id === filtro.usuarioId));
      },
      async doLead(leadId) {
        const l = banco.obter('leads', leadId);
        if (!l || !dono(l.dono_id)) return [];
        // O dono do lead vê todas as tentativas dele (mesmo de outro operador).
        return banco.todos('chamadas').filter((c) => c.lead_id === leadId);
      },
      async criar(c) { exigir(dono(c.usuario_id)); await banco.gravar('chamadas', c); return c; },
      async atualizar(id, patch) {
        const c = banco.obter('chamadas', id);
        exigir(c && dono(c.usuario_id));
        return atualizar('chamadas', id, patch);
      },
      async apagar(id) {
        const c = banco.obter('chamadas', id);
        exigir(c && dono(c.usuario_id));
        await banco.apagar('chamadas', id);
      },
    },

    eventos: {
      async doLead(leadId) {
        const l = banco.obter('leads', leadId);
        if (!l || !dono(l.dono_id)) return [];
        return banco.todos('eventos').filter((e) => e.lead_id === leadId);
      },
      async criar(e) {
        const l = banco.obter('leads', e.lead_id);
        exigir(l && dono(l.dono_id));
        const novo = { id: uuid(), criado_em: agora(), usuario_id: eu()?.id ?? null, ...e };
        await banco.gravar('eventos', novo);
        return novo;
      },
    },

    sessoes: {
      async listar() { return visiveis('sessoes', 'usuario_id'); },
      // iniciar_sessao(): sessão única + começa pausado.
      async iniciar(aba) {
        exigir(ativo(), 'Acesso inativo.');
        const id = eu().id;
        const momento = agora();
        await fecharPausasAbertas(id, momento);
        const abertas = banco.todos('sessoes').filter((s) => s.usuario_id === id && !s.encerrada_em);
        if (abertas.length) await banco.gravar('sessoes', abertas.map((s) => ({ ...s, encerrada_em: Math.max(s.iniciada_em, momento), motivo_fim: 'nova_sessao' })));
        const sessao = { id: uuid(), usuario_id: id, aba, iniciada_em: momento, ultimo_heartbeat: momento, hb_real: Date.now(), encerrada_em: null, motivo_fim: null };
        await banco.gravar('sessoes', sessao);
        await banco.gravar('pausas', { id: uuid(), usuario_id: id, sessao_id: sessao.id, motivo: 'aguardando_play', automatica: true, inicio: momento, fim: null });
        await definirEstado(id, { estado: 'pausado', modo: 'preditiva', sessao_id: sessao.id, chamada_id: null, motivo_pausa: 'aguardando_play', desde: momento });
        return sessao;
      },
      // heartbeat(): { ativa: false, motivo } se a sessão já foi encerrada (outra aba, admin ou falta de sinal).
      async heartbeat(sessaoId) {
        const s = banco.obter('sessoes', sessaoId);
        if (!s || s.usuario_id !== eu()?.id) return { ativa: false, motivo: 'encerrada' };
        if (s.encerrada_em) return { ativa: false, motivo: s.motivo_fim || 'encerrada' };
        await banco.gravar('sessoes', { ...s, ultimo_heartbeat: agora(), hb_real: Date.now() });
        return { ativa: true };
      },
      async obter(sessaoId) {
        const s = banco.obter('sessoes', sessaoId);
        return s && (s.usuario_id === eu()?.id || admin()) ? s : null;
      },
      // encerrar_sessao(): o próprio usuário (logout) ou o admin (motivo 'admin').
      async encerrar(sessaoId, motivo = 'logout') {
        const s = banco.obter('sessoes', sessaoId);
        if (!s) return;
        if (s.usuario_id !== eu()?.id) {
          exigir(admin(), 'Só o administrador encerra a sessão de outra pessoa.');
          motivo = 'admin';
        }
        await repo.sistema.encerrarSessao(sessaoId, motivo, agora());
      },
      aberta(usuarioId) { return banco.todos('sessoes').find((s) => s.usuario_id === usuarioId && !s.encerrada_em) || null; },
    },

    pausas: {
      async listar() { return visiveis('pausas', 'usuario_id'); },
      aberta(usuarioId) { return banco.todos('pausas').find((p) => p.usuario_id === usuarioId && !p.fim) || null; },
      // pausar()
      async pausar(motivo, automatica = false) {
        exigir(ativo());
        const id = eu().id;
        const sessao = repo.sessoes.aberta(id);
        if (!sessao) throw new Error('Sem sessão aberta.');
        const momento = agora();
        await fecharPausasAbertas(id, momento);
        const pausa = { id: uuid(), usuario_id: id, sessao_id: sessao.id, motivo, automatica, inicio: momento, fim: null };
        await banco.gravar('pausas', pausa);
        await definirEstado(id, { estado: 'pausado', chamada_id: null, motivo_pausa: motivo, desde: momento });
        return pausa;
      },
      // retomar()
      async retomar(modo = 'preditiva') {
        exigir(ativo());
        const id = eu().id;
        if (!repo.sessoes.aberta(id)) throw new Error('Sem sessão aberta.');
        const momento = agora();
        await fecharPausasAbertas(id, momento);
        await definirEstado(id, { estado: 'disponivel', modo, motivo_pausa: null, desde: momento });
      },
    },

    estado: {
      async listar() { return visiveis('estado_operador', 'usuario_id'); },
      // No Marco 3 o backend atualiza discando/em_ligacao a partir do webhook.
      async definir(patch) { exigir(ativo()); await definirEstado(eu().id, patch); },
    },

    transbordo: {
      async listar() { return visiveis('transbordo', 'dono_id').sort((a, b) => b.criado_em - a.criado_em); },
      async criar(item) { exigir(dono(item.dono_id)); await banco.gravar('transbordo', item); return item; },
      // enviar_transbordo(): "Enviar para mensagem" pelo SDR ou admin.
      async enviarManual({ item, regra }) {
        await repo.transbordo.criar(item);
        await repo.leads.atualizar(item.lead_id, { status: 'transbordo', proxima_tentativa_em: null });
        await repo.eventos.criar({ lead_id: item.lead_id, tipo: 'transbordo', descricao: `Enviado para mensagem: ${regra.texto}` });
        return item;
      },
      // tratar_transbordo()
      async tratar(id, acao) {
        const t = banco.obter('transbordo', id);
        exigir(t && dono(t.dono_id));
        if (t.status !== 'pendente') return t;
        const momento = agora();
        const novo = await atualizar('transbordo', id, { status: acao, tratado_em: momento, tratado_por: eu().id });
        if (acao === 'devolvido') {
          const lead = banco.obter('leads', t.lead_id);
          if (lead) {
            await atualizar('leads', lead.id, { status: 'em_tentativa', caixas_postais_seguidas: 0, proxima_tentativa_em: momento, devolvido_em: momento, atualizado_em: momento });
            await banco.gravar('eventos', { id: uuid(), lead_id: lead.id, usuario_id: eu().id, tipo: 'devolvido', descricao: 'Devolvido do transbordo para a discagem', criado_em: momento });
          }
        } else {
          await banco.gravar('eventos', { id: uuid(), lead_id: t.lead_id, usuario_id: eu().id, tipo: 'nota', descricao: 'Mensagem de transbordo enviada', criado_em: momento });
        }
        return novo;
      },
    },

    fechamentos: {
      async listar() {
        if (!ativo()) return [];
        return banco.todos('fechamentos').filter((f) => admin() || f.usuario_id === eu().id).sort((a, b) => b.dia - a.dia);
      },
      async salvar(f) {
        exigir(admin(), 'Só o administrador fecha o dia.');
        const existente = banco.todos('fechamentos').find((x) => x.dia === f.dia && (x.usuario_id ?? null) === (f.usuario_id ?? null));
        const novo = { ...(existente || { id: uuid() }), ...f, fechado_por: eu().id, fechado_em: agora() };
        await banco.gravar('fechamentos', novo);
        return novo;
      },
    },

    aoMudar: (fn) => banco.aoMudar(fn),
  };
  return repo;
}
