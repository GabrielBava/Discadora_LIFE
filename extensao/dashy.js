// Discadora LIFE — integração com o Dashy CRM (roda dentro da aba do Dashy, onde o
// usuário já está logado). Só age quando o painel da Discadora pede, pela conexão
// "discadora-dashy":
//  - criarAtividade: procura o lead, abre a aba Atividade e registra a atividade (título do
//    evento, detalhes, canal) com a próxima ação (título, data e hora) — usada em Não atendeu,
//    Atendeu, Agendou, Descartado e WhatsApp;
//  - criarTarefa (versões anteriores): procura o lead na barra de pesquisa, abre Atividade → Adicionar tarefa,
//    preenche o título, escolhe o dia e o horário e clica em Adicionar;
//  - criarNota: procura o lead, abre Atividade e registra uma nota (título + texto), usada
//    em Atendeu, Agendou, Descartou e no WhatsApp enviado;
//  - lerPipeline: clica em "Carregar mais" até aparecerem todos os leads e lê, de cada card,
//    nome, telefone, origem (linha "●") e etapa (título da coluna). Só abre o lead quando o
//    telefone não está no card.
// Os caminhos (XPath) vieram das telas do Dashy. Quando um caminho muda (por exemplo, a
// lista de atividades de outro lead tem outro tamanho), há uma segunda forma de achar o
// mesmo elemento.

(() => {
  if (window.__discadoraDashy) return;
  window.__discadoraDashy = true;

  const XP = {
    busca: '/html/body/div/div/div[2]/header/div[1]/div/input',
    gaveta: '/html/body/div[3]',
    atividade: '/html/body/div[3]/div/div/div[2]/div[1]/div[1]/button[2]',
    adicionarTarefa: '/html/body/div[3]/div/div/div[2]/div[2]/main/div[7]/div/button',
    tituloTarefa: '/html/body/div[3]/div/div/div[2]/div[2]/main/div[7]/div/div[20]/input',
    dataHora: '/html/body/div[3]/div/div/div[2]/div[2]/main/div[7]/div/div[20]/button',
    calendarioNav: '/html/body/div[4]/div/div/div/nav',
    horarios: {
      '12:00': '/html/body/div[4]/div/div/div[3]/button[9]',
      '15:00': '/html/body/div[4]/div/div/div[3]/button[15]',
      '18:00': '/html/body/div[4]/div/div/div[3]/button[21]',
    },
    adicionar: '/html/body/div[3]/div/div/div[2]/div[2]/main/div[7]/div/div[20]/div[2]/button[2]',
    dados: '/html/body/div[3]/div/div/div[1]/div[1]/div[4]/span[3]',
    // Formulário de atividade (aba Atividade = primeira aba da ficha)
    abaRegistro: '/html/body/div[3]/div/div/div[2]/div[1]/div[1]/button[1]',
    formAtividade: '/html/body/div[3]/div/div/div[2]/div[2]/main/div[3]/form',
    popoverData: '/html/body/div[4]/div/div',
    nome: '/html/body/div[3]/div/div/div[1]/div[1]/div[2]/h2',
    telefone: '/html/body/div[3]/div/div/div[1]/div[1]/div[3]/button/span',
    origem: '/html/body/div[3]/div/div/div[2]/div[2]/main/div[9]/dl/div[4]/dd/span',
    etapa: '/html/body/div[3]/div/div/div[2]/div[2]/main/div[9]/dl/div[9]/dd',
  };
  const MESES = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

  class ErroPasso extends Error {
    constructor(passo, mensagem) { super(mensagem); this.passo = passo; }
  }

  // ---------- Utilitários ----------

  const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
  const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const digitos = (s) => String(s || '').replace(/\D/g, '');
  const dois = (n) => String(n).padStart(2, '0');

  function porXPath(xpath, contexto = document) {
    try {
      return document.evaluate(xpath, contexto, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
    } catch {
      return null;
    }
  }

  function visivel(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
  }
  const seVisivel = (el) => (visivel(el) ? el : null);

  async function esperar(fn, ms = 6000, passo = 100) {
    const fim = Date.now() + ms;
    for (;;) {
      const r = fn();
      if (r) return r;
      if (Date.now() >= fim) return null;
      await pausa(passo);
    }
  }

  // Clique completo: abas e menus de muitos sites reagem ao "apertar" do mouse, não só ao clique
  function clicar(el) {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    const r = el.getBoundingClientRect();
    const base = {
      bubbles: true, cancelable: true, composed: true, view: window, button: 0,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
    };
    const ponteiro = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...ponteiro, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
    el.focus?.({ preventScroll: true });
    el.dispatchEvent(new PointerEvent('pointerup', { ...ponteiro, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
    el.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
  }

  // Preenche de um jeito que React/Vue percebem
  function digitar(campo, texto) {
    campo.focus();
    const proto = campo instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(campo, texto);
    campo.dispatchEvent(new Event('input', { bubbles: true }));
    campo.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function tecla(key, alvo = document.activeElement || document.body) {
    for (const tipo of ['keydown', 'keyup']) {
      alvo.dispatchEvent(new KeyboardEvent(tipo, { key, code: key, bubbles: true, cancelable: true }));
    }
  }

  function botaoPorTexto(raiz, re) {
    if (!raiz) return null;
    return [...raiz.querySelectorAll('button, [role=button], [role=tab]')].find((b) => visivel(b) && re.test(b.textContent.trim())) || null;
  }

  // ---------- Gaveta do lead ----------

  const gavetaAberta = () => seVisivel(porXPath(XP.nome));

  async function fecharGaveta() {
    for (let i = 0; i < 3 && gavetaAberta(); i++) {
      tecla('Escape');
      if (await esperar(() => !gavetaAberta(), 1500)) return true;
    }
    if (!gavetaAberta()) return true;
    const raiz = porXPath(XP.gaveta);
    const fechar = raiz && [...raiz.querySelectorAll('button')].find((b) =>
      /fechar|close/i.test(`${b.getAttribute('aria-label') || ''} ${b.title || ''} ${b.textContent}`));
    if (fechar) {
      clicar(fechar);
      await esperar(() => !gavetaAberta(), 2000);
    }
    return !gavetaAberta();
  }

  // Campo da lista de dados (Origem, Etapa): pelo rótulo; se não achar, pelo XPath
  function campo(rotulo, xpath) {
    const raiz = porXPath(XP.gaveta) || document;
    const dt = [...raiz.querySelectorAll('dt')].find((d) => semAcento(d.textContent) === semAcento(rotulo));
    const dd = dt ? (dt.nextElementSibling || dt.parentElement.querySelector('dd')) : porXPath(xpath);
    return dd ? dd.textContent.trim() : '';
  }

  // ---------- Busca ----------

  function confere(lead) {
    const h = gavetaAberta();
    if (!h) return false;
    const nome = semAcento(h.textContent);
    const alvo = semAcento(lead.nome);
    const fone = digitos(porXPath(XP.telefone)?.textContent);
    const fim = digitos(lead.numero).slice(-8);
    return Boolean((alvo && nome && (nome === alvo || nome.includes(alvo) || alvo.includes(nome))) || (fim && fone.endsWith(fim)));
  }

  // Elementos visíveis com o nome (ou o telefone) do lead, do mais específico para o mais geral
  function candidatos(lead, busca) {
    const alvo = semAcento(lead.nome);
    const fim = digitos(lead.numero).slice(-8);
    const gaveta = porXPath(XP.gaveta);
    const vistos = new Set();
    const lista = [];
    for (const el of document.body.querySelectorAll('*')) {
      if (el === busca || el.contains(busca) || /^(SCRIPT|STYLE|INPUT|TEXTAREA|SVG|PATH)$/i.test(el.tagName)) continue;
      if (gaveta && gaveta.contains(el)) continue;
      if (el.children.length > 8) continue;
      const texto = el.textContent || '';
      if (!texto || texto.length > 300) continue;
      const casa = (alvo && semAcento(texto).includes(alvo)) || (fim.length >= 8 && digitos(texto).includes(fim));
      if (!casa || !visivel(el)) continue;
      const clicavel = el.closest('a, button, [role=option], [role=button], [role=link], [role=menuitem], li, [cmdk-item], tr') || el;
      if (vistos.has(clicavel)) continue;
      vistos.add(clicavel);
      lista.push(clicavel);
    }
    const especificos = lista.filter((a) => !lista.some((b) => b !== a && a.contains(b)));
    const peso = (el) => (el.closest('[role=listbox], [role=option], [cmdk-list], [role=menu], [role=dialog]') ? 2 : 0);
    return especificos.sort((a, b) => peso(b) - peso(a));
  }

  async function abrirPelaBusca(lead) {
    await fecharGaveta();
    const barras = [
      seVisivel(porXPath(XP.busca)) || seVisivel(document.querySelector('header input')),
      [...document.querySelectorAll('main input')].find((i) => visivel(i) && /buscar lead/i.test(i.placeholder || '')),
    ].filter(Boolean);
    if (!barras.length) throw new ErroPasso('busca', 'Não achei a barra de pesquisa do Dashy. Deixe aberta a tela do pipeline.');

    const termos = [...new Set([lead.nome, lead.telefone, digitos(lead.numero).slice(-8)].filter(Boolean))];
    for (const busca of barras) {
      for (const termo of termos) {
        digitar(busca, '');
        await pausa(150);
        digitar(busca, termo);
        const tentados = new Set();
        const fim = Date.now() + 5000;
        while (Date.now() < fim) {
          for (const alvo of candidatos(lead, busca).filter((c) => !tentados.has(c)).slice(0, 3)) {
            tentados.add(alvo);
            clicar(alvo);
            if (await esperar(() => confere(lead), 2500)) return busca;
            if (gavetaAberta()) await fecharGaveta(); // abriu outro lead
          }
          await pausa(250);
        }
      }
      digitar(busca, '');
    }
    throw new ErroPasso('busca', `Não encontrei "${lead.nome}" na busca do Dashy.`);
  }

  // ---------- Calendário ----------

  function mesExibido(popover) {
    const texto = semAcento(popover.textContent);
    for (let m = 0; m < 12; m++) {
      const achou = texto.match(new RegExp(`(?:${MESES[m]}|${MONTHS[m]})(?: de)? (\\d{4})`));
      if (achou) return { mes: m + 1, ano: Number(achou[1]) };
    }
    return null;
  }

  const foraDoMes = (b) => {
    const el = b.closest('td, [role=gridcell]') || b;
    return [b, el].some((x) => x.hasAttribute('data-outside') || x.getAttribute('aria-disabled') === 'true' || x.disabled ||
      /outside/i.test(x.className && x.className.baseVal !== undefined ? x.className.baseVal : x.className || ''));
  };

  function acharDia(popover, alvo) {
    const iso = `${alvo.ano}-${dois(alvo.mes)}-${dois(alvo.dia)}`;
    const br = `${dois(alvo.dia)}/${dois(alvo.mes)}/${alvo.ano}`;
    const porData = [...popover.querySelectorAll(`[data-day="${iso}"], [data-day="${br}"]`)].find((el) => !foraDoMes(el));
    if (porData) return porData.matches('button') ? porData : (porData.querySelector('button') || porData);

    const botoes = [...popover.querySelectorAll('button, [role=gridcell]')].filter(visivel);
    const rotulo = semAcento(`${alvo.dia} de ${MESES[alvo.mes - 1]}`);
    const porRotulo = botoes.find((b) => {
      const r = semAcento(b.getAttribute('aria-label') || '');
      return r.includes(rotulo) || r.includes(`${MONTHS[alvo.mes - 1]} ${alvo.dia}`);
    });
    if (porRotulo) return porRotulo;

    const exibido = mesExibido(popover);
    if (exibido && (exibido.mes !== alvo.mes || exibido.ano !== alvo.ano)) return null; // outro mês na tela
    return botoes.find((b) => b.textContent.trim() === String(alvo.dia) && !foraDoMes(b)) || null;
  }

  async function escolherDia(popover, alvo) {
    for (let tentativa = 0; tentativa < 3; tentativa++) {
      const dia = acharDia(popover, alvo);
      if (dia) {
        clicar(dia);
        await pausa(250);
        return true;
      }
      const nav = porXPath(XP.calendarioNav) || popover.querySelector('nav');
      const setas = nav ? [...nav.querySelectorAll('button')] : [];
      const proximo = setas.find((b) => /pr[oó]x|next|seguinte|avan/i.test(`${b.getAttribute('aria-label') || ''} ${b.title || ''}`)) || setas.at(-1);
      if (!proximo) break;
      clicar(proximo);
      await pausa(300);
    }
    return false;
  }

  // ---------- Criar a tarefa ----------

  async function criarTarefa({ lead, titulo, quando }) {
    const busca = await abrirPelaBusca(lead);
    const gaveta = () => porXPath(XP.gaveta);

    // 1) Atividade
    const aba = await esperar(() => seVisivel(porXPath(XP.atividade)) || botaoPorTexto(gaveta(), /^atividades?$/i), 4000);
    if (!aba) throw new ErroPasso('atividade', 'Não achei a aba "Atividade" do lead no Dashy.');
    clicar(aba);

    // 2) Adicionar tarefa
    const add = await esperar(() => seVisivel(porXPath(XP.adicionarTarefa)) || botaoPorTexto(gaveta(), /adicionar tarefa|nova tarefa/i), 4000);
    if (!add) throw new ErroPasso('adicionar tarefa', 'Não achei o botão "Adicionar tarefa".');
    const entradasAntes = new Set(document.querySelectorAll('input'));
    clicar(add);

    // 3) Título (o XPath usa a posição na lista de atividades, que muda de lead para lead)
    const campoTitulo = await esperar(() =>
      seVisivel(porXPath(XP.tituloTarefa)) ||
      [...document.querySelectorAll('input')].find((i) => !entradasAntes.has(i) && visivel(i) && i.type !== 'hidden'), 4000);
    if (!campoTitulo) throw new ErroPasso('título', 'O campo de título da tarefa não apareceu.');
    digitar(campoTitulo, titulo);
    const formulario = campoTitulo.parentElement;

    // 4) Data e hora
    const botaoData = porXPath('./button', formulario) || formulario.querySelector('button');
    if (!botaoData) throw new ErroPasso('data e hora', 'Não achei o botão de data e hora da tarefa.');
    clicar(botaoData);

    // 5) Calendário: dia seguinte
    const nav = await esperar(() => seVisivel(porXPath(XP.calendarioNav)), 4000);
    if (!nav) throw new ErroPasso('calendário', 'O calendário não abriu.');
    const popover = porXPath('/html/body/div[4]') || nav.parentElement;
    if (!(await escolherDia(popover, quando))) {
      throw new ErroPasso('calendário', `Não consegui escolher o dia ${dois(quando.dia)}/${dois(quando.mes)} no calendário.`);
    }

    // 6) Horário
    const hora = botaoPorTexto(popover, new RegExp(`^${quando.hora}$`)) || seVisivel(porXPath(XP.horarios[quando.hora]));
    if (!hora) throw new ErroPasso('horário', `Não achei o horário ${quando.hora}.`);
    clicar(hora);
    await pausa(400);
    if (seVisivel(porXPath(XP.calendarioNav))) {
      clicar(campoTitulo); // clicar fora fecha só o calendário
      if (!(await esperar(() => !seVisivel(porXPath(XP.calendarioNav)), 1500))) tecla('Escape');
    }

    // 7) Adicionar
    const adicionar = porXPath('./div[2]/button[2]', formulario) || seVisivel(porXPath(XP.adicionar)) || botaoPorTexto(formulario, /^(adicionar|salvar)$/i);
    if (!adicionar) throw new ErroPasso('adicionar', 'Não achei o botão "Adicionar" da tarefa.');
    clicar(adicionar);
    const confirmado = Boolean(await esperar(() => !campoTitulo.isConnected || !visivel(campoTitulo), 4000));

    await fecharGaveta();
    digitar(busca, '');
    return { ok: true, confirmado };
  }

  // ---------- Registrar uma atividade (com a próxima ação) ----------

  // atividade = { lead, titulo, detalhes, canal: 'ligacao' | 'whatsapp', proxima: { titulo, quando: { ano, mes, dia, hora } } }
  async function criarAtividade({ lead, titulo, detalhes, canal, proxima }) {
    const busca = await abrirPelaBusca(lead);
    const no = (caminho, base) => porXPath(caminho, base);

    // 1) Aba Atividade
    const aba = await esperar(() => seVisivel(porXPath(XP.abaRegistro)), 4000);
    if (!aba) throw new ErroPasso('atividade', 'Não achei a aba "Atividade" do lead no Dashy.');
    clicar(aba);
    const form = await esperar(() => seVisivel(porXPath(XP.formAtividade)), 4000);
    if (!form) throw new ErroPasso('atividade', 'O formulário de atividade não apareceu.');

    // 2) Canal (WhatsApp pelo XPath informado; ligação, se houver um botão com esse nome)
    const canais = [...(no('./div[2]', form)?.querySelectorAll('button') || [])].filter(visivel);
    const descricao = (b) => `${b.textContent} ${b.title || ''} ${b.getAttribute('aria-label') || ''}`;
    if (canal === 'whatsapp') {
      const whats = canais.find((b) => /whats/i.test(descricao(b))) || no('./div[2]/button[1]', form);
      if (!whats) throw new ErroPasso('canal', 'Não achei o botão do WhatsApp no formulário de atividade.');
      clicar(whats);
    } else {
      const ligacao = canais.find((b) => /liga[cç][aã]o|telefon|chamada/i.test(descricao(b)));
      if (ligacao) clicar(ligacao);
    }
    await pausa(200);

    // 3) Título do evento e detalhes
    const campoTitulo = no('./input', form);
    const campoDetalhes = no('./textarea', form);
    if (!campoTitulo) throw new ErroPasso('título', 'Não achei o campo de título da atividade.');
    digitar(campoTitulo, titulo);
    if (campoDetalhes) digitar(campoDetalhes, detalhes || '');

    // 4) Próxima ação: título, data e hora
    const campoProxima = no('./div[3]/input', form);
    const botaoData = no('./div[3]/button', form);
    if (!campoProxima || !botaoData) throw new ErroPasso('próxima ação', 'Não achei os campos da próxima ação.');
    digitar(campoProxima, proxima.titulo);
    clicar(botaoData);
    const nav = await esperar(() => seVisivel(porXPath(XP.calendarioNav)), 4000);
    if (!nav) throw new ErroPasso('calendário', 'O calendário da próxima ação não abriu.');
    const popover = porXPath('/html/body/div[4]') || nav.parentElement;
    const q = proxima.quando;
    if (!(await escolherDia(popover, q))) {
      throw new ErroPasso('calendário', `Não consegui escolher o dia ${dois(q.dia)}/${dois(q.mes)} no calendário.`);
    }
    const horas = porXPath(XP.popoverData) || popover;
    const hora = botaoPorTexto(horas, new RegExp(`^${q.hora}$`)) || botaoPorTexto(popover, new RegExp(`^${q.hora}$`));
    if (!hora) throw new ErroPasso('horário', `O Dashy não oferece o horário ${q.hora} para a próxima ação.`);
    clicar(hora);
    await pausa(400);
    if (seVisivel(porXPath(XP.calendarioNav))) {
      clicar(campoProxima); // clicar fora fecha só o calendário
      if (!(await esperar(() => !seVisivel(porXPath(XP.calendarioNav)), 1500))) tecla('Escape');
    }

    // 5) Registrar
    const registrar = no('./div[4]/button', form) || botaoPorTexto(form, /registrar|salvar/i);
    if (!registrar) throw new ErroPasso('registrar', 'Não achei o botão de registrar a atividade.');
    clicar(registrar);
    const confirmado = Boolean(await esperar(() => !form.isConnected || campoTitulo.value === '' ||
      semAcento(porXPath(XP.gaveta)?.textContent).includes(semAcento(titulo)), 4000));

    await fecharGaveta();
    digitar(busca, '');
    return { ok: true, confirmado };
  }

  // ---------- Criar uma nota (versão 1.7) ----------

  // Escreve num campo de texto comum ou num editor (contenteditable)
  function preencher(campo, texto) {
    if (campo instanceof HTMLInputElement || campo instanceof HTMLTextAreaElement) {
      digitar(campo, texto);
      return;
    }
    campo.focus();
    const sel = window.getSelection();
    sel.selectAllChildren(campo);
    if (!document.execCommand('insertText', false, texto)) {
      campo.textContent = texto;
      campo.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: texto }));
    }
  }

  const camposDeTexto = (raiz) => [...(raiz || document).querySelectorAll('textarea, [contenteditable="true"], [contenteditable=""]')].filter(visivel);

  // xp (opcional, das Configurações): { botao, titulo, campo, salvar } — XPaths da tela de nota
  async function criarNota({ lead, titulo, texto, xp = {} }) {
    const busca = await abrirPelaBusca(lead);
    const gaveta = () => porXPath(XP.gaveta);
    const porXp = (x) => (x ? seVisivel(porXPath(x)) : null);

    // 1) Atividade
    const aba = await esperar(() => seVisivel(porXPath(XP.atividade)) || botaoPorTexto(gaveta(), /^atividades?$/i), 4000);
    if (!aba) throw new ErroPasso('atividade', 'Não achei a aba "Atividade" do lead no Dashy.');
    clicar(aba);
    await pausa(300);

    // 2) Onde escrever: o campo informado, um campo de nota já aberto, ou o botão de nova nota
    const entradasAntes = new Set(document.querySelectorAll('input'));
    let campo = porXp(xp.campo) || camposDeTexto(gaveta()).find((c) => /nota|anota|coment|escrev|registr|observ/i.test(`${c.placeholder || ''} ${c.getAttribute('aria-label') || ''} ${c.dataset?.placeholder || ''}`));
    if (!campo) {
      // "Nota"/"Adicionar nota"; "atividade" só com verbo (a aba se chama "Atividade")
      const botao = porXp(xp.botao) ||
        botaoPorTexto(gaveta(), /^(\+\s*)?((adicionar|nova|registrar|criar)\s+)?(nota|anota[cç][aã]o)$/i) ||
        botaoPorTexto(gaveta(), /^(\+\s*)?(adicionar|nova|registrar|criar)\s+atividade$/i);
      if (!botao) throw new ErroPasso('nota', 'Não achei o botão de nova nota na aba Atividade. Informe os XPaths da nota em Configurações → Dashy CRM.');
      clicar(botao);
      campo = await esperar(() => porXp(xp.campo) || camposDeTexto(gaveta())[0], 4000);
    }
    if (!campo) throw new ErroPasso('nota', 'O campo de texto da nota não apareceu. Informe os XPaths da nota em Configurações → Dashy CRM.');

    // 3) Título (se a nota tiver campo próprio) e texto
    const bloco = campo.closest('form') || campo.parentElement;
    const campoTitulo = porXp(xp.titulo) ||
      [...(bloco.parentElement || bloco).querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio])')]
        .find((i) => visivel(i) && !entradasAntes.has(i));
    if (campoTitulo) {
      digitar(campoTitulo, titulo);
      preencher(campo, texto);
    } else {
      preencher(campo, `${titulo}\n\n${texto}`);
    }

    // 4) Salvar
    const salvar = porXp(xp.salvar) ||
      botaoPorTexto(bloco, /^(salvar|adicionar|registrar|publicar|enviar|criar)(\s+nota)?$/i) ||
      botaoPorTexto(bloco.parentElement, /^(salvar|adicionar|registrar|publicar|enviar|criar)(\s+nota)?$/i);
    if (!salvar) throw new ErroPasso('salvar nota', 'Não achei o botão de salvar a nota. Informe os XPaths da nota em Configurações → Dashy CRM.');
    clicar(salvar);
    const primeiraLinha = String(texto || titulo).split('\n')[0].slice(0, 40);
    const confirmado = Boolean(await esperar(() => !campo.isConnected || !visivel(campo) ||
      (('value' in campo ? campo.value : campo.textContent) === '' && semAcento(gaveta()?.textContent).includes(semAcento(primeiraLinha))), 4000));

    await fecharGaveta();
    digitar(busca, '');
    return { ok: true, confirmado };
  }

  // ---------- Ler o pipeline ----------

  const area = () => porXPath('/html/body/div/div/div[2]') || document.body;
  const ehCard = (el) => el.matches('[aria-roledescription="draggable"], [aria-roledescription="sortable"], [draggable="true"], [data-rbd-draggable-id]');

  // Cards do quadro (cada lead é um card arrastável). Com seletor configurado, usa ele.
  function cardsDoPipeline(seletor) {
    const raiz = area();
    const lista = seletor
      ? (() => { try { return [...raiz.querySelectorAll(seletor)]; } catch { return []; } })()
      : [...raiz.querySelectorAll('[aria-roledescription="draggable"], [aria-roledescription="sortable"], [draggable="true"], [data-rbd-draggable-id]')];
    return lista.filter((el) => !el.closest('header') && !porXPath(XP.gaveta)?.contains(el));
  }

  // "Carregar mais (50 de 55)": clica até a coluna mostrar todos os leads
  // Devolve quantos botões não responderam (aí a leitura fica parcial nessa coluna)
  async function carregarTudo(cancelado) {
    const travados = new Set();
    for (let rodada = 0; rodada < 80 && !cancelado(); rodada++) {
      const botoes = [...document.querySelectorAll('[data-testid="column-load-more"], button')]
        .filter((b, i, todos) => todos.indexOf(b) === i && !travados.has(b) && visivel(b) && /carregar mais/i.test(b.textContent));
      if (!botoes.length) break;
      for (const b of botoes) {
        const antes = b.textContent;
        clicar(b);
        const mudou = await esperar(() => !b.isConnected || b.textContent !== antes, 6000);
        if (!mudou) travados.add(b); // não carregou: não insiste nesse botão
      }
      await pausa(300);
    }
    return travados.size;
  }

  // Etapa = título da coluna onde o card está
  function etapaDoCard(card) {
    let no = card.parentElement;
    for (let i = 0; i < 5 && no; i++, no = no.parentElement) {
      const cabecalho = no.firstElementChild;
      if (!cabecalho || ehCard(cabecalho) || cabecalho.querySelector('[aria-roledescription], [draggable="true"]')) continue;
      const titulo = cabecalho.querySelector('[class*="uppercase"]');
      if (titulo && titulo.textContent.trim()) return titulo.textContent.trim();
    }
    return '';
  }

  // Dados do próprio card: nome, telefone (atributo "telefone:" dos dados), origem (linha "●")
  function lerDoCard(card) {
    const nome = (card.querySelector('.text-sm.font-medium') || card.querySelector('.truncate'))?.textContent.trim() || '';
    let telefone = '';
    for (const el of card.querySelectorAll('[title]')) {
      const achou = el.getAttribute('title').match(/(?:^|·)\s*telefone:\s*([^·]+)/i);
      if (achou) { telefone = achou[1].trim(); break; }
    }
    const linhaOrigem = [...card.querySelectorAll('span, div')].find((el) => /^●\s*/.test(el.textContent.trim()) && el.children.length === 0);
    const origem = linhaOrigem ? linhaOrigem.textContent.trim().replace(/^●\s*/, '') : '';
    return { nome, telefone, origem, etapa: etapaDoCard(card) };
  }

  // Quando o card não traz o telefone: abre o lead e lê pelos XPaths da gaveta
  async function lerPelaGaveta(card) {
    clicar(card);
    const titulo = await esperar(() => {
      const h = gavetaAberta();
      return h && h.textContent.trim() ? h : null;
    }, 4000);
    if (!titulo) return null;
    await esperar(() => digitos(porXPath(XP.telefone)?.textContent).length >= 8, 1500);
    if (!campo('Etapa', XP.etapa)) {
      const dados = seVisivel(porXPath(XP.dados));
      if (dados) {
        clicar(dados);
        await esperar(() => campo('Etapa', XP.etapa), 2000);
      }
    }
    const lido = {
      nome: titulo.textContent.trim(),
      telefone: porXPath(XP.telefone)?.textContent.trim() || '',
      origem: campo('Origem', XP.origem),
      etapa: campo('Etapa', XP.etapa),
    };
    await fecharGaveta();
    return lido;
  }

  async function lerPipeline({ seletorCard }, porta, cancelado) {
    await fecharGaveta();
    porta.postMessage({ tipo: 'progresso', texto: 'Carregando todos os leads do quadro…' });
    const naoCarregou = await carregarTudo(cancelado);

    const cards = cardsDoPipeline(seletorCard);
    if (!cards.length) {
      throw new ErroPasso('pipeline', 'Não encontrei os cards do pipeline. Abra a tela do pipeline do Dashy (ou informe o seletor dos cards em Configurações).');
    }
    const leads = [];
    for (const card of cards) {
      if (cancelado()) break;
      let lead = lerDoCard(card);
      if (digitos(lead.telefone).length < 8 && card.isConnected) {
        const daGaveta = await lerPelaGaveta(card);
        if (daGaveta) lead = { ...daGaveta, nome: daGaveta.nome || lead.nome, etapa: lead.etapa || daGaveta.etapa, origem: lead.origem || daGaveta.origem };
      }
      leads.push(lead);
      if (leads.length % 10 === 0) porta.postMessage({ tipo: 'progresso', texto: `Lendo os leads do Dashy… ${leads.length} de ${cards.length}` });
    }
    // Um por telefone (o mesmo lead pode aparecer em mais de um lugar)
    const porFone = new Map();
    for (const l of leads) porFone.set(digitos(l.telefone) || `sem-fone-${porFone.size}`, l);
    return { leads: [...porFone.values()], parcial: cancelado() || naoCarregou > 0, lidos: leads.length };
  }

  // ---------- Conversa com o painel ----------

  // Uma ação por vez na tela (o painel e a ponte com a Planilha Google podem pedir juntos)
  let fila = Promise.resolve();

  chrome.runtime.onConnect.addListener((porta) => {
    if (porta.name !== 'discadora-dashy') return;
    let cancelado = false;
    porta.onMessage.addListener((msg) => {
      if (msg.tipo === 'cancelar') { cancelado = true; return; }
      if (!['criarAtividade', 'criarTarefa', 'criarNota', 'lerPipeline'].includes(msg.tipo)) return;
      fila = fila.then(async () => {
        try {
          const resultado = msg.tipo === 'criarAtividade' ? await criarAtividade(msg)
            : msg.tipo === 'criarTarefa' ? await criarTarefa(msg)
            : msg.tipo === 'criarNota' ? await criarNota(msg)
              : { ok: true, ...(await lerPipeline(msg, porta, () => cancelado)) };
          porta.postMessage({ tipo: 'fim', ...resultado });
        } catch (erro) {
          try { porta.postMessage({ tipo: 'fim', ok: false, passo: erro.passo || '', erro: erro.message }); } catch { /* painel fechado */ }
        }
      });
    });
  });
})();
