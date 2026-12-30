/* Agente do botão "OFS" (painel Abertos OFS), pedido do usuário em 2026-12-29.
   Oracle Field Service › Console de Alocação, data de hoje:
     1. Ambiente Alloha › Arvore de Alocação Alloha › R3 › Ações › Exportar
     2. GIGA+ NACIONAL › Ações › Exportar
   Junta as duas bases com o próprio código do painel (aofPrepararBase) e grava na sincronização, como em
   "Anexar base(s)". Só vão as colunas que o painel usa e as UFs do painel: telefone, e-mail, endereço e CEP ficam fora.

   Login: "Entrar com SSO" e, quando a Microsoft pedir, aprovação pelo Authenticator, como nos botões do BI
   (mesma sessão guardada cifrada). O agente nunca digita senha. O nome de usuário do OFS, que a tela de SSO exige,
   vem do secret OFS_USUARIO e nunca aparece nos logs.
   No menu Ações existe também "Desativar Rota": o agente só clica no item cujo texto é exatamente "Exportar". */
const { chromium } = require('playwright');
const path = require('path');
const fs = require('fs');
const os = require('os');
const zlib = require('zlib');
const pbiComum = require('./pbi_comum');
const enc = require('./pbi_enc_export');

const OFS_URL = process.env.OFS_URL || 'https://alloha.fs.ocs.oraclecloud.com/';
const AUTH_DIR = process.env.PBI_AUTH_DIR || path.join(os.homedir(), 'JarvisOfs');
const STATE_FILE = path.join(AUTH_DIR, 'state.json');
const PANEL_FILE = process.env.PBI_PANEL_FILE || path.join(__dirname, '..', 'painel_jarvis.html');
const USUARIO = (process.env.OFS_USUARIO || '').trim();
const DRY_RUN = process.env.PBI_DRY_RUN === '1';
const OUT_SYNC = process.env.PBI_OUT_SYNC || '';
const GH_TOKEN = process.env.GITHUB_TOKEN || '';
const GH_REPO = process.env.GITHUB_REPO || 'iatimcll-blip/Acompanhamento-Jarvis';
const GH_BRANCH = process.env.GITHUB_BRANCH || 'main';
/* teste no computador da pessoa: janela visível e login feito por ela */
const MANUAL = process.env.OFS_LOGIN_MANUAL === '1';
const STATUS_FILE = 'data/ofs-status.json';
const SYNC_FILE = 'data/sync-state.json';
const PASSOS = 7;

const BASES = [
  { nome: 'R3', caminho: ['Ambiente Alloha', 'Arvore de Alocação Alloha', 'R3'] },
  { nome: 'GIGA+ NACIONAL', caminho: ['GIGA+ NACIONAL'] },
];

const log = (...a) => console.log(new Date().toLocaleTimeString('pt-BR'), ...a);
const erro = (msg, code) => Object.assign(new Error(msg), { code });
let statusAtual = {};
async function status(patch) {
  statusAtual = { ...statusAtual, ...patch, updatedAt: new Date().toISOString() };
  if (patch.stepTxt) log('»', patch.stepTxt);
  if (DRY_RUN || !GH_TOKEN) return;
  try { await enc.ghPut(STATUS_FILE, Buffer.from(JSON.stringify(statusAtual, null, 2)), `chore: status agente OFS (${statusAtual.state})`); }
  catch (e) { log('aviso: status não publicado:', e.message); }
}

/* hoje no fuso do painel, no formato da coluna Data do OFS (dd/mm/aa) */
function hojeOfs() {
  const [a, m, d] = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }).split('-');
  return `${d}/${m}/${a.slice(2)}`;
}

/* ── Login ── */
const ARVORE = '.edt-root[role="tree"]';
const TEXTO_SSO = /^\s*Entrar com SSO\s*$/i;
const CONTINUAR_SSO = /^\s*Continuar com SSO\s*$/i;
const HOST_MS = /login\.microsoftonline\.com|login\.live\.com|login\.microsoft\.com/i;
const visivel = l => l.filter({ visible: true }).first();
const existe = l => l.count().then(n => n > 0).catch(() => false);

/* 'ok' (Console aberto) | 'sso' (tela de entrada do OFS) | 'microsoft' (autenticação) | 'timeout' */
async function ondeEstou(page, ms, ignorarSso) {
  const fim = Date.now() + ms;
  let msDesde = 0, menuEm = 0;
  while (Date.now() < fim) {
    if (HOST_MS.test(page.url())) {
      if (!msDesde) msDesde = Date.now();
      /* passagem rápida pela Microsoft (sessão válida) não é pedido de login */
      if (Date.now() - msDesde > 8000) return 'microsoft';
    } else {
      msDesde = 0;
      if (await existe(visivel(page.locator(ARVORE)))) return 'ok';
      if (!ignorarSso && await existe(visivel(page.getByText(TEXTO_SSO)))) return 'sso';
      /* entrou, mas em outra tela: abre o Console de Alocação pelo menu */
      const menu = visivel(page.locator('a, button, [role="link"], [role="menuitem"]').filter({ hasText: /^\s*Console de Alocação\s*$/ }));
      if (Date.now() - menuEm > 10000 && await existe(menu)) { menuEm = Date.now(); await menu.click().catch(() => {}); }
    }
    await page.waitForTimeout(700);
  }
  return 'timeout';
}

async function entrarPeloSso(page) {
  if (!USUARIO) throw erro('Falta o secret OFS_USUARIO no GitHub: a tela de SSO do OFS pede o nome de usuário.', 'config');
  await visivel(page.getByText(TEXTO_SSO)).click();
  const continuar = visivel(page.getByText(CONTINUAR_SSO));
  await continuar.waitFor({ timeout: 20000 });
  await visivel(page.locator('input[type="text"], input:not([type])')).fill(USUARIO);
  await continuar.click();
  const r = await ondeEstou(page, 45000, true);
  if (r === 'timeout') throw erro('O OFS não abriu depois de "Continuar com SSO" (parou em ' + new URL(page.url()).host + '). Confira o secret OFS_USUARIO.', 'login_recusado');
  return r;
}

async function entrar(page, ctx) {
  await status({ step: 1, stepTxt: 'Abrindo o OFS' });
  await page.goto(OFS_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  if (MANUAL) {
    log('Entre no OFS na janela que abriu (até 10 min). Senha e código são digitados só por você.');
    if (await ondeEstouManual(page) !== 'ok') throw erro('O login não foi feito em 10 min.', 'login_required');
    return;
  }
  for (let vez = 1; vez <= 2; vez++) {
    let r = await ondeEstou(page, 60000);
    if (r === 'sso') r = await entrarPeloSso(page);
    if (r === 'ok') return;
    if (r === 'timeout') throw new Error('O OFS não carregou em 1 min.');
    if (pbiComum.minutosNaFila() > pbiComum.PEDIDO_VELHO_MIN) throw erro('O pedido esperou demais na fila e a Microsoft pediu autenticação. Clique em OFS de novo para receber o código.', 'pedido_velho');
    await status({ step: 1, stepTxt: 'A Microsoft pediu autenticação, solicitando aprovação no Microsoft Authenticator…' });
    const a = await pbiComum.autenticarPeloAuthenticator(page, async n => {
      await status({ step: 1, stepTxt: (n ? 'Aprove no Microsoft Authenticator do celular: número ' + n : 'Aprove a notificação no Microsoft Authenticator do celular') + ' (pedido ' + vez + ' de 2)', errorCode: 'mfa', mfaNumero: n || '', mfaAte: new Date(Date.now() + pbiComum.AUTH_ESPERA_MS).toISOString(), mfaNuvem: !!process.env.PBI_SESSAO_CACHE });
    }, log);
    await status({ errorCode: '', mfaNumero: '', mfaAte: '' });
    if (a === true) {
      if (await ondeEstou(page, 60000, true) !== 'ok') throw erro('A autenticação foi aprovada, mas o OFS não abriu.', 'login_recusado');
      return;
    }
    if (a === 'bloqueado') throw erro('A Microsoft recusou o acesso a partir deste servidor (regra de segurança da conta).', 'login_recusado');
    if (a === 'sem_conta') throw erro('A sessão guardada não reconhece mais a conta. Rode um botão do BI e aprove no Authenticator, depois clique em OFS.', 'login_recusado');
    if (a !== 'timeout') throw erro('Não foi possível pedir a aprovação no Microsoft Authenticator.', 'login_recusado');
    if (vez < 2) await page.goto(OFS_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
  }
  throw erro('Ninguém aprovou o código do Microsoft Authenticator. Clique em OFS de novo para receber um código novo.', 'mfa_timeout');
}
async function ondeEstouManual(page) {
  const fim = Date.now() + 10 * 60000;
  while (Date.now() < fim) {
    if (page.isClosed()) return 'fechou';
    if (await existe(visivel(page.locator(ARVORE)))) return 'ok';
    await page.waitForTimeout(1000).catch(() => {});
  }
  return 'timeout';
}

/* ── Console de Alocação ── */
const semAcento = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toUpperCase();
/* nó da árvore pelo rótulo exato (com ou sem acento), só entre os filhos diretos do nó anterior */
async function acharNo(pai, nome, page) {
  const fim = Date.now() + 30000;
  while (Date.now() < fim) {
    const itens = pai.locator('xpath=.//div[@role="treeitem"][./div[contains(@class,"edt-row")]/button[contains(@class,"edt-label")]]').filter({ visible: true });
    const nomes = await itens.evaluateAll(l => l.map(e => { const b = e.querySelector(':scope > .edt-row > .edt-label'); return b ? b.innerText : ''; })).catch(() => []);
    const iguais = nomes.map((n, i) => (semAcento(n) === semAcento(nome) ? i : -1)).filter(i => i >= 0);
    if (iguais.length === 1) return itens.nth(iguais[0]);
    if (iguais.length > 1) throw new Error('A árvore do OFS tem ' + iguais.length + ' itens "' + nome + '". Parei sem exportar.');
    await page.waitForTimeout(700);
  }
  throw new Error('Não encontrei "' + nome + '" na árvore do OFS.');
}
async function abrirNo(no, page) {
  const seta = no.locator('xpath=./div[contains(@class,"edt-row")]/button[contains(@class,"edt-open")]');
  if (/ptplus/.test(await seta.getAttribute('class') || '')) { await seta.click(); await page.waitForTimeout(1500); }
}
async function selecionar(page, base) {
  let pai = visivel(page.locator(ARVORE));
  for (let i = 0; i < base.caminho.length; i++) {
    const no = await acharNo(pai, base.caminho[i], page);
    if (i < base.caminho.length - 1) { await abrirNo(no, page); pai = no; continue; }
    await no.locator('xpath=./div[contains(@class,"edt-row")]/button[contains(@class,"edt-label")]').click();
  }
  const cab = visivel(page.locator('.page-header-description'));
  const fim = Date.now() + 45000;
  while (Date.now() < fim) {
    if (semAcento(await cab.innerText().catch(() => '')) === semAcento(base.nome)) { await page.waitForTimeout(3000); return; }
    await page.waitForTimeout(500);
  }
  throw new Error('O OFS não abriu "' + base.nome + '" depois do clique na árvore.');
}
/* lista ligada e "Aplicar de forma hierárquica" marcada: sem isso o arquivo sai só com o próprio nó */
async function conferirExibicao(page) {
  const lista = visivel(page.locator('button[aria-label="Exibição em Lista"]'));
  if (await existe(lista) && await lista.getAttribute('aria-pressed') === 'false') { await lista.click(); await page.waitForTimeout(3000); }
  await visivel(page.getByRole('button', { name: /^\s*Exibir\s*$/ })).click();
  const caixa = visivel(page.locator('.app-menu-container').filter({ hasText: 'Aplicar de forma hierárquica' }));
  await caixa.waitFor({ timeout: 15000 });
  const marca = caixa.locator('oj-checkboxset[id^="recursively"] input[type="checkbox"], [id^="recursively"] input[type="checkbox"]').first();
  if (!await marca.isChecked()) {
    await marca.check({ force: true });
    await caixa.getByText(/^\s*Aplicar\s*$/).last().click();
    await page.waitForTimeout(5000);
    log('"Aplicar de forma hierárquica" estava desligado e foi ligado.');
  } else { await page.keyboard.press('Escape'); await page.waitForTimeout(700); }
}
async function exportarBase(page, base) {
  await selecionar(page, base);
  await conferirExibicao(page);
  /* o botão com texto "Ações" (há outro só com ícone) */
  await visivel(page.locator('button').filter({ hasText: /^\s*Ações\s*$/ })).click();
  const item = page.locator('.app-menu-container button.menu-item').filter({ hasText: /^\s*Exportar\s*$/ }).filter({ visible: true });
  await item.first().waitFor({ timeout: 15000 }).catch(() => { throw new Error('O menu Ações não tem "Exportar" para "' + base.nome + '" (falta permissão nesse usuário?).'); });
  if (await item.count() !== 1) throw new Error('O menu Ações tem mais de um "Exportar". Parei sem clicar.');
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 240000 }), item.first().click()]);
  const falha = await d.failure();
  if (falha) throw new Error('O download de "' + base.nome + '" falhou: ' + falha);
  const arq = await d.path();
  const text = fs.readFileSync(arq, 'utf8');
  const nome = d.suggestedFilename();
  await d.delete().catch(() => {});
  if (!semAcento(nome).includes(semAcento(base.nome))) throw new Error('O OFS baixou "' + nome + '" em vez da base "' + base.nome + '".');
  log('Baixado:', nome, Math.round(text.length / 1024) + ' KB');
  return { name: nome, text };
}

async function baixarBases(browser) {
  if (!MANUAL) {
    pbiComum.carregarSessao(AUTH_DIR, STATE_FILE, log);
    if (!fs.existsSync(STATE_FILE)) throw erro('O secret PBI_SESSION não está configurado no GitHub.', 'config');
  }
  const ctx = await browser.newContext({ ...(fs.existsSync(STATE_FILE) && !MANUAL ? { storageState: STATE_FILE } : {}), acceptDownloads: true, viewport: { width: 1440, height: 860 }, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo' });
  await pbiComum.semPasskey(ctx);
  const page = await ctx.newPage();
  try {
    await entrar(page, ctx);
    if (!MANUAL) await pbiComum.salvarSessao(ctx, STATE_FILE, log);
    await page.waitForTimeout(3000);
    const arqs = [];
    for (let i = 0; i < BASES.length; i++) {
      await status({ step: 2 + i, stepTxt: 'Exportando ' + BASES[i].nome + ' (' + (i + 1) + ' de ' + BASES.length + ')' });
      arqs.push(await exportarBase(page, BASES[i]));
    }
    return arqs;
  } finally { await pbiComum.fechar(ctx); }
}

/* ── Base do painel ── */
async function montarBase(browser, arqs) {
  const ctx = await browser.newContext({ timezoneId: 'America/Sao_Paulo', locale: 'pt-BR' });
  const page = await ctx.newPage();
  await page.route(/^https?:/, r => r.abort());
  try {
    await page.goto('file:///' + path.resolve(PANEL_FILE).split(path.sep).join('/'), { waitUntil: 'load', timeout: 90000 });
    await page.waitForFunction(() => typeof XLSX !== 'undefined' && typeof nk === 'function', null, { timeout: 60000 });
    if (!await page.evaluate(() => typeof window.aofPrepararBase === 'function')) throw new Error('O painel publicado ainda não tem a leitura do botão OFS.');
    return JSON.parse(await pbiComum.comPrazo(page.evaluate(a => {
      window.saveState = () => {}; window.saveGhState = async () => false; window.alert = () => {};
      return JSON.stringify(window.aofPrepararBase(a));
    }, arqs), 4 * 60000, 'montar a base no painel'));
  } finally { await ctx.close(); }
}
/* nada é gravado se um dos arquivos vier vazio, de outro dia ou sem as UFs do painel */
function conferir(base, hoje) {
  for (const a of base.arquivos) {
    if (!a.linhas) throw new Error('A base "' + a.name + '" veio sem nenhuma atividade.');
    const outras = Object.keys(a.datas).filter(d => d !== hoje);
    if (outras.length) throw new Error('A base "' + a.name + '" tem atividades de ' + outras.slice(0, 3).join(', ') + ' e hoje é ' + hoje + '.');
  }
  if (!base.atividades) throw new Error('As bases não têm atividades de PI, MA, PA, AM ou AP.');
}

async function gravar(base, inicio) {
  const at = new Date();
  const nome = 'OFS (botão OFS) ' + at.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) + ' ' + at.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
  for (let t = 1; t <= 4; t++) {
    const { sha, st } = await enc.lerSyncState(); /* relê sempre: só a base do Abertos OFS muda; observações e ajustes ficam */
    if (st.AOF_SYNC_AT && st.AOF_SYNC_AT > inicio) throw new Error('Uma base mais nova foi anexada (ou removida) durante a rodada. Ela foi mantida.');
    Object.assign(st, { AOF_SYNC_TABLE: base.table, AOF_SYNC_FILENAME: nome, AOF_SYNC_AT: at.toISOString(), savedAt: new Date().toISOString() });
    const conteudo = Buffer.from(JSON.stringify({ z: 1, d: zlib.gzipSync(Buffer.from(JSON.stringify(st), 'utf8')).toString('base64') }), 'utf8');
    if (DRY_RUN) { if (OUT_SYNC) fs.writeFileSync(OUT_SYNC, conteudo); log('(teste) nada gravado:', base.atividades, 'atividades,', conteudo.length, 'bytes'); return at.toISOString(); }
    try {
      await enc.ghRequest('PUT', `/repos/${GH_REPO}/contents/${SYNC_FILE}`, { message: 'sync: Abertos OFS via botão OFS (' + base.atividades + ' atividades)', content: conteudo.toString('base64'), sha, branch: GH_BRANCH });
      return at.toISOString();
    } catch (e) {
      if (t === 4 || !/GitHub (409|422)/.test(e.message)) throw e;
      log('Conflito ao gravar a sincronização, tentando de novo…');
      await new Promise(r => setTimeout(r, 1500 * t));
    }
  }
}

async function rodada() {
  const inicio = new Date().toISOString();
  statusAtual = {};
  const fim = { lastRunCompletedAt: '', lastRunConclusion: '', lastError: '', errorCode: '' };
  const pararVigia = pbiComum.vigiarRodada(msg => status({ state: 'error', stepTxt: 'Erro', lastRunCompletedAt: new Date().toISOString(), lastRunConclusion: 'failure', lastError: msg, errorCode: 'prazo' }), () => statusAtual.state === 'running', log);
  await status({ ...fim, state: 'running', step: 0, passos: PASSOS, stepTxt: 'Iniciando o agente do OFS', lastRunStartedAt: inicio, aplicadoNoSync: false });
  let browser;
  try {
    browser = await chromium.launch({ headless: !MANUAL, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'], ...(process.env.PBI_CHROME ? { executablePath: process.env.PBI_CHROME } : {}) });
    const arqs = await baixarBases(browser);
    await status({ step: 4, stepTxt: 'Montando a base no painel' });
    const base = await montarBase(browser, arqs);
    await status({ step: 5, stepTxt: 'Conferindo data e UFs' });
    conferir(base, hojeOfs());
    log('Bases:', base.arquivos.map(a => a.name + ' ' + a.linhas).join(' | '), '| do painel:', base.atividades, JSON.stringify(base.ufs));
    await status({ step: 6, stepTxt: 'Sincronizando a base para todos os aparelhos' });
    const fileAt = await gravar(base, inicio);
    await status({ state: 'online', step: PASSOS, stepTxt: 'Concluído', lastRunCompletedAt: new Date().toISOString(), lastRunConclusion: 'success', atividades: base.atividades, linhasR3: base.arquivos[0].linhas, linhasGiga: base.arquivos[1].linhas, dataBase: hojeOfs(), fileAt, aplicadoNoSync: !DRY_RUN });
    log('Concluído.');
  } catch (e) {
    const msg = pbiComum.mascarar(String(e.message).split('\n')[0]).split(USUARIO || '\u0000').join('«usuário»');
    log('ERRO:', msg);
    await status({ state: 'error', stepTxt: 'Erro', lastRunCompletedAt: new Date().toISOString(), lastRunConclusion: 'failure', lastError: msg, errorCode: e.code || '', mfaNumero: '', mfaAte: '' });
    process.exitCode = 1;
  } finally { if (browser) await pbiComum.fechar(browser); pararVigia(); }
}

if (require.main === module) rodada();
module.exports = { rodada, montarBase, conferir, exportarBase, hojeOfs, BASES };
