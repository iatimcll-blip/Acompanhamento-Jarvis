/* Botão OFS (painel Abertos OFS), pedido do usuário em 2026-12-30: a atualização roda neste navegador, com a
   sessão do Oracle Field Service já aberta nele. Numa aba de fundo, Console de Alocação, data de hoje:
     1. Ambiente Alloha › Arvore de Alocação Alloha › R3 › Ações › Exportar
     2. GIGA+ NACIONAL › Ações › Exportar
   O arquivo é lido da memória da página e entregue ao painel; nada é salvo em Downloads.
   Botão Prod. OFS (painel Produtividade OFS), 2026-12-30: os mesmos passos, um dia de cada vez, para os dias que o
   painel pedir. O OFS guarda a última data vista; por isso toda atualização escolhe a data na barra superior e, depois
   do Prod. OFS, a data volta para hoje.
   Se o OFS pedir login, a aba vem para a frente e a própria pessoa entra; a extensão nunca digita usuário nem senha.
   No menu Ações existe também "Desativar Rota": só é clicado o item cujo texto é exatamente "Exportar". */
const OFS_URL = 'https://alloha.fs.ocs.oraclecloud.com/';
const OFS_BASES = [
  { nome: 'R3', caminho: ['Ambiente Alloha', 'Arvore de Alocação Alloha', 'R3'] },
  { nome: 'GIGA+ NACIONAL', caminho: ['GIGA+ NACIONAL'] },
];
const OFS_LOGIN_MIN = 5, OFS_BASE_MIN = 5;
const OFS_DIAS_MAX = 100;
const ofsHoje = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
let ofsRodando = false;

chrome.runtime.onConnect.addListener(porta => {
  if (porta.name !== 'jarvis-ofs') return;
  const origem = (porta.sender && porta.sender.url) || '';
  if (!origem.startsWith(JARVIS)) { porta.disconnect(); return; }
  const ctl = { parar: false };
  porta.onDisconnect.addListener(() => { ctl.parar = true; });
  porta.onMessage.addListener(async m => {
    if (!m || m.tipo !== 'ofs') return;
    const enviar = x => { try { porta.postMessage(x); } catch (_) {} };
    if (ofsRodando) { enviar({ tipo: 'ofs-erro', msg: 'Já existe uma atualização pelo OFS em andamento neste navegador.' }); return; }
    let dias = null;
    if (m.dias) {
      dias = m.dias.map(String);
      if (!dias.length || dias.length > OFS_DIAS_MAX || dias.some(d => !/^\d{4}-\d{2}-\d{2}$/.test(d) || d >= ofsHoje())) { enviar({ tipo: 'ofs-erro', msg: 'O período pedido não é válido.' }); return; }
    }
    ofsRodando = true;
    /* o navegador encerra o serviço da extensão quando o acha ocioso: uma chamada a cada 20 s evita isso */
    const acordado = setInterval(() => { chrome.runtime.getPlatformInfo().catch(() => {}); }, 20000);
    try { await ofsRodar(enviar, ctl, porta.sender.tab, dias); }
    catch (e) { enviar({ tipo: 'ofs-erro', msg: String((e && e.message) || e) }); }
    finally { clearInterval(acordado); ofsRodando = false; }
  });
});

const ofsDorme = ms => new Promise(r => setTimeout(r, ms));
const ofsNaAba = (tabId, func, args) => chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func, args: args || [] }).then(r => (r[0] ? r[0].result : null));

async function ofsRodar(enviar, ctl, abaPainel, dias) {
  enviar({ tipo: 'ofs-passo', passo: 1, txt: 'Abrindo o OFS' });
  /* aba que sobrou de uma atualização interrompida: só a que tem a marca da rotina de exportação */
  for (const a of await chrome.tabs.query({ url: OFS_URL + '*' }).catch(() => []))
    if (await ofsNaAba(a.id, () => !!window.__jofs).catch(() => false)) await chrome.tabs.remove(a.id).catch(() => {});
  const aba = await chrome.tabs.create({ url: 'about:blank', active: false });
  const tabId = aba.id;
  let fechada = false;
  const aoFechar = id => { if (id === tabId) fechada = true; };
  /* aba de fundo não desenha, e as telas do OFS que esperam o desenho ficariam paradas: só enquanto esta
     atualização roda, ofs-ativa.js entra na página do OFS antes do código dela */
  const ATIVA = 'jarvis-ofs-ativa';
  const tirarAtiva = () => chrome.scripting.unregisterContentScripts({ ids: [ATIVA] }).catch(() => {});
  await tirarAtiva();
  await chrome.scripting.registerContentScripts([{ id: ATIVA, matches: [OFS_URL + '*'], js: ['ofs-ativa.js'], runAt: 'document_start', world: 'MAIN', persistAcrossSessions: false }]);
  chrome.tabs.onRemoved.addListener(aoFechar);
  const conferir = () => {
    if (fechada) throw new Error('A aba do OFS foi fechada antes de terminar.');
    if (ctl.parar) throw new Error('O painel foi fechado ou recarregado durante a atualização.');
  };
  /* se o OFS não andar escondido, a aba vem para a frente e depois a do painel volta */
  let naFrente = false;
  const mostrar = async () => {
    naFrente = true;
    const a = await chrome.tabs.update(tabId, { active: true });
    try { await chrome.windows.update(a.windowId, { focused: true }); } catch (_) {}
  };
  const voltar = async () => {
    if (!naFrente) return;
    naFrente = false;
    if (abaPainel) { try { await chrome.tabs.update(abaPainel.id, { active: true }); } catch (_) {} }
  };
  let voltouData = !dias;
  const dataHoje = async () => {
    if (voltouData || fechada) return;
    voltouData = true;
    try {
      await ofsNaAba(tabId, ofsExportar, [null, ofsHoje(), true]);
      for (let i = 0; i < 90 && !fechada; i++) { await ofsDorme(700); const s = await ofsNaAba(tabId, ofsAndamento); if (!s || s.fim || s.erro) break; }
    } catch (_) {}
  };
  try {
    await chrome.tabs.update(tabId, { url: OFS_URL });
    /* 1. Console aberto? */
    const t0 = Date.now();
    let foraDesde = 0, pediuLogin = 0;
    for (;;) {
      await ofsDorme(1000); conferir();
      let onde = null;
      try { onde = await ofsNaAba(tabId, ofsOnde); } catch (_) { onde = 'fora'; } /* outra origem (Microsoft): sem acesso, de propósito */
      if (onde === 'ok') break;
      if (onde === 'sso' || onde === 'fora') foraDesde = foraDesde || Date.now(); else foraDesde = 0;
      if (!pediuLogin && foraDesde && Date.now() - foraDesde > 12000) {
        pediuLogin = Date.now();
        enviar({ tipo: 'ofs-login', txt: 'O OFS pediu login. Entre na aba do OFS que abriu; a atualização continua sozinha.' });
        await mostrar();
      }
      if (!naFrente && !foraDesde && Date.now() - t0 > 40000) await mostrar();
      if (pediuLogin ? Date.now() - pediuLogin > OFS_LOGIN_MIN * 60000 : Date.now() - t0 > 90000)
        throw new Error(pediuLogin ? 'O login no OFS não foi feito em ' + OFS_LOGIN_MIN + ' min.' : 'O OFS não carregou em 1 min e meio.');
    }
    await voltar();
    /* 2. Exporta uma base por vez; a rotina anda sozinha na página e aqui só se acompanha */
    const arqs = [], tarefas = [];
    for (const dia of dias || [ofsHoje()]) for (const b of OFS_BASES) tarefas.push({ dia, b });
    for (let i = 0; i < tarefas.length; i++) {
      const { dia, b } = tarefas[i], ini = Date.now();
      enviar({ tipo: 'ofs-passo', passo: 2 + i, dia, txt: 'Exportando ' + b.nome + (dias ? ' de ' + dia.split('-').reverse().join('/') : '') + ' (' + (i + 1) + ' de ' + tarefas.length + ')' });
      await ofsNaAba(tabId, ofsExportar, [b, dia, !!dias]);
      for (;;) {
        await ofsDorme(1000); conferir();
        const s = await ofsNaAba(tabId, ofsAndamento).catch(() => null);
        if (!s) throw new Error('A página do OFS recarregou durante a exportação de "' + b.nome + '".');
        if (s.erro) throw new Error(s.erro);
        if (s.fim) {
          if (dias) enviar({ tipo: 'ofs-arq', dia, base: b.nome, name: s.nome, text: s.text });
          else arqs.push({ name: s.nome, text: s.text });
          break;
        }
        /* escondida, a troca de data pode não andar: depois de 40 s nela a aba vem para a frente */
        if (!naFrente && s.passo !== 'gerando o arquivo' && Date.now() - ini > (/^data/.test(s.passo) ? 40000 : 100000)) await mostrar();
        if (Date.now() - ini > OFS_BASE_MIN * 60000) throw new Error('O OFS não entregou "' + b.nome + '" em ' + OFS_BASE_MIN + ' min (parou em: ' + s.passo + ').');
      }
    }
    await voltar();
    await dataHoje();
    enviar({ tipo: 'ofs-fim', arqs });
  } finally {
    chrome.tabs.onRemoved.removeListener(aoFechar);
    await tirarAtiva();
    await dataHoje();
    if (!fechada) { try { await chrome.tabs.remove(tabId); } catch (_) {} }
  }
}

/* ── Daqui para baixo roda DENTRO da página do OFS: cada função só pode usar o que está nela ── */
function ofsOnde() {
  if (location.host !== 'alloha.fs.ocs.oraclecloud.com') return 'fora';
  const ve = e => !!(e && e.getClientRects().length);
  if ([...document.querySelectorAll('.edt-root[role="tree"]')].some(e => ve(e) && !e.closest('.edt-favorites-root'))) return 'ok';
  const txt = (document.body && document.body.innerText) || '';
  if (/Entrar com SSO|Continuar com SSO/i.test(txt) || [...document.querySelectorAll('input[type="password"]')].some(ve)) return 'sso';
  /* entrou, mas em outra tela: abre o Console de Alocação pelo menu */
  const menu = [...document.querySelectorAll('a,button,[role="link"],[role="menuitem"]')].find(e => ve(e) && /^\s*Console de Alocação\s*$/.test(e.textContent));
  if (menu && Date.now() - (window.__jofsMenu || 0) > 10000) { window.__jofsMenu = Date.now(); menu.click(); }
  return 'carregando';
}
function ofsAndamento() {
  const s = window.__jofs; if (!s) return null;
  const r = { passo: s.passo, erro: s.erro, fim: s.fim, nome: s.nome, text: s.fim ? s.text : '' };
  if (s.fim) s.text = '';
  return r;
}
/* base null: só troca a data */
function ofsExportar(base, dia, exigeData) {
  const S = window.__jofs = { passo: 'início', erro: '', fim: false, nome: '', text: '' };
  const dorme = ms => new Promise(r => setTimeout(r, ms));
  const ve = e => !!(e && e.getClientRects().length);
  const norma = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
  const botoes = (sel, re) => [...document.querySelectorAll(sel)].filter(b => ve(b) && re.test(b.textContent));
  const espera = async (f, ms, msg) => { const fim = Date.now() + ms; for (;;) { const v = f(); if (v) return v; if (Date.now() > fim) throw new Error(msg); await dorme(400); } };
  const rotulo = no => no.querySelector(':scope > .edt-row > .edt-label');
  /* itens do caminho pelo rótulo exato, um dentro do outro. A árvore é redesenhada quando um nível abre:
     por isso o caminho é procurado desde o topo a cada tentativa */
  const acharNo = ate => espera(() => {
    /* um favorito aberto (estrela) tem uma árvore só dele, antes da principal: não serve */
    let pai = [...document.querySelectorAll('.edt-root[role="tree"]')].find(e => ve(e) && !e.closest('.edt-favorites-root'));
    for (let i = 0; pai && i <= ate; i++) {
      const l = [...pai.querySelectorAll('div[role="treeitem"]')].filter(e => { const b = rotulo(e); return b && ve(b) && norma(b.textContent) === norma(base.caminho[i]); });
      if (l.length > 1) throw new Error('A árvore do OFS tem ' + l.length + ' itens "' + base.caminho[i] + '". Parei sem exportar.');
      pai = l[0];
    }
    return pai;
  }, 30000, 'Não encontrei "' + base.caminho[ate] + '" na árvore do OFS.');
  const cabecalho = () => { const c = [...document.querySelectorAll('.page-header-description')].find(ve); return c ? norma(c.textContent) : ''; };

  /* data da barra superior ("Terça-feira, Dezembro 29º, 2026"), escolhida no calendário dela */
  const MESES = ['JANEIRO', 'FEVEREIRO', 'MARCO', 'ABRIL', 'MAIO', 'JUNHO', 'JULHO', 'AGOSTO', 'SETEMBRO', 'OUTUBRO', 'NOVEMBRO', 'DEZEMBRO'];
  const botaoData = () => [...document.querySelectorAll('.toolbar-date-picker-button')].find(ve);
  const dataAtual = () => {
    const b = botaoData(), m = b && norma(b.getAttribute('aria-label') || b.textContent).match(/([A-Z]+) (\d{1,2})[^\d,]*, (\d{4})/), k = m ? MESES.indexOf(m[1]) : -1;
    return k < 0 ? '' : m[3] + '-' + String(k + 1).padStart(2, '0') + '-' + m[2].padStart(2, '0');
  };
  const calendario = () => [...document.querySelectorAll('.toolbar-date-range-picker-calendar')].find(ve);
  const irParaData = async () => {
    try { await espera(dataAtual, 20000, 'Não consegui ler a data na barra superior do OFS.'); } catch (e) { if (exigeData) throw e; return; }
    if (dataAtual() === dia) return;
    const [a, m, d] = dia.split('-').map(Number), br = dia.split('-').reverse().join('/');
    /* uma escolha no calendário; devolve o motivo quando não deu para clicar no dia */
    const escolher = async () => {
      if (!calendario()) { const b = botaoData(); if (!b) return 'a barra da data sumiu'; b.click(); }
      for (let i = 0; i < 20 && !calendario(); i++) await dorme(300);
      await dorme(700);
      for (let i = 0; i < 37; i++) {
        const c = calendario(); if (!c) return 'o calendário fechou';
        const td = [...c.querySelectorAll('td[data-day]')].find(t => +t.dataset.day === d && +t.dataset.month === m - 1 && +t.dataset.year === a);
        if (td) { (td.querySelector('a') || td).click(); return ''; }
        const um = c.querySelector('td[data-day]'); if (!um) return 'o calendário veio vazio';
        const seta = c.querySelector(+um.dataset.year * 12 + +um.dataset.month > a * 12 + m - 1 ? '.ui-datepicker-prev' : '.ui-datepicker-next');
        if (!seta) return 'o dia não aparece no calendário';
        seta.click(); await dorme(500);
      }
      return 'o dia não aparece no calendário';
    };
    /* logo depois de abrir, o OFS ainda remonta a tela, fecha o calendário e perde a escolha:
       insiste até a barra superior mostrar o dia pedido e continuar nele */
    const limite = Date.now() + 200000;
    for (let motivo = '', n = 1; ; n++) {
      S.passo = 'data ' + br + ' (tentativa ' + n + ')';
      motivo = await escolher();
      for (let i = 0; !motivo && i < 25 && dataAtual() !== dia; i++) await dorme(400);
      if (dataAtual() === dia) { await dorme(1500); if (dataAtual() === dia) break; }
      if (Date.now() > limite) throw new Error('O OFS não mudou para ' + br + (motivo ? ' (' + motivo + ')' : '') + '.');
      await dorme(1500);
    }
    await dorme(2500);
  };

  (async () => {
    S.passo = 'data';
    if (dia) await irParaData();
    if (!base) { S.fim = true; return; }
    S.passo = 'árvore';
    for (let i = 0; i < base.caminho.length; i++) {
      const no = await acharNo(i);
      if (i === base.caminho.length - 1) { rotulo(no).click(); break; }
      const seta = no.querySelector(':scope > .edt-row > .edt-open');
      if (seta && /ptplus/.test(seta.className)) { seta.click(); await dorme(1200); }
    }
    S.passo = 'abrir a base';
    await espera(() => cabecalho() === norma(base.nome), 45000, 'O OFS não abriu "' + base.nome + '" depois do clique na árvore.');
    await dorme(3000);

    /* lista ligada e "Aplicar de forma hierárquica" marcada: sem isso o arquivo sai só com o próprio nó */
    S.passo = 'exibição';
    const lista = [...document.querySelectorAll('button[aria-label="Exibição em Lista"]')].find(ve);
    if (lista && lista.getAttribute('aria-pressed') === 'false') { lista.click(); await dorme(3000); }
    const exibir = await espera(() => botoes('button', /^\s*Exibir\s*$/)[0], 20000, 'Não encontrei o botão "Exibir" no OFS.');
    exibir.click();
    const caixa = await espera(() => [...document.querySelectorAll('.app-menu-container')].find(c => ve(c) && /Aplicar de forma hierárquica/.test(c.textContent)), 15000, 'O menu "Exibir" do OFS não abriu.');
    const marca = await espera(() => caixa.querySelector('[id^="recursively"] input[type="checkbox"]'), 8000, 'Não encontrei "Aplicar de forma hierárquica" no OFS.');
    if (!marca.checked) {
      marca.click(); await dorme(500);
      const ap = [...caixa.querySelectorAll('button')].filter(b => ve(b) && /^\s*Aplicar\s*$/.test(b.textContent)).pop();
      if (!ap) throw new Error('Não encontrei "Aplicar" no menu "Exibir" do OFS.');
      ap.click(); await dorme(5000);
    } else { exibir.click(); await dorme(700); }

    S.passo = 'exportar';
    const acoes = await espera(() => botoes('button', /^\s*Ações\s*$/)[0], 20000, 'Não encontrei o botão "Ações" no OFS.');
    acoes.click();
    const itens = await espera(() => { const l = botoes('.app-menu-container button.menu-item', /^\s*Exportar\s*$/); return l.length ? l : null; }, 15000, 'O menu Ações não tem "Exportar" para "' + base.nome + '" (falta permissão neste usuário?).');
    if (itens.length !== 1) throw new Error('O menu Ações tem mais de um "Exportar". Parei sem clicar.');
    if (cabecalho() !== norma(base.nome)) throw new Error('A tela do OFS mudou de "' + base.nome + '" antes de exportar.');
    if (exigeData && dataAtual() !== dia) throw new Error('A data do OFS mudou antes de exportar.');

    /* o OFS monta o CSV na memória e clica num link de download: o conteúdo é lido e o download não acontece */
    const criar = URL.createObjectURL, clicar = HTMLAnchorElement.prototype.click, blobs = new Map();
    let achou = null;
    URL.createObjectURL = function (b) { const u = criar.apply(this, arguments); blobs.set(u, b); return u; };
    HTMLAnchorElement.prototype.click = function () { if (this.download && blobs.has(this.href)) { achou = { nome: this.download, blob: blobs.get(this.href) }; return; } return clicar.apply(this, arguments); };
    try {
      itens[0].click();
      S.passo = 'gerando o arquivo';
      await espera(() => achou, 270000, 'O OFS não gerou o arquivo de "' + base.nome + '".');
    } finally { URL.createObjectURL = criar; HTMLAnchorElement.prototype.click = clicar; }
    if (!norma(achou.nome).includes(norma(base.nome))) throw new Error('O OFS gerou "' + achou.nome + '" em vez da base "' + base.nome + '".');
    if (exigeData) {
      const [a, m, d] = dia.split('-'), n = achou.nome.match(/_(\d{1,2})_(\d{1,2})_(\d{2,4})\D*$/);
      if (!n || +n[1] !== +d || +n[2] !== +m || n[3].slice(-2) !== a.slice(-2)) throw new Error('O OFS gerou "' + achou.nome + '", que não é do dia ' + d + '/' + m + '/' + a + '.');
    }
    S.text = await achou.blob.text(); S.nome = achou.nome; S.passo = 'pronto'; S.fim = true;
  })().catch(e => { S.erro = String((e && e.message) || e); });
}
