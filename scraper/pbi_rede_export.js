/* Agente do botão "BI REDE" (painel Rede): relatório Power BI "Rede Externa" › Menu › Analítico ›
   "Base Resumida" (COCKPIT), ano corrente, gerente WELLINGTON MARCIO. Exporta a tabela ("Dados com layout
   atual", .xlsx) e grava a base do Painel Rede na sincronização — mesma lógica de "Atualizar base" do painel
   (rdeApplyRows). Também guarda "Base até" e "Atualizado em" do cabeçalho do relatório.
   Modelo: pbi_enc_export.js (sessão, login pelo Authenticator, status em data/pbi-rede-status.json). */
const { chromium } = require('playwright');
const path = require('path');
const fs   = require('fs');
const zlib = require('zlib');
const pbiComum = require('./pbi_comum');
const enc  = require('./pbi_enc_export');

const REPORT_URL = process.env.PBI_REDE_URL || 'https://app.powerbi.com/reportEmbed?reportId=8287ca8b-e868-40c6-a92a-df7cfe4f6606&autoAuth=true&ctid=7ebaa467-3ace-4a9c-ad91-4e84933a6607';
const GERENTE    = process.env.PBI_REDE_GERENTE || 'WELLINGTON MARCIO';
const AUTH_DIR   = process.env.PBI_AUTH_DIR || 'D:\\JarvisRunner\\pbi-auth';
const STATE_FILE = path.join(AUTH_DIR, 'state.json');
const PANEL_FILE = process.env.PBI_PANEL_FILE || path.join(__dirname, '..', 'painel_jarvis.html');
const DRY_RUN    = process.env.PBI_DRY_RUN === '1';
const OUT_SYNC   = process.env.PBI_OUT_SYNC || '';
const GH_TOKEN   = process.env.GITHUB_TOKEN || '';
const GH_REPO    = process.env.GITHUB_REPO || 'iatimcll-blip/Acompanhamento-Jarvis';
const GH_BRANCH  = process.env.GITHUB_BRANCH || 'main';
const STATUS_FILE = 'data/pbi-rede-status.json';
const SYNC_FILE   = 'data/sync-state.json';
const LIMITE_LINHAS = 150000;
/* colunas que o painel Rede precisa (Rede_MTTR.xlsx) */
const COLS_REDE = ['Gerente', 'OS', 'ORIGEM', 'UF', 'CIDADE', 'DATA_ABERTURA', 'DATA_FECHAMENTO', 'TME', 'PRAZO_SEM_PARADA_RELOGIO', 'OUTLIER_SEM_PARADA_RELOGIO'];

const log = (...a) => console.log(new Date().toLocaleTimeString('pt-BR'), ...a);
let statusAtual = {};
async function status(patch) {
  statusAtual = { ...statusAtual, ...patch, updatedAt: new Date().toISOString() };
  if (patch.stepTxt) log('»', patch.stepTxt);
  if (DRY_RUN || !GH_TOKEN) return;
  try { await enc.ghPut(STATUS_FILE, Buffer.from(JSON.stringify(statusAtual, null, 2)), `chore: status agente BI REDE (${statusAtual.state})`); }
  catch (e) { log('aviso: status não publicado:', e.message); }
}
function sessao() {
  pbiComum.carregarSessao(AUTH_DIR, STATE_FILE, log);
  if (!fs.existsSync(STATE_FILE) && process.env.GITHUB_ACTIONS) throw Object.assign(new Error('O secret PBI_SESSION não está configurado no GitHub — o agente na nuvem não consegue abrir a sessão do Power BI.'), { code: 'config' });
  if (!fs.existsSync(STATE_FILE)) throw Object.assign(new Error('Sessão do Power BI não configurada — é preciso fazer o login do Power BI.'), { code: 'login_required' });
}

/* cabeçalho do Menu: "Base até: DD/MM/AAAA | Atualizado em: DD/MM/AAAA HH:MM" */
async function lerCabecalho(page) {
  const h = await page.waitForFunction(() => {
    const t = document.body.innerText.replace(/\s+/g, ' ');
    const m = t.match(/Base at[ée]:?\s*(\d{2}\/\d{2}\/\d{4})\s*\|?\s*Atualizado em:?\s*(\d{2}\/\d{2}\/\d{4}(?:\s+\d{2}:\d{2})?)/i);
    return m ? JSON.stringify({ baseAte: m[1], atualizadoEm: m[2] }) : null;
  }, null, { timeout: 40000 }).catch(() => null);
  return h ? JSON.parse(await h.jsonValue()) : { baseAte: '', atualizadoEm: '' };
}
const ymd = d => d.slice(6, 10) + d.slice(3, 5) + d.slice(0, 2);

/* o calendário deixa uma camada transparente sobre o relatório: clica no título da página para fechar */
async function fecharCalendario(page) {
  for (let t = 0; t < 3 && await page.locator('.cdk-overlay-backdrop-showing').count(); t++) {
    await page.mouse.click(240, 73); await page.waitForTimeout(1000);
  }
}
/* período: campo de início e de término (Ctrl+A, digita, Enter) */
async function ajustarPeriodo(page, ini, fim) {
  const campo = async (rotulo, valor) => {
    const el = page.locator('input[aria-label^="' + rotulo + '"]:visible').first();
    for (let t = 0; t < 3; t++) {
      await fecharCalendario(page);
      await el.click({ force: true }); await page.keyboard.press('Control+A'); await page.keyboard.type(valor, { delay: 40 }); await page.keyboard.press('Enter');
      await page.waitForTimeout(2500); await page.keyboard.press('Escape'); await page.waitForTimeout(800);
      await fecharCalendario(page);
      if (await el.inputValue() === valor) return;
    }
    throw new Error('O período não aceitou a data ' + valor + ' (campo "' + rotulo + '").');
  };
  /* se o início novo for depois do término atual, ajusta primeiro o término (o intervalo de entrada do início depende dele) */
  await campo('Data de término', fim);
  await campo('Data de início', ini);
  await campo('Data de término', fim);
  await fecharCalendario(page); await page.waitForTimeout(2500);
}

async function exportar(browser, ano) {
  sessao();
  const ctx = await browser.newContext({ storageState: STATE_FILE, acceptDownloads: true, viewport: { width: 1366, height: 768 }, locale: 'pt-BR' });
  await require('./pbi_comum').semPasskey(ctx);
  const page = await ctx.newPage();
  const PRONTO = 'text=Base Resumida';
  try {
    await status({ step: 1, stepTxt: 'Abrindo o relatório Rede Externa' });
    await page.goto(REPORT_URL, { waitUntil: 'commit', timeout: 120000 });
    let ok = await pbiComum.aguardarRelatorio(page, 150000, PRONTO);
    if (ok === 'login') ok = await pbiComum.resolverLogin(page, { url: REPORT_URL, botao: 'BI REDE', status, ctx, stateFile: STATE_FILE, prazo: 150000, log, pronto: PRONTO });
    if (ok !== 'ok') throw new Error('O relatório Rede Externa não carregou em 2,5 min.');
    await pbiComum.salvarSessao(ctx, STATE_FILE, log);
    await page.waitForTimeout(8000);
    await enc.fecharAvisos(page);
    const cab = await lerCabecalho(page);
    log('Base até:', cab.baseAte || '(não encontrado)', '| Atualizado em:', cab.atualizadoEm || '(não encontrado)');
    if (!cab.baseAte) throw new Error('Não encontrei "Base até / Atualizado em" no Menu do relatório (o relatório mudou?).');

    await status({ step: 2, stepTxt: 'Abrindo "Base Resumida" (Analítico)', baseAte: cab.baseAte, atualizadoEm: cab.atualizadoEm });
    await page.locator(':text("Base Resumida")').filter({ visible: true }).first().click();
    await page.locator('[role="columnheader"]').first().waitFor({ timeout: 90000 });
    await page.getByText('Base Resumida COCKPIT').first().waitFor({ timeout: 30000 });
    await page.waitForTimeout(12000);
    await enc.fecharAvisos(page);

    await status({ step: 3, stepTxt: 'Período 01/01/' + ano + ' a 31/12/' + ano });
    await ajustarPeriodo(page, '01/01/' + ano, '31/12/' + ano);
    await status({ step: 4, stepTxt: 'Gerente ' + GERENTE });
    if (await enc.textoFiltro(page, 'GERENTE') !== GERENTE) await enc.selecionarUnico(page, 'GERENTE', GERENTE);
    await page.waitForTimeout(5000);
    for (const t of ['Cluster', 'UF', 'CIDADE', 'ORIGEM']) {
      const v = await enc.textoFiltro(page, t);
      if (v !== 'Todos') throw new Error('O filtro "' + t + '" não está em "Todos" (está em "' + v + '") — parei sem baixar.');
    }
    const ger = await enc.textoFiltro(page, 'GERENTE');
    const ini = await page.locator('input[aria-label^="Data de início"]:visible').first().inputValue();
    const fim = await page.locator('input[aria-label^="Data de término"]:visible').first().inputValue();
    log('Filtros: período', ini, '–', fim, '| gerente', ger);
    if (ini !== '01/01/' + ano || fim !== '31/12/' + ano || ger !== GERENTE) throw new Error('Os filtros não ficaram como o roteiro (período ' + ini + ' – ' + fim + ', gerente "' + ger + '") — parei sem baixar.');

    await status({ step: 5, stepTxt: 'Exportando a Base Resumida (dados com layout atual)' });
    await page.waitForTimeout(4000);
    const xlsx = await enc.exportarTabela(page);
    await pbiComum.salvarSessao(ctx, STATE_FILE, log);
    return { xlsx, cab, ini, fim, ger };
  } catch (e) {
    try { await page.screenshot({ path: path.join(AUTH_DIR, 'erro_rede.png') }); } catch (_) {}
    throw e;
  } finally { await pbiComum.fechar(ctx); }
}

/* monta a base do Painel Rede com o próprio código do painel (rdeApplyRows) e devolve o estado */
async function montarBaseRede(browser, estado, xlsx, nomeArquivo) {
  const ctx = await browser.newContext();
  await require('./pbi_comum').semPasskey(ctx);
  const page = await ctx.newPage();
  await page.route(/^https?:/, r => /raw\.githubusercontent\.com/.test(r.request().url()) ? r.continue() : r.abort());
  try {
    await page.goto('file:///' + path.resolve(PANEL_FILE).split(path.sep).join('/'), { waitUntil: 'load', timeout: 90000 });
    await page.waitForFunction(() => typeof XLSX !== 'undefined' && typeof rdeApplyRows === 'function' && typeof applyState === 'function' && typeof buildRedeState === 'function', null, { timeout: 60000 });
    await page.waitForTimeout(1500);
    return JSON.parse(await pbiComum.comPrazo(page.evaluate(({ estadoJson, xlsx, nomeArquivo, cols }) => {
      window.saveState = () => {}; window.saveGhState = async () => false; window._ghToast = () => {}; window.autoSyncAfterBaseUpload = () => {};
      window.alert = () => {};
      applyState(JSON.parse(estadoJson), 'agente BI REDE');
      const wb = XLSX.read(Uint8Array.from(atob(xlsx), c => c.charCodeAt(0)), { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const cab = (XLSX.utils.sheet_to_json(ws, { header: 1 })[0] || []).map(String);
      const faltam = cols.filter(c => !cab.includes(c));
      if (faltam.length) return JSON.stringify({ faltam, cab });
      const letterData = XLSX.utils.sheet_to_json(ws, { header: 'A', defval: '' });
      const named = XLSX.utils.sheet_to_json(ws, { defval: '' });
      const rod = named.find(r => /^Filtros aplicados/i.test(String(r[cab[0]])));
      const rows = [];
      named.forEach((row, i) => {
        if (!/^\d+$/.test(String(row.OS).trim())) return; /* tira o rodapé "Filtros aplicados" */
        const lr = letterData[i + 1] || {};
        Object.entries(lr).forEach(([col, val]) => { row['__' + col] = val; });
        rows.push({ sheet: wb.SheetNames[0], row });
      });
      const gerentes = [...new Set(rows.map(r => String(r.row.Gerente).trim()))];
      const origens = {}; rows.forEach(r => { const o = String(r.row.ORIGEM).trim(); origens[o] = (origens[o] || 0) + 1; });
      if (!rows.length) return JSON.stringify({ linhas: 0, gerentes, origens, filtros: String(rod ? rod[cab[0]] : '') });
      rdeApplyRows(rows, nomeArquivo);
      const st = buildRedeState();
      return JSON.stringify({ rdeState: st, linhas: rows.length, ac: st.AD.length, bb: st.BD.length, gerentes, origens, filtros: String(rod ? rod[cab[0]] : '') });
    }, { estadoJson: JSON.stringify(estado), xlsx, nomeArquivo, cols: COLS_REDE }), 6 * 60000, 'montar a base Rede no painel'));
  } finally { await ctx.close(); }
}

async function aplicarNoSync(browser, ex, fileAt) {
  const d = new Date(fileAt);
  const nome = 'Power BI (botão BI REDE) ' + d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) + ' ' + d.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
  const ini = await enc.lerSyncState();
  const base = await montarBaseRede(browser, ini.st, ex.xlsx, nome);
  if (base.faltam) throw new Error('A tabela exportada não tem as colunas esperadas: ' + base.faltam.join(', ') + ' — nada foi alterado.');
  log('Painel montou: Acesso', base.ac, '| Backbone', base.bb, '| linhas', base.linhas, '| gerentes', (base.gerentes || []).join(', '), '| origens', JSON.stringify(base.origens));
  log('Filtros do export:', JSON.stringify(base.filtros));
  if (!base.linhas) throw new Error('O export não trouxe nenhum chamado — nada foi alterado.');
  if (base.linhas >= LIMITE_LINHAS) throw new Error('A Base Resumida passou de ' + LIMITE_LINHAS + ' linhas — o Excel corta o excedente; nada foi alterado.');
  if ((base.gerentes || []).some(g => g.toUpperCase() !== GERENTE)) throw new Error('O export tem outro gerente além de ' + GERENTE + ' (' + base.gerentes.join(', ') + ') — nada foi alterado.');
  if (!base.ac) throw new Error('O painel não gerou nenhum chamado de Acesso a partir do export — nada foi alterado.');
  const ticket = { baseAte: ex.cab.baseAte, atualizadoEm: ex.cab.atualizadoEm, base: base.rdeState.at, at: fileAt };
  for (let t = 1; t <= 4; t++) {
    const { sha, st } = await enc.lerSyncState(); /* relê sempre antes de gravar: só os campos da Rede mudam */
    if (st.rdeState && st.rdeState.at && st.rdeState.at > base.rdeState.at) throw new Error('Uma base da Rede mais nova foi anexada durante a rodada — mantida, nada foi alterado.');
    /* expurgos marcados pelos usuários continuam valendo (a OS é a mesma) */
    const exp = Object.assign({}, (st.rdeState && st.rdeState.expurgo) || {}, base.rdeState.expurgo || {});
    Object.assign(st, { rdeState: Object.assign({}, base.rdeState, { expurgo: exp }), redePbiTicket: ticket, redePbiAplicadoAt: fileAt, savedAt: new Date().toISOString() });
    const conteudo = Buffer.from(JSON.stringify({ z: 1, d: zlib.gzipSync(Buffer.from(JSON.stringify(st), 'utf8')).toString('base64') }), 'utf8');
    if (DRY_RUN) { if (OUT_SYNC) fs.writeFileSync(OUT_SYNC, conteudo); log('(teste) sync-state montado:', base.linhas, 'chamados,', conteudo.length, 'bytes'); return base; }
    try {
      await enc.ghRequest('PUT', `/repos/${GH_REPO}/contents/${SYNC_FILE}`, { message: 'sync: base do Painel Rede via botão BI REDE (' + base.linhas + ' chamados)', content: conteudo.toString('base64'), sha, branch: GH_BRANCH });
      log('Base da Rede aplicada na sincronização para todos os aparelhos:', base.linhas, 'chamados.');
      return base;
    } catch (e) {
      if (t === 4 || !/GitHub (409|422)/.test(e.message)) throw e;
      log('Conflito ao gravar a sincronização — tentando de novo…');
      await new Promise(r => setTimeout(r, 1500 * t));
    }
  }
}

async function rodada() {
  statusAtual = {};
  const ano = Number(new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' }).slice(0, 4));
  const pararVigia = pbiComum.vigiarRodada(msg => status({ state: 'error', stepTxt: 'Erro', lastRunCompletedAt: new Date().toISOString(), lastRunConclusion: 'failure', lastError: msg, errorCode: 'prazo' }), () => statusAtual.state === 'running', log);
  await status({ state: 'running', step: 0, stepTxt: 'Iniciando o agente do BI REDE', lastRunStartedAt: new Date().toISOString(), lastRunCompletedAt: '', lastRunConclusion: '', lastError: '', errorCode: '', aplicadoNoSync: false });
  const browser = await chromium.launch({ headless: process.env.PBI_HEADED !== '1', args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'], ...(process.env.PBI_CHROME ? { executablePath: process.env.PBI_CHROME } : {}) });
  try {
    const ex = await exportar(browser, ano);
    await status({ step: 6, stepTxt: 'Conferindo o export e montando a base no painel' });
    const fileAt = new Date().toISOString();
    await status({ step: 7, stepTxt: 'Sincronizando a base para todos os aparelhos' });
    const base = await aplicarNoSync(browser, ex, fileAt);
    await status({
      state: 'online', step: 8, stepTxt: 'Concluído', lastRunCompletedAt: new Date().toISOString(), lastRunConclusion: 'success',
      linhasExportadas: base.linhas, chamadosAcesso: base.ac, chamadosBackbone: base.bb, arquivoExportado: 'Base Resumida COCKPIT', fileAt, aplicadoNoSync: !DRY_RUN,
      baseAte: ex.cab.baseAte, atualizadoEm: ex.cab.atualizadoEm, filtros: 'Período ' + ex.ini + ' a ' + ex.fim + ' · Gerente ' + ex.ger + ' · demais = Todos'
    });
    log('Concluído.');
  } catch (e) {
    log('ERRO:', e.message);
    if (['login_required', 'login_recusado', 'config'].includes(e.code) && process.env.PBI_FALLBACK_PC === '1') {
      pbiComum.saidaFallback();
      await status({ state: 'running', step: 0, stepTxt: 'O login pela nuvem não foi liberado (' + e.message + ') — tentando no PC principal, que precisa estar ligado.', lastError: e.message, errorCode: 'nuvem_recusada' });
      return;
    }
    if (['login_required', 'login_recusado'].includes(e.code) && !process.env.PBI_SESSION && !DRY_RUN && pbiComum.pedirLoginNoPC(AUTH_DIR, 'rede')) {
      log('Pedido de login entregue ao vigia (a janela de login abre no PC principal).');
      await status({ state: 'running', step: 0, stepTxt: 'Login do Power BI vencido — a janela de login abriu no PC principal. Entre na conta e o BI REDE roda de novo sozinho.', lastError: '', errorCode: 'pc_login' });
      return;
    }
    await status({ state: 'error', stepTxt: 'Erro', lastRunCompletedAt: new Date().toISOString(), lastRunConclusion: 'failure', lastError: e.message, errorCode: e.code || '' });
    process.exitCode = 1;
  } finally { await pbiComum.fechar(browser); pararVigia(); }
}

if (require.main === module) rodada();
module.exports = { montarBaseRede, exportar };
