// Integração Dashy CRM: conexão de cada usuário, leituras dos leads (somente
// leitura) e a fila que registra as tabulações da Discadora no Dashy.
// O acesso ao Dashy em si fica em dashy_cliente.js; as traduções, em dashy_mapas.js.

import { createHash } from 'node:crypto';
import { ErroHttp } from './http.js';
import { cifrar, decifrar, segredoAgendaDashy, conferirSegredoAgenda } from './cripto.js';
import {
  ErroDashy, entrarNoDashy, renovarSessao, sairDoDashy, restDashy, credenciaisErradas, sessaoMorta,
} from './dashy_cliente.js';
import {
  linhaLead, ATIVIDADES, descricaoAtividade, quandoProximaAcao, dataHoraBr, telefonesDoExtra, CAMPOS_TELEFONE_BUSCA,
} from './dashy_mapas.js';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const COLUNAS_LEAD = 'id,name,company,value,source,owner,stage,pipeline_id,created_at,updated_at_ms,extra';
const PAGINA = 1000;
const LEITURA_ANTIGA_MS = 3 * 3600_000; // o agendador relê depois de 3 h
const MAX_TENTATIVAS_AUTOMATICAS = 3;

// ---------------- Apoio ----------------

export function traduzir(e) {
  if (e instanceof ErroHttp) return e;
  if (!(e instanceof ErroDashy)) {
    console.error('[dashy] erro inesperado:', e?.name, String(e?.message || '').slice(0, 160));
    return new ErroHttp(500, 'Erro inesperado na integração com o Dashy. Tente de novo em instantes.');
  }
  if (e.status === 0) return new ErroHttp(503, 'Sem conexão com o Dashy agora. Tente de novo em instantes.', { codigo: 'dashy_rede' });
  if (e.status === 429) return new ErroHttp(429, 'O Dashy pediu para esperar um pouco (muitas tentativas). Tente de novo em 1 minuto.', { codigo: 'dashy_limite' });
  if (e.status >= 500) return new ErroHttp(502, `O Dashy está com problema agora (erro ${e.status}). Tente de novo mais tarde.`, { codigo: 'dashy_fora' });
  if (e.status === 403 || e.codigo === '42501') return new ErroHttp(502, 'O Dashy recusou por permissão (o seu usuário do Dashy não pode fazer isso).', { codigo: 'dashy_permissao' });
  return new ErroHttp(502, `O Dashy recusou: ${e.message}`, { codigo: 'dashy_recusou' });
}

async function evento(ctx, usuarioId, tipo, status, mensagem, extra = {}) {
  try {
    await ctx.sb.pedir('/rest/v1/dashy_eventos', {
      metodo: 'POST',
      corpo: [{
        usuario_id: usuarioId, tipo, status, origem: extra.origem === 'automatico' ? 'automatico' : 'usuario',
        mensagem: String(mensagem).slice(0, 500), quantidade: extra.quantidade ?? null, duracao_ms: extra.duracao_ms ?? null,
      }],
      cabecalhos: { Prefer: 'return=minimal' },
    });
  } catch (e) {
    console.error('[dashy] log não gravado:', e?.status || '', String(e?.message || '').slice(0, 120));
  }
}

const lerConexao = (ctx, id) => ctx.sb.lerUm('dashy_conexoes', `usuario_id=eq.${id}&select=*`);
const atualizarConexao = (ctx, id, patch) => ctx.sb.pedir(`/rest/v1/dashy_conexoes?usuario_id=eq.${id}`, {
  metodo: 'PATCH', corpo: patch, cabecalhos: { Prefer: 'return=minimal' },
});
const salvarConexao = (ctx, id, patch) => ctx.sb.pedir('/rest/v1/dashy_conexoes?on_conflict=usuario_id', {
  metodo: 'POST', corpo: [{ usuario_id: id, ...patch }], cabecalhos: { Prefer: 'resolution=merge-duplicates,return=minimal' },
});
const atualizarRegistro = (ctx, id, patch) => ctx.sb.pedir(`/rest/v1/dashy_registros?id=eq.${id}`, {
  metodo: 'PATCH', corpo: patch, cabecalhos: { Prefer: 'return=minimal' },
});
const travar = async (ctx, id, seg) => Boolean(await ctx.sb.rpc('srv_dashy_travar', { p_usuario: id, p_segundos: seg }));
const destravar = (ctx, id) => ctx.sb.rpc('srv_dashy_destravar', { p_usuario: id }).catch(() => {});

function abrir(ctx, pacote) {
  if (!pacote) return null;
  try { return decifrar(pacote, ctx.cfg.chaveCripto); } catch { return null; }
}

// UUID fixo para cada ligação: reenviar nunca duplica a atividade no Dashy.
function uuidDe(texto) {
  const h = createHash('sha256').update(texto).digest('hex').split('');
  h[12] = '4';
  h[16] = '89ab'[parseInt(h[16], 16) % 4];
  const s = h.join('');
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20, 32)}`;
}

// O agendador do banco chama /api/dashy com esta assinatura (derivada da CHAVE_CRIPTOGRAFIA).
async function prepararAgenda(ctx) {
  if (!/^https:\/\//.test(ctx.cfg.appUrl || '')) return;
  await ctx.sb.rpc('srv_dashy_preparar_agenda', { p_url: `${ctx.cfg.appUrl}/api/dashy`, p_segredo: segredoAgendaDashy(ctx.cfg.chaveCripto) })
    .catch((e) => console.error('[dashy] agenda não preparada:', e?.status || ''));
}

// ---------------- Sessão do Dashy ----------------

async function guardarSessao(ctx, usuarioId, s, extra = {}) {
  await ctx.sb.rpc('srv_dashy_salvar_credenciais', {
    p_usuario: usuarioId,
    p_dados: {
      refresh_cifrado: cifrar(s.refresh, ctx.cfg.chaveCripto),
      access_cifrado: cifrar(s.access, ctx.cfg.chaveCripto),
      access_expira_em: s.expiraEm,
      ...extra,
    },
  });
}

// Sessão válida do usuário: a guardada, renovada, ou (com a senha guardada) um login novo.
async function sessao(ctx, usuarioId, { origem = 'usuario', forcarRenovar = false } = {}) {
  const linhas = await ctx.sb.rpc('srv_dashy_credenciais', { p_usuario: usuarioId });
  const cred = Array.isArray(linhas) ? linhas[0] : linhas;
  if (!cred) throw new ErroHttp(409, 'Dashy não conectado. Conecte em Integrações.', { codigo: 'dashy_desconectado' });
  if (!forcarRenovar && Date.parse(cred.access_expira_em) > Date.now() + 90_000) {
    const access = abrir(ctx, cred.access_cifrado);
    if (access) return access;
  }
  let nova = null;
  let falha = null;
  const refresh = abrir(ctx, cred.refresh_cifrado);
  if (refresh) {
    try {
      nova = await renovarSessao(ctx, refresh);
    } catch (e) {
      if (!sessaoMorta(e)) throw traduzir(e);
      falha = e;
    }
  }
  if (!nova) {
    const senha = abrir(ctx, cred.senha_cifrada);
    if (senha) {
      try {
        nova = await entrarNoDashy(ctx, cred.email, senha);
        await evento(ctx, usuarioId, 'sessao', 'info', 'A sessão do Dashy tinha terminado; a Discadora entrou de novo com a senha guardada.', { origem });
      } catch (e) {
        if (!credenciaisErradas(e)) throw traduzir(e);
        falha = e;
      }
    }
  }
  if (!nova) {
    const msg = credenciaisErradas(falha)
      ? 'A senha do Dashy mudou. Conecte de novo em Integrações com a senha nova.'
      : 'A sessão do Dashy terminou (você saiu do Dashy em todos os aparelhos ou a sessão expirou). Conecte de novo em Integrações.';
    await atualizarConexao(ctx, usuarioId, { status: 'reconectar', ultimo_erro: msg }).catch(() => {});
    await evento(ctx, usuarioId, 'sessao', 'erro', msg, { origem });
    throw new ErroHttp(409, msg, { codigo: 'dashy_reconectar' });
  }
  await guardarSessao(ctx, usuarioId, nova);
  return nova.access;
}

// Roda fn(rest) com a sessão do usuário; se o Dashy recusar o token, renova e tenta mais uma vez.
async function comSessao(ctx, usuarioId, fn, opcoes = {}) {
  const access = await sessao(ctx, usuarioId, opcoes);
  try {
    return await fn(restDashy(ctx, access));
  } catch (e) {
    if (!(e instanceof ErroDashy && e.status === 401)) throw e;
    return fn(restDashy(ctx, await sessao(ctx, usuarioId, { ...opcoes, forcarRenovar: true })));
  }
}

// ---------------- Conexão ----------------

export async function conectar(ctx, perfil, corpo) {
  const email = String(corpo?.email || '').trim().toLowerCase();
  const senha = String(corpo?.senha || '');
  const guardarSenha = corpo?.reconectarSozinho !== false;
  if (!EMAIL.test(email) || email.length > 160) throw new ErroHttp(400, 'Informe o e-mail que você usa para entrar no Dashy.');
  if (!senha || senha.length > 200) throw new ErroHttp(400, 'Informe a senha do Dashy.');
  const espera = Number(await ctx.sb.rpc('srv_consumir_limite', { p_usuario: perfil.id, p_rota: 'dashy conectar', p_limite: 5 }));
  if (espera > 0) throw new ErroHttp(429, `Muitas tentativas. Espere ${espera} s e tente de novo.`, { reset_seg: espera });

  let s;
  try {
    s = await entrarNoDashy(ctx, email, senha);
  } catch (e) {
    const errada = credenciaisErradas(e);
    const erro = errada ? new ErroHttp(400, 'E-mail ou senha do Dashy incorretos.', { codigo: 'dashy_credenciais' }) : traduzir(e);
    await evento(ctx, perfil.id, 'conexao', 'erro', `Falha ao conectar (${email}): ${erro.message}`);
    throw erro;
  }

  const uid = s.usuario?.id ? String(s.usuario.id) : null;
  const rest = restDashy(ctx, s.access);
  const [perfis, papeis] = await Promise.all([
    uid ? rest.ler(`profiles?id=eq.${encodeURIComponent(uid)}&select=name,email,squad`).catch(() => []) : [],
    uid ? rest.ler(`user_roles?user_id=eq.${encodeURIComponent(uid)}&select=role`).catch(() => []) : [],
  ]);
  const nome = String(perfis?.[0]?.name || s.usuario?.user_metadata?.name || email).slice(0, 120);
  const papel = (papeis || []).map((p) => p.role).filter(Boolean).join(', ').slice(0, 120) || null;

  const antes = await lerConexao(ctx, perfil.id);
  if (antes?.email && antes.email !== email) {
    // Outra conta do Dashy: a leitura anterior não vale mais.
    await ctx.sb.pedir(`/rest/v1/dashy_leads?usuario_id=eq.${perfil.id}`, { metodo: 'DELETE' }).catch(() => {});
  }
  await guardarSessao(ctx, perfil.id, s, {
    email,
    senha_cifrada: guardarSenha ? cifrar(senha, ctx.cfg.chaveCripto) : null,
  });
  await salvarConexao(ctx, perfil.id, {
    status: 'conectado', email, dashy_usuario_id: uid, dashy_nome: nome, dashy_papel: papel, guarda_senha: guardarSenha,
    conectado_em: new Date().toISOString(), ultimo_erro: null, trava_ate: null,
    ...(antes?.email && antes.email !== email ? { ultima_leitura_em: null, ultima_leitura_status: null, leads_lidos: 0 } : {}),
    leitura_iniciada_em: null, leitura_cursor: null, leitura_parcial: 0,
  });
  await evento(ctx, perfil.id, 'conexao', 'ok', `Conectado ao Dashy como ${nome} (${email})${guardarSenha ? ' · reconexão automática ligada' : ''}.`);
  await prepararAgenda(ctx);
  return { conexao: await lerConexao(ctx, perfil.id) };
}

export async function desconectar(ctx, perfil) {
  const linhas = await ctx.sb.rpc('srv_dashy_credenciais', { p_usuario: perfil.id }).catch(() => []);
  const cred = Array.isArray(linhas) ? linhas[0] : linhas;
  const access = cred && Date.parse(cred.access_expira_em) > Date.now() ? abrir(ctx, cred.access_cifrado) : null;
  if (access) await sairDoDashy(ctx, access).catch(() => {});
  await ctx.sb.rpc('srv_dashy_remover_credenciais', { p_usuario: perfil.id });
  await ctx.sb.pedir(`/rest/v1/dashy_leads?usuario_id=eq.${perfil.id}`, { metodo: 'DELETE' });
  await salvarConexao(ctx, perfil.id, {
    status: 'desconectado', guarda_senha: false, leitura_iniciada_em: null, leitura_cursor: null, leitura_parcial: 0,
    ultima_leitura_status: null, leads_lidos: 0, ultimo_erro: null, trava_ate: null,
  });
  await evento(ctx, perfil.id, 'desconexao', 'ok', 'Dashy desconectado: sessão, senha guardada e leitura apagadas da Discadora.');
  return { conexao: await lerConexao(ctx, perfil.id) };
}

// ---------------- Leitura dos leads ----------------

// Lê em partes (cada chamada dura até orcamentoMs); a próxima continua de onde parou.
export async function lerLeads(ctx, usuarioId, { origem = 'usuario', orcamentoMs = 40_000 } = {}) {
  const inicio = Date.now();
  const con = await lerConexao(ctx, usuarioId);
  if (!con || con.status === 'desconectado') throw new ErroHttp(409, 'Dashy não conectado. Conecte em Integrações.', { codigo: 'dashy_desconectado' });
  if (con.status === 'reconectar') throw new ErroHttp(409, con.ultimo_erro || 'Conecte o Dashy de novo em Integrações.', { codigo: 'dashy_reconectar' });
  if (!(await travar(ctx, usuarioId, Math.ceil(orcamentoMs / 1000) + 30))) return { emAndamento: true, conexao: con };

  let iniciada = con.leitura_iniciada_em;
  let cursor = con.leitura_cursor;
  let lidos = con.leitura_parcial || 0;
  try {
    if (!iniciada || Date.now() - Date.parse(iniciada) > 2 * 3600_000) {
      iniciada = new Date().toISOString();
      cursor = null;
      lidos = 0;
      await atualizarConexao(ctx, usuarioId, { leitura_iniciada_em: iniciada, leitura_cursor: null, leitura_parcial: 0, ultima_leitura_status: 'em_andamento' });
    }
    let colunas = COLUNAS_LEAD;
    const concluida = await comSessao(ctx, usuarioId, async (rest) => {
      for (;;) {
        const depois = cursor ? `&id=gt.${encodeURIComponent(cursor)}` : '';
        let pagina;
        try {
          pagina = await rest.ler(`leads?select=${colunas}&order=id.asc&limit=${PAGINA}${depois}`, { timeoutMs: 25_000 });
        } catch (e) {
          // Coluna que o Dashy renomeou: lê tudo e o mapeamento usa o que existir.
          if (e instanceof ErroDashy && e.status === 400 && colunas !== '*') { colunas = '*'; continue; }
          throw e;
        }
        pagina = Array.isArray(pagina) ? pagina : [];
        const agoraIso = new Date().toISOString();
        const linhas = pagina.filter((l) => l && l.id != null).map((l) => linhaLead(usuarioId, l, agoraIso));
        for (let i = 0; i < linhas.length; i += 500) {
          await ctx.sb.pedir('/rest/v1/dashy_leads?on_conflict=usuario_id,dashy_id', {
            metodo: 'POST', corpo: linhas.slice(i, i + 500), cabecalhos: { Prefer: 'resolution=merge-duplicates,return=minimal' }, timeoutMs: 25_000,
          });
        }
        lidos += linhas.length;
        if (pagina.length) cursor = String(pagina[pagina.length - 1].id);
        if (pagina.length < PAGINA) return true;
        await atualizarConexao(ctx, usuarioId, { leitura_cursor: cursor, leitura_parcial: lidos });
        if (Date.now() - inicio > orcamentoMs) return false;
      }
    }, { origem });

    if (!concluida) return { concluida: false, lidos, conexao: await lerConexao(ctx, usuarioId) };
    // Leads que sumiram do Dashy (ou que o usuário deixou de ver) saem da cópia.
    await ctx.sb.pedir(`/rest/v1/dashy_leads?usuario_id=eq.${usuarioId}&lido_em=lt.${encodeURIComponent(iniciada)}`, { metodo: 'DELETE' });
    await atualizarConexao(ctx, usuarioId, {
      ultima_leitura_em: new Date().toISOString(), ultima_leitura_status: 'ok', leads_lidos: lidos,
      leitura_iniciada_em: null, leitura_cursor: null, leitura_parcial: 0, ultimo_erro: null,
    });
    await evento(ctx, usuarioId, 'leitura', 'ok', `Leitura concluída: ${lidos} lead(s) do Dashy.`, { origem, quantidade: lidos, duracao_ms: Date.now() - Date.parse(iniciada) });
    return { concluida: true, lidos, conexao: await lerConexao(ctx, usuarioId) };
  } catch (e) {
    const erro = traduzir(e);
    if (erro.extra?.codigo !== 'dashy_reconectar') { // a sessão já registrou o motivo
      await atualizarConexao(ctx, usuarioId, {
        ultima_leitura_status: 'erro', ultimo_erro: erro.message, leitura_iniciada_em: null, leitura_cursor: null, leitura_parcial: 0,
      }).catch(() => {});
      await evento(ctx, usuarioId, 'leitura', 'erro', `Leitura falhou: ${erro.message}`, { origem });
    }
    throw erro;
  } finally {
    await destravar(ctx, usuarioId);
  }
}

// ---------------- Registros (fila de envio) ----------------

async function acharLead(ctx, rest, usuarioId, telefone) {
  const local = await ctx.sb.ler('dashy_leads', `usuario_id=eq.${usuarioId}&telefone=eq.${encodeURIComponent(telefone)}&select=dashy_id,nome,dono&order=atualizado_em.desc.nullslast&limit=1`);
  if (local?.[0]) return local[0];
  // Lead criado no Dashy depois da última leitura: procura lá pelos 4 últimos dígitos e confere o número inteiro.
  const fim = telefone.slice(-4);
  const ou = CAMPOS_TELEFONE_BUSCA.map((c) => `extra->>${c}.like.*${fim}`).join(',');
  try {
    const achados = await rest.ler(`leads?select=id,name,owner,updated_at_ms,extra&or=(${ou})&limit=100`);
    const certo = (achados || [])
      .filter((l) => telefonesDoExtra(l.extra).includes(telefone))
      .sort((a, b) => Number(b.updated_at_ms || 0) - Number(a.updated_at_ms || 0))[0];
    return certo ? { dashy_id: String(certo.id), nome: certo.name || '', dono: certo.owner || null } : null;
  } catch (e) {
    if (e instanceof ErroDashy && e.status === 401) throw e;
    return null;
  }
}

const telefoneLegivel = (t) => String(t || '').replace(/^\+55(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3');

// Registra uma tabulação no Dashy: atividade de ligação + próxima ação (tarefa).
async function enviarUm(ctx, rest, con, r, origem) {
  const tentativas = (r.tentativas || 0) + 1;
  await atualizarRegistro(ctx, r.id, { status: 'enviando' });
  try {
    const lead = await acharLead(ctx, rest, r.usuario_id, r.telefone);
    if (!lead) {
      const msg = `Nenhum lead com o telefone ${telefoneLegivel(r.telefone)} no Dashy (procurado na leitura e direto no Dashy).`;
      await atualizarRegistro(ctx, r.id, { status: 'erro', erro_codigo: 'sem_lead', ultimo_erro: msg, tentativas, origem_envio: origem });
      return 'erro';
    }
    const a = ATIVIDADES[r.tabulacao] || ATIVIDADES.conversou;
    const autor = con.dashy_nome || con.email || 'Discadora Life';
    const atividadeId = uuidDe(`discadora:${r.chamada_id}:atividade`);
    const tarefaId = uuidDe(`discadora:${r.chamada_id}:tarefa`);
    await rest.inserirSemDuplicar('lead_timeline', {
      id: atividadeId, lead_id: lead.dashy_id, at_ms: Date.parse(r.tabulado_em), author: autor,
      description: descricaoAtividade(r), title: a.titulo, kind: 'call', created_by: con.dashy_usuario_id,
    });
    await atualizarRegistro(ctx, r.id, {
      status: 'importado', dashy_lead_id: lead.dashy_id, dashy_lead_nome: lead.nome || null, dashy_atividade_id: atividadeId,
      erro_codigo: null, ultimo_erro: null, tentativas, origem_envio: origem,
    });
    const quando = quandoProximaAcao(r);
    try {
      await rest.inserirSemDuplicar('lead_tasks', {
        id: tarefaId, lead_id: lead.dashy_id, title: a.proxima, due_at_ms: quando, due_label: dataHoraBr(quando), done: false,
        assignee: lead.dono || autor, created_by: con.dashy_usuario_id, created_by_name: autor,
        done_at: null, done_by_name: null, done_reason: null, touch_point_id: null,
      });
    } catch (e) {
      if (e instanceof ErroDashy && e.status === 401) throw e;
      const msg = `Atividade registrada, mas a próxima ação (tarefa) falhou: ${traduzir(e).message}`;
      await atualizarRegistro(ctx, r.id, { status: 'erro', erro_codigo: 'tarefa', ultimo_erro: msg.slice(0, 500) });
      return 'erro';
    }
    // Conferência: a atividade aparece no Dashy?
    let confirmado = false;
    try {
      confirmado = ((await rest.ler(`lead_timeline?id=eq.${atividadeId}&select=id`)) || []).length > 0;
    } catch (e) {
      if (e instanceof ErroDashy && e.status === 401) throw e;
    }
    await atualizarRegistro(ctx, r.id, {
      status: confirmado ? 'ok' : 'importado', dashy_tarefa_id: tarefaId, enviado_em: new Date().toISOString(),
      ultimo_erro: confirmado ? null : 'Enviado ao Dashy; a conferência ainda não encontrou a atividade.',
    });
    return confirmado ? 'ok' : 'importado';
  } catch (e) {
    if (e instanceof ErroDashy && e.status === 401) {
      await atualizarRegistro(ctx, r.id, { status: 'aguardando' }).catch(() => {});
      throw e; // comSessao renova a sessão e continua
    }
    const erro = traduzir(e);
    await atualizarRegistro(ctx, r.id, {
      status: 'erro', erro_codigo: erro.extra?.codigo || 'erro', ultimo_erro: erro.message.slice(0, 500), tentativas, origem_envio: origem,
    }).catch(() => {});
    if (erro.extra?.codigo === 'dashy_reconectar') throw erro;
    return 'erro';
  }
}

// Envia a fila de um usuário (ou só os registros pedidos), um a um, até o tempo acabar.
export async function enviarFila(ctx, usuarioId, { origem = 'automatico', orcamentoMs = 40_000, ids = null } = {}) {
  const inicio = Date.now();
  const con = await lerConexao(ctx, usuarioId);
  if (!con || con.status === 'desconectado') throw new ErroHttp(409, 'Dashy não conectado. Conecte em Integrações.', { codigo: 'dashy_desconectado' });
  if (con.status === 'reconectar') throw new ErroHttp(409, con.ultimo_erro || 'Conecte o Dashy de novo em Integrações.', { codigo: 'dashy_reconectar' });
  if (!(await travar(ctx, usuarioId, Math.ceil(orcamentoMs / 1000) + 30))) {
    throw new ErroHttp(409, 'Já existe uma leitura ou envio do Dashy em andamento para este usuário. Tente de novo em 1 minuto.', { codigo: 'dashy_ocupado' });
  }
  const contagem = { ok: 0, importado: 0, erro: 0 };
  const feitos = new Set();
  let restantes = 0;
  try {
    const filtro = ids
      ? `id=in.(${ids.join(',')})&status=neq.ok`
      : `or=(status.eq.aguardando,and(status.eq.erro,tentativas.lt.${MAX_TENTATIVAS_AUTOMATICAS}))`;
    const fila = await ctx.sb.ler('dashy_registros', `usuario_id=eq.${usuarioId}&${filtro}&select=*&order=tabulado_em.asc&limit=300`);
    if (fila.length) {
      await comSessao(ctx, usuarioId, async (rest) => {
        for (const r of fila) {
          if (feitos.has(r.id)) continue;
          if (Date.now() - inicio > orcamentoMs) break;
          const resultado = await enviarUm(ctx, rest, con, r, origem);
          feitos.add(r.id);
          contagem[resultado] += 1;
        }
      }, { origem });
    }
    restantes = fila.length - feitos.size;
  } catch (e) {
    const erro = traduzir(e);
    if (erro.extra?.codigo !== 'dashy_reconectar') await evento(ctx, usuarioId, 'envio', 'erro', `Envio interrompido: ${erro.message}`, { origem });
    throw erro;
  } finally {
    await destravar(ctx, usuarioId);
    const enviados = contagem.ok + contagem.importado;
    if (enviados + contagem.erro > 0) {
      await atualizarConexao(ctx, usuarioId, { ultimo_envio_em: new Date().toISOString() }).catch(() => {});
      const titulo = origem === 'automatico' ? 'Envio automático' : 'Envio forçado';
      await evento(ctx, usuarioId, 'envio', contagem.erro ? (enviados ? 'info' : 'erro') : 'ok',
        `${titulo}: ${enviados} registro(s) no Dashy${contagem.erro ? `, ${contagem.erro} com erro (veja a Esteira)` : ''}.`,
        { origem, quantidade: enviados, duracao_ms: Date.now() - inicio });
    }
  }
  return { ...contagem, restantes };
}

// ---------------- Agendador (pg_cron + pg_net a cada 3 min, 07h-22h) ----------------

export async function agenda(ctx, req) {
  if (!conferirSegredoAgenda(req.headers['x-agenda-dashy'], ctx.cfg.chaveCripto)) {
    throw new ErroHttp(401, 'Assinatura do agendador inválida.');
  }
  const inicio = Date.now();
  const ORCAMENTO = 48_000;
  const resta = () => ORCAMENTO - (Date.now() - inicio);
  const hora = new Date().getHours(); // fuso de Brasília (ambiente.js)
  const resumo = { hora, leituras: 0, enviados: 0, erros: 0, usuarios: 0 };
  const conectados = await ctx.sb.ler('dashy_conexoes', 'status=eq.conectado&select=usuario_id,ultima_leitura_em,leitura_iniciada_em,trava_ate,ultimo_envio_em');
  const livres = conectados.filter((c) => !c.trava_ate || Date.parse(c.trava_ate) < Date.now());
  const antiga = (c) => c.leitura_iniciada_em || !c.ultima_leitura_em || Date.now() - Date.parse(c.ultima_leitura_em) > LEITURA_ANTIGA_MS;

  // 1) Das 20h às 22h: registra a fila no Dashy, um registro por vez, até 3 usuários em paralelo.
  if (hora >= 20 && hora < 22 && livres.length) {
    const pendentes = await ctx.sb.ler('dashy_registros',
      `usuario_id=in.(${livres.map((c) => c.usuario_id).join(',')})&or=(status.eq.aguardando,and(status.eq.erro,tentativas.lt.${MAX_TENTATIVAS_AUTOMATICAS}))&select=usuario_id&limit=2000`);
    // Quem foi atendido há mais tempo vai primeiro (ninguém fica esperando atrás de uma fila grande).
    const fila = [...new Set(pendentes.map((p) => p.usuario_id))].map((id) => livres.find((c) => c.usuario_id === id))
      .sort((a, b) => (Date.parse(a.ultimo_envio_em) || 0) - (Date.parse(b.ultimo_envio_em) || 0));
    const vez = fila.slice(0, 3);
    await Promise.all(vez.map(async (c) => {
      try {
        // Leitura em dia antes de enviar (para achar os leads pelo telefone).
        if (antiga(c)) {
          const r = await lerLeads(ctx, c.usuario_id, { origem: 'automatico', orcamentoMs: Math.min(20_000, resta() - 10_000) });
          resumo.leituras += r.concluida ? 1 : 0;
          if (!r.concluida) return;
        }
        if (resta() < 8_000) return;
        const r = await enviarFila(ctx, c.usuario_id, { origem: 'automatico', orcamentoMs: resta() - 6_000 });
        resumo.enviados += r.ok + r.importado;
        resumo.erros += r.erro;
        resumo.usuarios += 1;
      } catch (e) {
        resumo.erros += 1; // já registrado no log do usuário
      }
    }));
    if (fila.length) return resumo;
  }

  // 2) Leituras em segundo plano: quem está sem leitura há mais de 3 h.
  const atrasados = livres.filter(antiga)
    .sort((a, b) => (Date.parse(a.ultima_leitura_em) || 0) - (Date.parse(b.ultima_leitura_em) || 0));
  for (const c of atrasados.slice(0, 3)) {
    if (resta() < 12_000) break;
    try {
      const r = await lerLeads(ctx, c.usuario_id, { origem: 'automatico', orcamentoMs: resta() - 10_000 });
      if (r.concluida) resumo.leituras += 1;
    } catch {
      resumo.erros += 1;
    }
  }
  return resumo;
}

// Dono de um registro (o administrador pode forçar o envio de qualquer um).
export async function registroPermitido(ctx, perfil, registroId) {
  const r = await ctx.sb.lerUm('dashy_registros', `id=eq.${registroId}&select=id,usuario_id,status`);
  if (!r || (r.usuario_id !== perfil.id && perfil.papel !== 'admin')) throw new ErroHttp(404, 'Registro não encontrado.');
  return r;
}

export { prepararAgenda };
