/**
 * Agente do botão "BI ENC" (B2B Encerrados). Relatório novo desde 2026-12-20 (roteiro do usuário):
 * app "Indicadores B2B - Brasil" › Reparos B2B › "[Reparos] B2B v5_AIR".
 *   1. página "Analítico": ajusta os filtros (Regional MA, PA, PI E AP; Status Concluído; todos os meses;
 *      demais "Todos"), aba "Encerrados" › exporta "Atividades encerradas" (um por chamado pai; tem o
 *      tempo_cmo, mas só do AIR);
 *   2. página "Analítico: chamados", aba "Encerrados" › exporta "Chamados encerrados" (ano inteiro, um por
 *      chamado, com o histórico do Atrix);
 *   3. junta as duas pelo chamado pai e roda o procEnc() do próprio painel: tempo_cmo, ou tempo_total quando
 *      o chamado não tem tempo_cmo, gravando em data/sync-state.json só o Encerrados.
 * Todos os meses do ano (pedido do usuário, 2026-12-20). De jan a nov/2026 o tempo do histórico Atrix vem de
 * data/enc-historico-tempo.json (protocolo → horas, copiado da base do relatório anterior salva em 04/12):
 * o relatório novo só tem o tempo total nesses meses (escolha do usuário, 2026-12-20).
 * Sessão do Power BI: a mesma do BI do Abertos. Nunca digita credenciais.
 */
const { chromium } = require('playwright');
const https = require('https');
const path  = require('path');
const fs    = require('fs');
const os    = require('os');
const zlib  = require('zlib');

const REPORT_URL = process.env.PBI_ENC_URL || 'https://app.powerbi.com/groups/me/apps/eafd5bdd-0f37-4837-9ab2-2e50f0f5092f/reports/3fe74383-86ba-4c38-afc5-c9671b26e662/b87ef47d737d39cf5ff2?ctid=7ebaa467-3ace-4a9c-ad91-4e84933a6607&experience=power-bi&clientSideAuth=0'; /* Analítico */
const REGIONAL   = process.env.PBI_ENC_REGIONAL || 'MA, PA, PI E AP';
const PRONTO     = '[aria-label*="Navegação na página"]';
const AUTH_DIR   = process.env.PBI_AUTH_DIR || 'D:\\JarvisRunner\\pbi-auth';
const STATE_FILE = path.join(AUTH_DIR, 'state.json');
const PANEL_FILE = process.env.PBI_PANEL_FILE || path.join(__dirname, '..', 'painel_jarvis.html');
const DRY_RUN    = process.env.PBI_DRY_RUN === '1';
const OUT_SYNC   = process.env.PBI_OUT_SYNC || '';
const GH_TOKEN   = process.env.GITHUB_TOKEN  || '';
const GH_REPO    = process.env.GITHUB_REPO   || 'iatimcll-blip/Acompanhamento-Jarvis';
const GH_BRANCH  = process.env.GITHUB_BRANCH || 'main';
const pbiComum = require('./pbi_comum');
const HIST_FILE  = path.join(__dirname, '..', 'data', 'enc-historico-tempo.json');
const STATUS_FILE = 'data/pbi-enc-status.json';
const SYNC_FILE   = 'data/sync-state.json';
const PASSOS = 8;
const COLS_ATIVIDADES = ['id_chamado_pai','data_conclusao','tempo_cmo','origem_registro'];
const COLS_CHAMADOS = ['id_chamado','id_chamado_pai','cliente','data_abertura','data_conclusao','tempo_total','cidade','uf','tecnico','reincidente','origem_registro'];

const log = (...a) => console.log(new Date().toLocaleTimeString('pt-BR'), ...a);

function ghRequest(method, urlPath, bodyObj) {
  return new Promise((resolve, reject) => {
    const body = bodyObj ? JSON.stringify(bodyObj) : null;
    const req = https.request({
      hostname: 'api.github.com', path: urlPath, method,
      headers: {
        ...(GH_TOKEN ? { Authorization: `Bearer ${GH_TOKEN}` } : {}),
        Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'jarvis-pbi-enc-agent',
        ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {})
      }
    }, res => {
      let data = '';
      res.on('data', d => (data += d));
      res.on('end', () => {
        if (res.statusCode === 404) return resolve({ notFound: true });
        if (res.statusCode >= 400) return reject(new Error(`GitHub ${res.statusCode}: ${data.slice(0, 200)}`));
        try { resolve(JSON.parse(data)); } catch { resolve(data); }
      });
    });
    req.on('error', reject);
    req.setTimeout(120000, () => req.destroy(new Error('O GitHub não respondeu em 2 min.')));
    if (body) req.write(body);
    req.end();
  });
}
async function ghPut(filePath, buffer, message) {
  for (let t = 1; t <= 3; t++) {
    try {
      const r = await ghRequest('GET', `/repos/${GH_REPO}/contents/${filePath}?ref=${GH_BRANCH}&t=${Date.now()}`);
      const body = { message, content: buffer.toString('base64'), branch: GH_BRANCH };
      if (!r.notFound && r.sha) body.sha = r.sha;
      return await ghRequest('PUT', `/repos/${GH_REPO}/contents/${filePath}`, body);
    } catch (e) { if (t === 3) throw e; await new Promise(r => setTimeout(r, 1500)); }
  }
}
let statusAtual = {};
async function status(patch) {
  statusAtual = { ...statusAtual, ...patch, updatedAt: new Date().toISOString() };
  if (patch.stepTxt) log('»', patch.stepTxt);
  if (DRY_RUN || !GH_TOKEN) return;
  try { await ghPut(STATUS_FILE, Buffer.from(JSON.stringify(statusAtual, null, 2)), `chore: status agente BI ENC (${statusAtual.state})`); }
  catch (e) { log('aviso: status não publicado:', e.message); }
}

function sessao() {
  pbiComum.carregarSessao(AUTH_DIR, STATE_FILE, log);
  if (!fs.existsSync(STATE_FILE) && process.env.GITHUB_ACTIONS) throw Object.assign(new Error('O secret PBI_SESSION não está configurado no GitHub — o agente na nuvem não consegue abrir a sessão do Power BI.'), { code: 'config' });
  if (!fs.existsSync(STATE_FILE)) throw Object.assign(new Error('Sessão do Power BI não configurada — é preciso fazer o login do Power BI.'), { code: 'login_required' });
}

/* (2026-11-12) Avisos do Power BI na frente do relatório (ex.: "Suas avaliações gratuitas do Microsoft
   Fabric e do Power BI terminam em N dias") bloqueavam o clique nas barras — o Total não mudava e a rodada
   falhava. O aviso só fecha marcando "Entendo que itens… serão excluídos", que é um reconhecimento em nome
   da conta do usuário: o agente NÃO marca nada. Tenta Esc e, se continuar, só ESCONDE o aviso nesta sessão
   automática (nada muda na conta nem no relatório). */
async function fecharAvisos(page) {
  for (let t = 0; t < 2; t++) {
    const tem = await page.evaluate(() => [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], mat-dialog-container, .cdk-overlay-pane')]
      .some(d => d.getBoundingClientRect().width > 50 && /avalia[cç][õo]es gratuitas|trial|Fabric|Comprar o Fabric|licen[cç]a/i.test(d.innerText || ''))).catch(() => false);
    if (!tem) return false;
    if (t === 0) { await page.keyboard.press('Escape').catch(() => {}); await page.waitForTimeout(800); continue; }
    const n = await page.evaluate(() => {
      let n = 0;
      document.querySelectorAll('[role="dialog"], [role="alertdialog"], mat-dialog-container, .cdk-overlay-pane').forEach(d => {
        if (/avalia[cç][õo]es gratuitas|trial|Fabric|Comprar o Fabric|licen[cç]a/i.test(d.innerText || '')) { (d.closest('.cdk-overlay-pane') || d).style.display = 'none'; n++; }
      });
      document.querySelectorAll('.cdk-overlay-backdrop').forEach(b => { b.style.display = 'none'; b.style.pointerEvents = 'none'; });
      return n;
    }).catch(() => 0);
    log('Aviso do Power BI escondido nesta sessão (sem marcar nada):', n);
    await page.waitForTimeout(500);
    return true;
  }
  return true;
}
/* ── filtros (segmentações) ──
   Cada filtro é um combobox com aria-label = título; a lista é virtualizada (role=option + aria-checked). */
const filtro = (page, titulo) => page.locator('[role="combobox"][aria-label="' + titulo + '"]:visible').first();
const textoFiltro = async (page, titulo) => (await filtro(page, titulo).innerText({ timeout: 20000 })).replace(/\s+/g, ' ').trim();
/* O Escape NÃO fecha a lista de um filtro do Power BI (ela fica aberta e as opções dela passam a ser tratadas como
   as do filtro seguinte — foi o que desmarcava o Status). Fecha clicando numa área neutra do relatório. */
async function fecharListas(page) {
  for (let t = 0; t < 4 && (await page.locator('[role="option"]:visible').count()); t++) {
    await page.mouse.click(700, 120); await page.waitForTimeout(1200);
  }
}
async function ajustarFiltro(page, titulo, quer) {
  const cx = filtro(page, titulo);
  /* fecha qualquer lista aberta (a do filtro anterior): senão as opções dela entram aqui e são desmarcadas */
  await fecharListas(page); await page.waitForTimeout(1200);
  /* às vezes o primeiro clique só fecha a lista anterior: clica até as opções aparecerem */
  for (let t = 0; t < 3 && !(await page.locator('[role="option"]:visible').count()); t++) { await cx.click(); await page.waitForTimeout(2500); }
  /* a lista reabre onde parou: volta ao começo */
  for (let t = 0; t < 6; t++) { await page.locator('[role="option"]:visible').first().evaluate(e => e.scrollIntoView({ block: 'end' }), null, { timeout: 5000 }).catch(() => {}); await page.waitForTimeout(400); }
  const vistos = new Set();
  for (let volta = 0; volta < 12; volta++) {
    const itens = await page.locator('[role="option"]:visible').evaluateAll(els => els.map(e => ({ n: (e.getAttribute('title') || e.innerText || '').trim(), c: e.getAttribute('aria-checked') || e.getAttribute('aria-selected') })));
    const novos = itens.filter(i => i.n && !/^Selecionar tudo$/i.test(i.n) && !vistos.has(i.n));
    if (!novos.length) break;
    for (const i of novos) {
      vistos.add(i.n);
      if (quer(i.n) === (i.c === 'true')) continue;
      await page.locator('[role="option"]:visible').filter({ hasText: new RegExp('^\\s*' + i.n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$') }).first().click({ modifiers: ['Control'] });
      await page.waitForTimeout(900);
    }
    /* a lista é virtualizada e a roda do mouse não a rola: leva o último item visível ao topo */
    await page.locator('[role="option"]:visible').last().evaluate(e => e.scrollIntoView({ block: 'start' })); await page.waitForTimeout(1200);
  }
  if (!vistos.size) throw new Error('O filtro "' + titulo + '" abriu sem opções (o relatório mudou?).');
  await fecharListas(page); await page.waitForTimeout(2500);
}
/* Seleciona UMA opção só (clique simples = seleção exclusiva no Power BI). Funciona a partir de "Todos" ou de
   qualquer outra seleção; o ajuste por Ctrl+clique não bastava quando o relatório abria com tudo marcado. */
async function selecionarUnico(page, titulo, nome) {
  const cx = filtro(page, titulo);
  const alvo = page.locator('[role="option"]:visible').filter({ hasText: new RegExp('^\\s*' + nome.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*$') });
  await page.waitForTimeout(3000); /* o relatório recarrega depois de cada filtro */
  for (let tent = 0; tent < 4; tent++) {
    /* fecha qualquer lista que tenha ficado aberta (a do filtro anterior) antes de abrir esta */
    await fecharListas(page); await page.waitForTimeout(1000);
    await cx.click(); await page.waitForTimeout(2500);
    if (!(await page.locator('[role="option"]:visible').count())) continue;
    for (let t = 0; t < 6; t++) { await page.locator('[role="option"]:visible').first().evaluate(e => e.scrollIntoView({ block: 'end' }), null, { timeout: 5000 }).catch(() => {}); await page.waitForTimeout(300); }
    for (let volta = 0; volta < 14 && !(await alvo.count()); volta++) {
      await page.locator('[role="option"]:visible').last().evaluate(e => e.scrollIntoView({ block: 'start' })); await page.waitForTimeout(900);
    }
    if (await alvo.count()) {
      await alvo.first().click();
      await page.waitForTimeout(1500);
      await fecharListas(page); await page.waitForTimeout(3000);
      if (await textoFiltro(page, titulo) === nome) return; /* senão o clique não pegou: tenta de novo */
      log('Filtro "' + titulo + '" ficou em "' + (await textoFiltro(page, titulo)) + '" — tentando de novo (' + (tent + 1) + ').');
    }
  }
  throw new Error('A opção "' + nome + '" não apareceu no filtro "' + titulo + '" (o relatório mudou?).');
}
async function prepararFiltros(page, comMes) {
  const estado = async (q) => log('Filtros após ' + q + ': Regional="' + await textoFiltro(page, 'Regional') + '", Status="' + await textoFiltro(page, 'Status') + '"');
  await estado('abrir');
  if (await textoFiltro(page, 'Regional') !== REGIONAL) await selecionarUnico(page, 'Regional', REGIONAL);
  if (await textoFiltro(page, 'Status') !== 'Concluído') await selecionarUnico(page, 'Status', 'Concluído');
  await estado('Status');
  await estado('Regional');
  for (const t of ['Cluster', 'Gerente', 'Departamento', 'Cliente', 'Segmento']) {
    if (await filtro(page, t).count() && await textoFiltro(page, t) !== 'Todos') {
      await filtro(page, t).click(); await page.waitForTimeout(2000);
      await page.locator('[role="option"]:visible').filter({ hasText: /^\s*Selecionar tudo\s*$/ }).first().click();
      await page.waitForTimeout(1500); await fecharListas(page); await page.waitForTimeout(2000);
      if (await textoFiltro(page, t) !== 'Todos') throw new Error('Não consegui deixar o filtro "' + t + '" em Todos.');
    }
  }
  await estado('demais filtros');
  /* meses: "Todos" ou todos marcados, menos "(Em branco)" */
  if (comMes) {
    const nomeMes = await page.locator('[role="combobox"][aria-label="Mês/Ano"]:visible').count() ? 'Mês/Ano' : 'Mês';
    if (await textoFiltro(page, nomeMes) !== 'Todos') await ajustarFiltro(page, nomeMes, n => /^[a-zç]{3}\/\d{2}$/i.test(n));
  }
  const rg = await textoFiltro(page, 'Regional'), stt = await textoFiltro(page, 'Status');
  if (rg !== REGIONAL || stt !== 'Concluído') throw new Error('Os filtros Regional/Status não ficaram como o roteiro (Regional: "' + rg + '", Status: "' + stt + '") — parei sem baixar.');
}

async function cartao(page, prefixo) {
  const l = await page.locator('svg[aria-label^="' + prefixo + ' "]').first().getAttribute('aria-label', { timeout: 30000 });
  const n = parseInt(String(l).slice(prefixo.length).replace(/[^\d]/g, ''), 10);
  return isNaN(n) ? null : n;
}
async function lerAtualizadoEm(page) {
  const re = 'Atualizado em[\\s:]*(\\d{2}/\\d{2}/\\d{4}(?:\\s+\\d{2}:\\d{2})?)';
  const h = await page.waitForFunction(re => {
    const t = [document.body.innerText, ...[...document.querySelectorAll('[aria-label*="Atualizado em"]')].map(e => e.getAttribute('aria-label') + ' ' + e.textContent)].join('\n');
    const m = t.match(new RegExp(re, 'i'));
    return m ? m[1].replace(/\s+/g, ' ') : null;
  }, re, { timeout: 20000 }).catch(() => null);
  return h ? h.jsonValue() : '';
}
async function abrirAba(page, titulo) {
  await page.locator('visual-container:has([aria-label*="Navegador - escolha a lista"]) [role="button"]').filter({ hasText: /^\s*Encerrados\s*$/ }).first().click();
  await page.locator('visual-container').filter({ hasText: titulo }).locator('[role="columnheader"]').first().waitFor({ timeout: 90000 });
  await page.waitForTimeout(5000);
}
async function exportarTabela(page) {
  const cab = await page.locator('[role="columnheader"]:visible').nth(2).boundingBox();
  if (!cab) throw new Error('A tabela não apareceu (o relatório mudou?).');
  await page.mouse.move(cab.x + cab.width / 2, cab.y + cab.height / 2);
  await page.mouse.move(cab.x + cab.width / 2 + 40, cab.y + cab.height / 2 + 30);
  await page.waitForTimeout(1500);
  const mais = page.locator('[aria-label="Mais opções"]:visible, [aria-label="More options"]:visible');
  if (!(await mais.count())) throw new Error('Botão "Mais opções" da tabela não apareceu (o relatório mudou?).');
  let alvo = mais.first(), maxX = -1;
  for (let i = 0; i < await mais.count(); i++) { const bb = await mais.nth(i).boundingBox(); if (bb && bb.x > maxX) { maxX = bb.x; alvo = mais.nth(i); } }
  await alvo.click();
  await page.getByText('Exportar dados', { exact: true }).first().click();
  await page.getByText('Dados com layout atual', { exact: true }).first().click({ timeout: 8000 }).catch(() => {});
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 240000 }),
    page.getByRole('button', { name: /^Exportar$/ }).last().click()
  ]);
  const tmp = path.join(os.tmpdir(), 'pbi_enc_' + Date.now() + '.xlsx');
  await download.saveAs(tmp);
  const b64 = fs.readFileSync(tmp).toString('base64');
  try { fs.unlinkSync(tmp); } catch (_) {}
  log('Arquivo exportado:', download.suggestedFilename());
  return b64;
}

async function exportar(browser) {
  sessao();
  const ctx = await browser.newContext({ storageState: STATE_FILE, acceptDownloads: true, viewport: { width: 1366, height: 768 }, locale: 'pt-BR' });
  const page = await ctx.newPage();
  try {
    await status({ step: 1, stepTxt: 'Abrindo o relatório B2B v5_AIR' });
    await page.goto(REPORT_URL, { waitUntil: 'commit', timeout: 120000 });
    let ok = await pbiComum.aguardarRelatorio(page, 150000, PRONTO);
    /* só conta como expirada se aparecer o FORMULÁRIO de login (a passagem do SSO silencioso não é expiração) */
    if (ok === 'login') ok = await pbiComum.resolverLogin(page, { url: REPORT_URL, botao: 'BI ENC', status, ctx, stateFile: STATE_FILE, prazo: 150000, log, pronto: PRONTO });
    if (ok !== 'ok') throw new Error('O relatório não carregou em 2,5 min.');
    await pbiComum.salvarSessao(ctx, STATE_FILE, log);
    await page.locator('[role="columnheader"]').first().waitFor({ timeout: 90000 });
    await page.waitForTimeout(4000);
    await fecharAvisos(page);

    /* "Atualizado em" do canto inferior esquerdo do relatório: vai para o "Reparo mais recente" do painel */
    const biAtualizado = await lerAtualizadoEm(page);
    log('BI atualizado em:', biAtualizado || '(não encontrado)');
    await status({ step: 2, stepTxt: 'Conferindo os filtros (Analítico)' });
    await prepararFiltros(page, true);
    await status({ step: 3, stepTxt: 'Abrindo "Atividades encerradas"' });
    await fecharAvisos(page);
    await abrirAba(page, 'Atividades encerradas');
    await status({ step: 4, stepTxt: 'Exportando as atividades encerradas' });
    const atividades = await exportarTabela(page);

    await status({ step: 5, stepTxt: 'Abrindo "Analítico: chamados"' });
    await page.locator('[aria-label*="Ir para Analítico: chamados"]').first().click();
    await page.locator('[aria-label*="Cartão - Chamados encerrados"]').first().waitFor({ timeout: 90000 });
    await page.waitForTimeout(4000);
    await fecharAvisos(page);
    await prepararFiltros(page, true);
    await abrirAba(page, 'Chamados encerrados');
    const totalCartao = await cartao(page, 'Chamados Listados Encerrados');
    await status({ step: 6, stepTxt: 'Exportando os chamados do ano (' + totalCartao + ')', totalFiltrado: totalCartao });
    const chamados = await exportarTabela(page);
    await pbiComum.salvarSessao(ctx, STATE_FILE, log);
    return { atividades, chamados, totalCartao, biAtualizado };
  } catch (e) {
    try { await page.screenshot({ path: path.join(AUTH_DIR, 'erro_enc.png') }); } catch (_) {}
    throw e;
  } finally { await pbiComum.fechar(ctx); }
}

/* ── Aplica na sincronização com o próprio painel (procEnc) ─────────────────── */
async function lerSyncState() {
  const r = await ghRequest('GET', `/repos/${GH_REPO}/contents/${SYNC_FILE}?ref=${GH_BRANCH}&t=${Date.now()}`);
  if (r.notFound) throw new Error('data/sync-state.json não encontrado');
  let b64 = r.content;
  if (!b64) { const bl = await ghRequest('GET', `/repos/${GH_REPO}/git/blobs/${r.sha}`); b64 = bl.content; }
  const raw = JSON.parse(Buffer.from(String(b64).replace(/\n/g, ''), 'base64').toString('utf8'));
  const st = raw && raw.z === 1 ? JSON.parse(zlib.gunzipSync(Buffer.from(raw.d, 'base64')).toString('utf8')) : raw;
  return { sha: r.sha, st };
}
async function montarBaseEnc(browser, estado, ex, nomeArquivo) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.route(/^https?:/, r => /raw\.githubusercontent\.com/.test(r.request().url()) ? r.continue() : r.abort());
  try {
    await page.goto('file:///' + path.resolve(PANEL_FILE).split(path.sep).join('/'), { waitUntil: 'load', timeout: 90000 });
    await page.waitForFunction(() => typeof XLSX !== 'undefined' && typeof procEnc === 'function' && typeof applyState === 'function', null, { timeout: 60000 });
    await page.waitForTimeout(1500);
    /* estado e resultado vão como TEXTO (como objeto, a conversão trava — ver pbi_export.js) */
    return JSON.parse(await pbiComum.comPrazo(page.evaluate(({ estadoJson, atividades, chamados, nomeArquivo, colsA, colsC, hist }) => {
      window.saveState = () => {}; window.saveGhState = async () => false; window._ghToast = () => {}; window.autoSyncAfterBaseUpload = () => {};
      applyState(JSON.parse(estadoJson), 'agente BI ENC');
      const ler = b64 => {
        const wb = XLSX.read(Uint8Array.from(atob(b64), c => c.charCodeAt(0)), { type: 'array' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const cab = (XLSX.utils.sheet_to_json(ws, { header: 1 })[0] || []).map(String);
        const linhas = XLSX.utils.sheet_to_json(ws, { defval: '' });
        /* o export termina com as linhas "Total" e "Filtros aplicados:" */
        const rod = linhas.find(r => /^Filtros aplicados/i.test(String(r[cab[0]])));
        return { cab, linhas, filtros: String(rod ? rod[cab[0]] : '') };
      };
      const A = ler(atividades), C = ler(chamados);
      const faltam = [...colsA.filter(c => !A.cab.includes(c)), ...colsC.filter(c => !C.cab.includes(c))];
      if (faltam.length) return JSON.stringify({ faltam });
      const num = v => /^-?\d+$/.test(String(v).trim()); /* histórico do Atrix: id negativo */
      const atrix = r => /atrix/i.test(r.origem_registro);
      const cmo = new Map(A.linhas.filter(r => num(r.id_chamado_pai)).map(r => [String(r.id_chamado_pai).trim(), r.tempo_cmo]));
      const rows = C.linhas.filter(r => num(r.id_chamado));
      const paiDe = r => String(r.id_chamado_pai || r.id_chamado).trim();
      const air = new Set(), pais = new Set();
      rows.forEach(r => { const p = paiDe(r); pais.add(p); r.tempo_cmo = cmo.has(p) ? cmo.get(p) : ''; if (!atrix(r)) air.add(p); });
      const airSemAtividade = [...air].filter(p => !cmo.has(p)).length;
      /* jan–nov/2026 sem tempo_cmo: tempo da base antiga, pelo protocolo do Atrix */
      const antes = r => { const d = encXlData(r.data_conclusao), x = d && parseOpeningDate(d); return !!x && encIso(x) < '2026-12-01'; };
      let doHistorico = 0, semHistorico = 0;
      rows.forEach(r => {
        if (r.tempo_cmo !== '' || !antes(r)) return;
        const t = hist[String(r.ticket_atrix || '').trim()];
        if (t === undefined) { semHistorico++; return; }
        r.tempo_cmo = t; doHistorico++;
      });
      procEnc(rows, nomeArquivo);
      const b = buildState();
      const ult = dEnc.map(d => d.fechadoEm).filter(Boolean).sort().pop() || '';
      return JSON.stringify({ dEnc: b.dEnc, lastEncAt: b.lastEncAt, lastEncBaseAt: b.lastEncBaseAt, lastEncFile: b.lastEncFile, n: dEnc.length, linhas: rows.length,
        pais: pais.size, air: air.size, airSemAtividade, doHistorico, semHistorico, filtrosA: A.filtros, filtrosC: C.filtros, ult, meses: [...new Set(dEnc.map(d => d.mes).filter(Boolean))].sort() });
    }, { estadoJson: JSON.stringify(estado), atividades: ex.atividades, chamados: ex.chamados, nomeArquivo, colsA: COLS_ATIVIDADES, colsC: COLS_CHAMADOS, hist: JSON.parse(fs.readFileSync(HIST_FILE, 'utf8')) }), 6 * 60000, 'montar a base no painel'));
  } finally { await ctx.close(); }
}
/* rodapé "Filtros aplicados:" do export: só podem existir Situação, Status, Regional e Mês/Ano */
function conferirFiltros(txt) {
  const l = String(txt).split('\n').slice(1).map(x => x.trim()).filter(Boolean);
  if (!l.includes('Status é Concluído')) return 'Status';
  if (!l.includes('Regional é ' + REGIONAL)) return 'Regional';
  const outro = l.find(x => !/^(Situação|Status|Regional|Mês|Mês\/Ano|Chamados Listados) /.test(x));
  return outro ? outro.slice(0, 60) : '';
}
async function aplicarNoSync(browser, ex, fileAt) {
  const d = new Date(fileAt);
  const nome = 'Power BI (botão BI ENC) ' + d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' }) + ' ' + d.toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' });
  const ini = await lerSyncState();
  if (ini.st.lastEncBaseAt && ini.st.lastEncBaseAt > fileAt) throw new Error('Uma base do B2B Encerrados mais nova foi anexada durante a rodada — mantida, nada foi alterado.');
  const base = await montarBaseEnc(browser, ini.st, ex, nome);
  if (base.faltam) throw new Error('As tabelas exportadas não têm as colunas esperadas: ' + base.faltam.join(', ') + ' — nada foi alterado.');
  log('Painel montou', base.n, 'chamados pai de', base.pais, '| linhas', base.linhas, '| AIR', base.air, 'sem atividade', base.airSemAtividade, '| meses', base.meses.join(' '));
  log('Tempo de jan–nov pelo histórico:', base.doHistorico, 'linhas | sem histórico (tempo total):', base.semHistorico);
  if (base.doHistorico < (base.doHistorico + base.semHistorico) * 0.9) throw new Error('O histórico de jan–nov não casou com os chamados (' + base.doHistorico + ' de ' + (base.doHistorico + base.semHistorico) + ') — nada foi alterado.');
  log('Filtros dos exports:', JSON.stringify([base.filtrosA, base.filtrosC]));
  const errado = conferirFiltros(base.filtrosA) || conferirFiltros(base.filtrosC);
  if (errado) throw new Error('O export saiu com filtros diferentes do roteiro (' + errado + ') — nada foi alterado.');
  if (base.linhas !== ex.totalCartao) throw new Error(`O arquivo exportado tem ${base.linhas} chamados, mas o cartão do relatório mostra ${ex.totalCartao} — nada foi alterado.`);
  if (base.airSemAtividade > base.air * 0.02) throw new Error(`${base.airSemAtividade} chamados do AIR ficaram sem o tempo CMO (confira os filtros do relatório) — nada foi alterado.`);
  if (!Array.isArray(base.dEnc) || !base.dEnc.length) throw new Error('O painel não gerou nenhum chamado a partir do export — nada foi alterado.');
  const ticket = ex.biAtualizado || '';
  for (let t = 1; t <= 4; t++) {
    const { sha, st } = await lerSyncState(); /* relê sempre antes de gravar: só os campos do Encerrados mudam */
    if (st.lastEncBaseAt && st.lastEncBaseAt > base.lastEncBaseAt) throw new Error('Uma base do B2B Encerrados mais nova foi anexada durante a rodada — mantida, nada foi alterado.');
    Object.assign(st, { dEnc: base.dEnc, lastEncAt: base.lastEncAt, lastEncBaseAt: base.lastEncBaseAt, lastEncFile: base.lastEncFile,
      encPbiAplicadoAt: fileAt, savedAt: new Date().toISOString(),
      /* presa à base: o painel só mostra enquanto esta for a base carregada */
      encPbiTicket: { v: ticket, base: base.lastEncBaseAt, at: fileAt } });
    const conteudo = Buffer.from(JSON.stringify({ z: 1, d: zlib.gzipSync(Buffer.from(JSON.stringify(st), 'utf8')).toString('base64') }), 'utf8');
    if (DRY_RUN) { if (OUT_SYNC) fs.writeFileSync(OUT_SYNC, conteudo); log('(teste) sync-state montado:', base.n, 'chamados,', conteudo.length, 'bytes'); return base; }
    try {
      await ghRequest('PUT', `/repos/${GH_REPO}/contents/${SYNC_FILE}`, { message: 'sync: base B2B Encerrados via botão BI ENC (' + base.n + ' chamados)', content: conteudo.toString('base64'), sha, branch: GH_BRANCH });
      log('Base do Encerrados aplicada na sincronização para todos os aparelhos:', base.n, 'chamados.');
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
  const pararVigia = pbiComum.vigiarRodada(msg => status({ state: 'error', stepTxt: 'Erro', lastRunCompletedAt: new Date().toISOString(), lastRunConclusion: 'failure', lastError: msg, errorCode: 'prazo' }), () => statusAtual.state === 'running', log);
  await status({ state: 'running', step: 0, stepTxt: 'Iniciando o agente do BI ENC', lastRunStartedAt: new Date().toISOString(), lastRunCompletedAt: '', lastRunConclusion: '', lastError: '', errorCode: '', aplicadoNoSync: false });
  const browser = await chromium.launch({ headless: process.env.PBI_HEADED !== '1', args: ['--no-sandbox', '--disable-dev-shm-usage'], ...(process.env.PBI_CHROME ? { executablePath: process.env.PBI_CHROME } : {}) });
  try {
    const ex = await exportar(browser);
    await status({ step: 7, stepTxt: 'Conferindo o export e montando a base no painel' });
    const fileAt = new Date().toISOString();
    await status({ step: 8, stepTxt: 'Sincronizando a base para todos os aparelhos' });
    const base = await aplicarNoSync(browser, ex, fileAt);
    await status({
      state: 'online', step: 9, stepTxt: 'Concluído', lastRunCompletedAt: new Date().toISOString(), lastRunConclusion: 'success',
      totalFiltrado: base.pais, linhasExportadas: base.linhas, chamadosPainel: base.n,
      mesDe: base.meses[0] || '', mesAte: base.meses[base.meses.length - 1] || '', arquivoExportado: 'Atividades + Chamados encerrados', fileAt, aplicadoNoSync: !DRY_RUN, ticketRecente: ex.biAtualizado || ''
    });
    log('Concluído.');
  } catch (e) {
    log('ERRO:', e.message);
    /* reserva (2026-11-30): só se a Microsoft não liberar o login pela nuvem a rodada vai para o PC. Publica
       'running' em vez de erro para o painel seguir acompanhando, e sai com sucesso. */
    if (['login_required', 'login_recusado', 'config'].includes(e.code) && process.env.PBI_FALLBACK_PC === '1') {
      pbiComum.saidaFallback();
      await status({ state: 'running', step: 0, stepTxt: 'O login pela nuvem não foi liberado (' + e.message + ') — tentando no PC principal, que precisa estar ligado.', lastError: e.message, errorCode: 'nuvem_recusada' });
      return;
    }
    /* 2026-11-26: login vencido no PC → o vigia (sessão do usuário) abre a janela de login sozinho e
       dispara o BI ENC de novo depois do login. O painel segue acompanhando. */
    if (['login_required', 'login_recusado'].includes(e.code) && !process.env.PBI_SESSION && !DRY_RUN && pbiComum.pedirLoginNoPC(AUTH_DIR, 'enc')) {
      log('Pedido de login entregue ao vigia (a janela de login abre no PC principal).');
      await status({ state: 'running', step: 0, stepTxt: 'Login do Power BI vencido — a janela de login abriu no PC principal. Entre na conta e o BI ENC roda de novo sozinho.', lastError: '', errorCode: 'pc_login' });
      return;
    }
    await status({ state: 'error', stepTxt: 'Erro', lastRunCompletedAt: new Date().toISOString(), lastRunConclusion: 'failure', lastError: e.message, errorCode: e.code || '' });
    process.exitCode = 1;
  } finally { await pbiComum.fechar(browser); pararVigia(); }
}

if (require.main === module) rodada();
module.exports = { aplicarNoSync, selecionarUnico, ajustarFiltro, prepararFiltros, conferirFiltros };
