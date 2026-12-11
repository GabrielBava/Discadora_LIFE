// Repositório do modo produção: o mesmo contrato do repositorio.js, então as
// telas não mudam. Lê do espelho em memória (carregado pela RLS do Supabase) e
// grava pelas funções do banco (RPC) ou pelas rotas /api da Vercel. A
// telefonia (chamadas, tabulação, estado em ligação) é feita só no servidor.

import { chaveDia } from '../util.js';
import { chamarRpc, erroAmigavel, lerTudo } from './nuvem.js';
import { daLinha, paraLinha, COLUNAS_GRAVAVEIS, CHAVES_CONFIG } from './formato.js';
import { ErroAcesso } from './repositorio.js';

const NO_SERVIDOR = 'No modo produção esta gravação é feita pelo servidor.';

export function criarRepositorioRemoto(espelho, { sb, api, usuarioAtual, supabaseUrl, supabaseKey, jwtAtual }) {
  const eu = () => {
    const u = usuarioAtual();
    return u ? espelho.obter('usuarios', u.id) || u : null;
  };
  const ativo = () => eu()?.status === 'ativo';
  const admin = () => ativo() && eu().papel === 'admin';
  const exigir = (cond, msg) => { if (!cond) throw new ErroAcesso(msg); };
  const todos = (t) => (ativo() ? espelho.todos(t) : []);
  const recusar = async () => { throw new Error(NO_SERVIDOR); };

  async function rpc(nome, args) {
    return chamarRpc(sb, nome, args);
  }

  async function selecionar(consulta) {
    const { data, error } = await consulta;
    if (error) throw erroAmigavel(error);
    return data;
  }

  // Depois de um RPC: traz as linhas atualizadas (o Realtime também traz, mas
  // a tela não precisa esperar por ele).
  async function recarregar(tabela, ids) {
    await Promise.all([...new Set(ids.filter(Boolean))].map((id) => espelho.buscarLinha(tabela, id).catch(() => null)));
  }

  async function recarregarMeuEstado() {
    const id = eu()?.id;
    if (!id) return;
    const [pausas] = await Promise.all([
      selecionar(sb.from('pausas').select('*').eq('usuario_id', id).order('inicio', { ascending: false }).limit(3)),
      espelho.buscarLinha('estado_operador', id),
    ]);
    espelho.aplicar('pausas', pausas || []);
  }

  const repo = {
    // Leitura sem as regras de tela (o banco já filtrou pela RLS).
    sistema: {
      usuarios: () => espelho.todos('usuarios'),
      usuario: (id) => espelho.obter('usuarios', id),
      sessoes: () => espelho.todos('sessoes'),
      async fecharSessoesSemHeartbeat() { return []; }, // feito no banco (heartbeat e pg_cron)
      async encerrarSessao() { return null; },
    },

    usuarios: {
      async listar() { return !ativo() ? (eu() ? [eu()] : []) : admin() ? espelho.todos('usuarios') : [eu()]; },
      async obter(id) { return espelho.obter('usuarios', id); },
      // Cadastro novo e senha passam pela tela de usuários (rota /api/usuarios).
      async salvar(u) {
        exigir(admin(), 'Só o administrador altera usuários.');
        if (!u.id) throw new Error('Use “Novo usuário” para cadastrar (com senha provisória).');
        const r = await api.usuarios({ acao: 'atualizar', ...u });
        return espelho.aplicar('usuarios', [r.perfil])[0];
      },
      async definirModoWebphone(modo) {
        exigir(ativo());
        await rpc('definir_modo_webphone', { p_modo: modo === 'extensao' ? 'extensao' : 'embutido' });
        await recarregar('usuarios', [eu().id]);
        return eu();
      },
    },

    campanhas: {
      async listar() { return todos('campanhas').sort((a, b) => a.nome.localeCompare(b.nome)); },
      async obter(id) { return ativo() ? espelho.obter('campanhas', id) : null; },
      async salvar(c) {
        exigir(admin(), 'Só o administrador altera campanhas.');
        const linha = paraLinha('campanhas', c, COLUNAS_GRAVAVEIS.campanhas);
        const data = await selecionar(c.id
          ? sb.from('campanhas').update(linha).eq('id', c.id).select().single()
          : sb.from('campanhas').insert(linha).select().single());
        return espelho.aplicar('campanhas', [data])[0];
      },
    },

    config: {
      async obter() { return { ...espelho.config() }; },
      async salvar(patch) {
        exigir(admin(), 'Só o administrador altera as configurações.');
        const linhas = CHAVES_CONFIG.filter((k) => k in patch).map((chave) => ({ chave, valor: patch[chave], atualizado_por: eu().id }));
        if (linhas.length) await selecionar(sb.from('configuracoes').upsert(linhas, { onConflict: 'chave' }));
        espelho.aplicarConfig(linhas);
        return { ...espelho.config() };
      },
    },

    bases: {
      async listar() { return todos('bases').sort((a, b) => b.criado_em - a.criado_em); },
      // importar_base(): lotes de até 1000 leads na mesma base; telefone que já
      // existe na campanha (de qualquer SDR) volta como duplicado.
      async criar({ base, leads }) {
        exigir(ativo());
        exigir(base.dono_id === eu().id || admin(), 'Você só pode importar bases para você mesmo.');
        const cabecalho = {
          id: base.id, nome: base.nome, dono_id: base.dono_id, campanha_id: base.campanha_id, origem: base.origem,
          arquivo_nome: base.arquivo_nome, total_linhas: base.total_linhas, rejeitados: base.rejeitados,
        };
        let importados = 0;
        let duplicados = 0;
        let ultima = null;
        for (let i = 0; i < leads.length; i += 1000) {
          const lote = leads.slice(i, i + 1000).map((l) => ({ nome: l.nome, telefone: l.telefone, email: l.email, origem: l.origem, observacao: l.observacao }));
          const r = await rpc('importar_base', { p_base: cabecalho, p_leads: lote });
          importados += r.importados;
          duplicados += r.duplicados;
          ultima = r.base;
        }
        if (ultima) espelho.aplicar('bases', [ultima]);
        const novos = await lerTudo(() => sb.from('leads').select('*').eq('base_id', base.id).order('id'));
        espelho.aplicar('leads', novos);
        return { ...(ultima ? daLinha('bases', ultima) : base), importados, duplicados };
      },
      // Leads lidos do Dashy -> discagem (importar_leads_dashy): base nova de fonte Dashy.
      async resumoDashy() {
        exigir(ativo());
        return rpc('dashy_importacao_resumo', {});
      },
      async importarDashy({ campanhaId, etapas = null, dono = null }) {
        exigir(ativo());
        const r = await rpc('importar_leads_dashy', { p_campanha: campanhaId, p_etapas: etapas, p_dono: dono });
        if (r?.base) {
          espelho.aplicar('bases', [r.base]);
          const novos = await lerTudo(() => sb.from('leads').select('*').eq('base_id', r.base.id).order('id'));
          espelho.aplicar('leads', novos);
        }
        return { base: r?.base ? daLinha('bases', r.base) : null, importados: r?.importados || 0, duplicados: r?.duplicados || 0 };
      },
    },

    leads: {
      async listar(filtro = {}) {
        return todos('leads').filter((l) =>
          (!filtro.donoId || l.dono_id === filtro.donoId)
          && (!filtro.campanhaId || l.campanha_id === filtro.campanhaId)
          && (!filtro.status || (Array.isArray(filtro.status) ? filtro.status.includes(l.status) : l.status === filtro.status)));
      },
      async obter(id) {
        if (!ativo()) return null;
        return espelho.obter('leads', id) || espelho.buscarLinha('leads', id);
      },
      atualizar: recusar,
      async alternarTrava(id, trava, ligada) {
        const travas = await rpc('alternar_trava', { p_lead: id, p_trava: trava, p_ligada: ligada });
        const atual = espelho.obter('leads', id);
        if (atual) espelho.aplicar('leads', [{ ...atual, travas }], { sql: false });
        return espelho.obter('leads', id) || espelho.buscarLinha('leads', id);
      },
      // Os que o espelho conhece; o banco confere o resto (duplicados na importação).
      existentes() {
        return new Set(espelho.todos('leads').map((l) => `${l.campanha_id}|${l.telefone}`));
      },
      async criarAvulso({ nome, telefone, campanhaId }) {
        const lead = await rpc('criar_lead_avulso', { p_nome: nome, p_telefone: telefone, p_campanha: campanhaId });
        const [r] = espelho.aplicar('leads', [lead]);
        if (lead?.base_id) await recarregar('bases', [lead.base_id]);
        return r;
      },
    },

    chamadas: {
      async listar(filtro = {}) {
        return todos('chamadas').filter((c) =>
          (filtro.desde === undefined || c.iniciada_em >= filtro.desde)
          && (filtro.ate === undefined || c.iniciada_em < filtro.ate)
          && (!filtro.usuarioId || c.usuario_id === filtro.usuarioId));
      },
      async doLead(leadId) {
        if (!ativo()) return [];
        const linhas = await selecionar(sb.from('chamadas').select('*').eq('lead_id', leadId).order('iniciada_em').limit(500));
        return (linhas || []).map((l) => daLinha('chamadas', l));
      },
      criar: recusar,
      atualizar: recusar,
      apagar: recusar,
    },

    eventos: {
      async doLead(leadId) {
        if (!ativo()) return [];
        const linhas = await selecionar(sb.from('eventos_lead').select('*').eq('lead_id', leadId).order('criado_em').limit(500));
        return (linhas || []).map((l) => daLinha('eventos', l));
      },
      criar: recusar,
    },

    sessoes: {
      async listar() { return todos('sessoes'); },
      // iniciar_sessao(): sessão única (fecha a anterior) e começa pausado.
      async iniciar(aba) {
        const id = await rpc('iniciar_sessao', { p_aba: aba, p_user_agent: navigator.userAgent.slice(0, 300) });
        await Promise.all([recarregar('sessoes', [id]), recarregarMeuEstado()]);
        return espelho.obter('sessoes', id) || { id, usuario_id: eu().id, aba, iniciada_em: Date.now(), encerrada_em: null };
      },
      async heartbeat(sessaoId) {
        return rpc('heartbeat', { p_sessao: sessaoId });
      },
      async obter(sessaoId) {
        const s = espelho.obter('sessoes', sessaoId) || await espelho.buscarLinha('sessoes', sessaoId);
        // Leitura falhou (rede): não dá para afirmar que a sessão acabou.
        if (s === undefined) throw new Error('Sem conexão com o servidor.');
        return s;
      },
      async encerrar(sessaoId, motivo = 'logout') {
        await rpc('encerrar_sessao', { p_sessao: sessaoId, p_motivo: motivo });
        await recarregar('sessoes', [sessaoId]);
      },
      // Aba fechada ou recarregada: o pedido precisa sair mesmo com a página indo embora.
      encerrarAoSair(sessaoId) {
        const jwt = jwtAtual();
        if (!jwt) return;
        try {
          fetch(`${supabaseUrl}/rest/v1/rpc/encerrar_sessao`, {
            method: 'POST',
            keepalive: true,
            headers: { 'Content-Type': 'application/json', apikey: supabaseKey, Authorization: `Bearer ${jwt}` },
            body: JSON.stringify({ p_sessao: sessaoId, p_motivo: 'aba_fechada' }),
          }).catch(() => {});
        } catch { /* a página já está fechando */ }
      },
      aberta(usuarioId) { return espelho.todos('sessoes').find((s) => s.usuario_id === usuarioId && !s.encerrada_em) || null; },
    },

    pausas: {
      async listar() { return todos('pausas'); },
      aberta(usuarioId) { return espelho.todos('pausas').find((p) => p.usuario_id === usuarioId && !p.fim) || null; },
      async pausar(motivo, automatica = false) {
        const id = await rpc('pausar', { p_motivo: motivo, p_automatica: automatica });
        await recarregarMeuEstado();
        return espelho.obter('pausas', id) || { id, motivo, automatica };
      },
      async retomar(modo = 'preditiva') {
        await rpc('retomar', { p_modo: modo });
        await recarregarMeuEstado();
      },
    },

    estado: {
      async listar() { return todos('estado_operador'); },
      // Discando, em ligação e pós-atendimento são gravados pelo servidor (discar,
      // webhook e tabulação). Daqui só sai "disponível" (troca de modo).
      async definir(patch) {
        if (patch.estado && patch.estado !== 'disponivel') return;
        await rpc('definir_estado', { p_estado: 'disponivel', p_modo: patch.modo ?? null });
        await recarregar('estado_operador', [eu()?.id]);
      },
    },

    transbordo: {
      async listar() { return todos('transbordo').sort((a, b) => b.criado_em - a.criado_em); },
      criar: recusar,
      // enviar_transbordo(): "Enviar para mensagem" (tira o lead da discagem).
      async enviarManual({ item }) {
        const linha = await rpc('enviar_transbordo', { p_lead: item.lead_id, p_detalhe: item.detalhe, p_mensagem: item.mensagem });
        espelho.aplicar('transbordo', [linha]);
        await recarregar('leads', [item.lead_id]);
        return daLinha('transbordo', linha);
      },
      async tratar(id, acao) {
        await rpc('tratar_transbordo', { p_id: id, p_acao: acao });
        const item = espelho.obter('transbordo', id);
        await recarregar('transbordo', [id]);
        if (item) await recarregar('leads', [item.lead_id]);
        return espelho.obter('transbordo', id);
      },
    },

    fechamentos: {
      async listar() { return todos('fechamentos').sort((a, b) => b.dia - a.dia); },
      async salvar(f) {
        exigir(admin(), 'Só o administrador fecha o dia.');
        const linha = await rpc('salvar_fechamento', { p_dia: chaveDia(f.dia), p_usuario: f.usuario_id ?? null, p_metricas: f.metricas || {} });
        return espelho.aplicar('fechamentos', [linha])[0];
      },
    },

    aoMudar: (fn) => espelho.aoMudar(fn),
  };
  return repo;
}
