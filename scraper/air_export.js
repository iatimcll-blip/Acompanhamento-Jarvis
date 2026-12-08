/**
 * Agente do botão "AIR" (B2B Open (AIR)) — pedido do usuário 2026-12-07.
 *
 * Repete no AIR os passos do prompt (Prompt-AIR_B2B.txt) e entrega a base ao painel:
 *   1. abre https://air.sumicity.net.br/logistica/ com o perfil do agente (já logado);
 *   2. clica em "Carregar Chamados", abre o formulário de busca (lupa) e aplica os filtros;
 *   3. clica em "Filtrar", exporta com "5000 registros" e confirma;
 *   4. lê o CSV baixado e mantém SÓ as 12 colunas que o painel usa para importar
 *      (PROTOCOLO, DATA/HORA_ABERTURA, CLASSIFICACAO, STATUS, FILA, UF, CIDADE, CONTRATO,
 *      CLIENTE, LOGRADOURO, BAIRRO). CNPJ, telefone e técnico NÃO vão para o repositório;
 *   5. grava o CSV em data/sync-state.json (campos airCsv / airCsvAt / lastAirBaseAt) — o
 *      painel de cada aparelho importa a base sozinho ao sincronizar;
 *   6. registra o andamento em data/air-runner-status.json (lido pelo Worker "air_status").
 *
 * Login: o agente NUNCA digita credenciais. A pessoa entra no AIR uma vez, pelo comando
 *   node air_export.js --login
 * que abre uma janela no perfil do agente (AIR_PROFILE_DIR). Depois disso a sessão fica salva.
 * Se a sessão expirar, a rodada termina com erro "login_required" e o painel avisa.
 *
 * Variáveis: GITHUB_TOKEN, GITHUB_REPO, GITHUB_BRANCH (padrão main), AIR_PROFILE_DIR,
 *            AIR_HEADED=1 (mostra a janela para depurar), AIR_DOWNLOAD_DIR (pasta temporária).
 */
const { chromium } = require('playwright');
const https = require('https');
const path = require('path');
const fs = require('fs');
const os = require('os');
const zlib = require('zlib');

const AIR_URL = 'https://air.sumicity.net.br/logistica/';
const PROFILE_DIR = process.env.AIR_PROFILE_DIR || path.join(os.homedir(), 'JarvisAir', 'perfil');
const HEADED = process.env.AIR_HEADED === '1';
const GH_TOKEN = process.env.GITHUB_TOKEN || '';
const GH_REPO = process.env.GITHUB_REPO || '';
const GH_BRANCH = process.env.GITHUB_BRANCH || 'main';
const SYNC_FILE = 'data/sync-state.json';
const STATUS_FILE = 'data/air-runner-status.json';
const LIMITE_EXPORT = '5000';

/* Colunas do CSV do AIR que o painel usa para importar (nomes em minúsculas, como vêm do AIR). */
const COLUNAS = ['protocolo', 'data_abertura', 'hora_abertura', 'classificacao', 'status', 'fila', 'uf', 'cidade', 'contrato', 'cliente', 'logradouro', 'bairro'];

/* Filtros do prompt (Prompt-AIR_B2B.txt). */
const FILA = ['CMO - REPARO B2B', 'CMO - REPARO CORRETIVO B2B', 'REPARO SWAP PROPRIO', 'REPARO SWAP TERCEIROS', 'REDE EXTERNA B2B', 'COP REDE B2B', 'CLIENTE B2B', 'O&M - MANUTENÇÃO DE REDE B2B', 'O&M - FALHA MASSIVA DE REDE B2B'];
const STATUS_LISTA = ['ABERTO', 'Aguardando Cliente', 'Atualizado pelo BDesk', 'Cancelado', 'Concluído', 'EM ABERTO | EM TRATATIVA', 'EM ABERTO | PENDENTE TRATATIVA', 'EM ESPERA / AGUARDA CRONOGRAMA CLIENTE', 'EM ESPERA | AGUARDANDO LIBERAÇÃO DE ACESSO', 'EM ESPERA | CLIENTE - AGENDA', 'EM ESPERA | CLIENTE - INFRAESTRUTURA', 'EM ESPERA | CLIENTE - VALIDAÇÃO', 'EM ESPERA | CLIENTE AUSENTE', 'EM ESPERA | PARCEIRO ACIONADO', 'EM ESPERA | PENDENCIA FINANCEIRA', 'EM ESPERA | PENDENTE AGENDAMENTO', 'EM ESPERA | PENDENTE CLIENTE', 'EM ESPERA | PENDENTE TERCEIROS', 'EM ESPERA | PENDENTE VALIDAÇÃO', 'EM PROGRESSO', 'EM PROGRESSO | AGENDADO', 'EM PROGRESSO | AGENDAMENTO PARCEIRO', 'EM PROGRESSO | ANALISAR RESPOSTA', 'EM PROGRESSO | EM VALIDACAO'];
const REGIONAIS_MARCAR = ['NORDESTE', 'R4', 'R5', 'R6', 'R7'];

/* ---------- GitHub (mesma API que o agente do BI usa) ---------- */
function ghRequest(method, pathUrl, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request({
      host: 'api.github.com', path: pathUrl, method,
      headers: { 'User-Agent': 'jarvis-air-agent', Accept: 'application/vnd.github+json', Authorization: `Bearer ${GH_TOKEN}`, ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
    }, res => {
      let txt = '';
      res.on('data', c => (txt += c));
      res.on('end', () => {
        if (res.statusCode === 404) return resolve({ notFound: true });
        if (res.statusCode >= 300) return reject(Object.assign(new Error(`GitHub ${res.statusCode}: ${txt.slice(0, 200)}`), { status: res.statusCode }));
        resolve(txt ? JSON.parse(txt) : {});
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function lerArquivo(filePath) {
  const r = await ghRequest('GET', `/repos/${GH_REPO}/contents/${filePath}?ref=${GH_BRANCH}&t=${Date.now()}`);
  if (r.notFound) return { sha: null, text: null };
  if (r.content) return { sha: r.sha, text: Buffer.from(r.content, 'base64').toString('utf8') };
  /* arquivo grande (>1 MB): a API de contents não devolve o conteúdo; lê pelo blob */
  const b = await ghRequest('GET', `/repos/${GH_REPO}/git/blobs/${r.sha}`);
  return { sha: r.sha, text: Buffer.from(b.content, 'base64').toString('utf8') };
}

async function escreverArquivo(filePath, conteudoBuffer, sha, mensagem) {
  return ghRequest('PUT', `/repos/${GH_REPO}/contents/${filePath}`, { message: mensagem, content: conteudoBuffer.toString('base64'), ...(sha ? { sha } : {}), branch: GH_BRANCH });
}

async function status(patch) {
  const atual = { state: 'running', updatedAt: new Date().toISOString(), ...patch };
  try {
    const { sha } = await lerArquivo(STATUS_FILE);
    await escreverArquivo(STATUS_FILE, Buffer.from(JSON.stringify(atual, null, 2), 'utf8'), sha, 'status AIR: ' + (atual.stepTxt || atual.state));
  } catch (e) { console.log('aviso: status não gravado:', e.message); }
}

/* ---------- CSV ---------- */
function lerCsv(texto) {
  const linhas = [];
  let campo = '', linha = [], aspas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (aspas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') aspas = false;
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === ',') { linha.push(campo); campo = ''; }
    else if (c === '\n') { linha.push(campo); linhas.push(linha); linha = []; campo = ''; }
    else if (c !== '\r') campo += c;
  }
  if (campo.length || linha.length) { linha.push(campo); linhas.push(linha); }
  return linhas.filter(l => l.length > 1 || (l[0] || '').trim() !== '');
}

function csvSomenteColunas(textoOriginal) {
  const linhas = lerCsv(textoOriginal);
  if (!linhas.length) return { csv: '', n: 0 };
  const cab = linhas[0].map(h => h.trim().toLowerCase());
  const idx = COLUNAS.map(c => cab.indexOf(c));
  const faltando = COLUNAS.filter((c, i) => idx[i] < 0);
  if (faltando.length) throw Object.assign(new Error('Colunas ausentes no export do AIR: ' + faltando.join(', ')), { code: 'colunas' });
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const corpo = linhas.slice(1).filter(l => (l[idx[0]] || '').trim() !== '').map(l => idx.map(i => q(l[i] || '')).join(','));
  return { csv: [COLUNAS.map(q).join(','), ...corpo].join('\n') + '\n', n: corpo.length };
}

/* ---------- Sessão do AIR ---------- */
async function abrirContexto(headless) {
  const downloadDir = process.env.AIR_DOWNLOAD_DIR || path.join(os.tmpdir(), 'jarvis-air-dl');
  fs.mkdirSync(downloadDir, { recursive: true });
  /* AIR_CDP_URL: anexa a um Chrome já aberto e logado no AIR (iniciado com --remote-debugging-port).
     Se não conseguir conectar, cai no perfil salvo do agente. */
  if (process.env.AIR_CDP_URL) {
    try {
      const browser = await chromium.connectOverCDP(process.env.AIR_CDP_URL, { timeout: 15000 });
      const ctx = browser.contexts()[0] || await browser.newContext();
      console.log('Usando o Chrome já logado em', process.env.AIR_CDP_URL);
      return { ctx, downloadDir, cdp: true };
    } catch (e) {
      console.log('Chrome com depuração não respondeu (' + e.message.split('\n')[0] + '); usando o perfil salvo.');
    }
  }
  fs.mkdirSync(PROFILE_DIR, { recursive: true });
  const ctx = await chromium.launchPersistentContext(PROFILE_DIR, { headless, channel: 'chrome', acceptDownloads: true, downloadsPath: downloadDir, viewport: { width: 1280, height: 900 } });
  return { ctx, downloadDir, cdp: false };
}

/* Na página de login do AIR, clica no botão azul "Entrar com login Alloha" (não preenche nada).
   Se o Alloha reconhecer a sessão da própria conta, o acesso segue sozinho; se pedir senha ou
   código, o agente não entra: a janela fica aberta para a pessoa concluir. */
async function clicarEntrarAlloha(page) {
  const botao = page.getByRole('button', { name: /entrar com login alloha/i }).first()
    .or(page.getByRole('link', { name: /entrar com login alloha/i }).first());
  if (!(await botao.isVisible().catch(() => false))) return false;
  /* o botão abre uma nova aba com o login do Alloha: acompanha essa aba até voltar para o AIR
     (se pedir senha/código, ela fica aberta para a pessoa concluir; o agente não preenche nada) */
  const novaAba = page.context().waitForEvent('page', { timeout: 15000 }).catch(() => null);
  await botao.click().catch(() => {});
  const popup = await novaAba;
  if (popup) {
    const t0 = Date.now();
    while (Date.now() - t0 < 60000 && !popup.isClosed()) {
      const u = popup.url();
      if (/air\.sumicity\.net\.br/.test(u) && !/\/login/.test(u)) break;
      await popup.waitForTimeout(2000).catch(() => {});
    }
  }
  /* a sessão vale para o contexto inteiro: recarrega a página principal para pegar o login */
  await page.goto(AIR_URL, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  return true;
}

/* Só conta como logado quando a tela de chamados aparece de fato. Página vazia ou de permissões
   (rota #/permissoes) NÃO é login: antes isso fechava o --login com uma sessão inválida. */
async function estaLogado(page) {
  if (/\/login/.test(page.url())) return false;
  const txt = await page.evaluate(() => document.body.innerText || '');
  if (/Entrar com login Alloha|Autentique-se/.test(txt)) return false;
  return /Carregar Chamados|Carregar Resumo|Ver todos/.test(txt);
}

/* Estado atual da página (URL + texto visível), para o log e para detectar tela em branco. */
async function diagnostico(page) {
  const txt = await page.evaluate(() => ((document.body && document.body.innerText) || '').replace(/\s+/g, ' ').trim()).catch(() => '');
  return { url: page.url(), vazia: txt.length < 5, resumo: `${page.url()} | ${txt.length} caracteres | ${txt.slice(0, 120)}` };
}

/* Um passo do login, repetido enquanto a pessoa não conclui (usado no --login e na rodada):
   - aba do Alloha aberta e ainda no login: aguarda a pessoa concluir (não mexe em nada);
   - aba do Alloha já voltou ao AIR: recarrega a página principal com a sessão nova;
   - página de login ou em branco: clica em "Entrar com login Alloha" (a tela pode demorar a aparecer);
   - demais casos: volta para o AIR. */
async function passoLogin(page) {
  const ctx = page.context();
  const abas = ctx.pages().filter(p => p !== page && !p.isClosed());
  if (abas.length) {
    const voltou = abas.some(p => /air\.sumicity\.net\.br/.test(p.url()) && !/\/login/.test(p.url()));
    if (!voltou) return 'aguardando a aba do Alloha';
    await page.goto(AIR_URL, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    return 'login feito na aba do Alloha; recarreguei o AIR';
  }
  const d = await diagnostico(page);
  if (/\/login/.test(d.url) || d.vazia) {
    if (await clicarEntrarAlloha(page)) return 'cliquei em "Entrar com login Alloha"';
    await page.goto(AIR_URL, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    return 'recarreguei a página de login';
  }
  await page.goto(AIR_URL, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  return 'voltei ao AIR';
}

/* --login: a pessoa entra no AIR nesta janela; o agente clica no botão azul, acompanha o login e
   salva a sessão quando a lista de chamados aparece. Registra no log o estado da página a cada passo. */
async function modoLogin() {
  const { ctx } = await abrirContexto(false);
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto(AIR_URL, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  console.log('Janela aberta. Entre no AIR com o seu login Alloha. O agente percebe quando a lista de chamados aparecer, salva a sessão e fecha a janela sozinho.');
  const t0 = Date.now();
  let ok = false;
  let ultimo = '';
  while (Date.now() - t0 < 15 * 60000) {
    await page.waitForTimeout(3000);
    if (await estaLogado(page).catch(() => false)) { ok = true; break; }
    const acao = await passoLogin(page).catch(e => 'erro: ' + e.message);
    const linha = (await diagnostico(page)).resumo + ' → ' + acao;
    if (linha !== ultimo) { console.log('[login]', linha); ultimo = linha; }
  }
  await page.waitForTimeout(2000);
  await ctx.close();
  console.log(ok ? 'Sessão salva no perfil do agente.' : 'Não foi detectado login em 15 min. Rode --login de novo.');
}

/* ---------- Filtros e exportação (mesmos passos testados no AIR) ---------- */
async function aplicarFiltros(page) {
  await page.getByRole('button', { name: /carregar chamados/i }).first().click();
  await page.waitForTimeout(1500);
  /* o botão da lupa fica em "is-loading" enquanto a lista carrega: espera ele ficar pronto */
  const lupa = page.locator('button.is-light:not(.is-loading):has(i.fa-search)').first();
  await lupa.waitFor({ state: 'visible', timeout: 360000 });
  await lupa.click();
  await page.waitForTimeout(800);
  /* Situação = TODOS, marcações e desmarcações do prompt (só no formulário de busca) */
  const marcados = await page.evaluate(({ FILA, STATUS_LISTA, REG }) => {
    const norm = s => s.replace(/\s+/g, ' ').trim().toUpperCase();
    const lab = c => { const l = c.closest('label') || (c.id && document.querySelector('label[for="' + c.id + '"]')) || c.parentElement; return l ? norm(l.textContent) : ''; };
    const radios = [...document.querySelectorAll('input[type=radio]')];
    const todos = radios.find(r => norm((r.closest('label') || r.parentElement || {}).textContent || '') === 'TODOS');
    if (todos && !todos.checked) todos.click();
    const cbs = [...document.querySelectorAll('input[type=checkbox]')];
    const fila = FILA.map(norm), status = STATUS_LISTA.map(norm);
    const aI = cbs.findIndex(c => lab(c) === 'ABERTO');
    const zI = cbs.findIndex(c => lab(c) === 'EM PROGRESSO | EM VALIDACAO');
    const manter = new Set();
    cbs.forEach((c, i) => {
      const t = lab(c);
      if (fila.includes(t)) manter.add(c);
      else if (i >= aI && i <= zI && status.includes(t)) manter.add(c);
      else if (REG.some(g => t === g || t.startsWith(g + ' '))) manter.add(c);
    });
    cbs.forEach(c => { if (manter.has(c) !== c.checked) c.click(); });
    return { mantidos: manter.size, esperado: FILA.length + STATUS_LISTA.length + REG.length };
  }, { FILA, STATUS_LISTA, REG: REGIONAIS_MARCAR });
  if (marcados.mantidos !== marcados.esperado) throw Object.assign(new Error(`Filtros: ${marcados.mantidos} de ${marcados.esperado} itens encontrados`), { code: 'filtros' });
  await page.getByRole('button', { name: /^filtrar$/i }).first().click();
  await page.waitForTimeout(2500);
}

async function exportarCsv(page, downloadDir) {
  await page.locator('button:has(i.fa-table)').first().click();
  await page.waitForTimeout(800);
  await page.locator('#quantidadeExport').selectOption(LIMITE_EXPORT);
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 180000 }),
    page.locator('.modal-card, .modal-content, .modal, [role=dialog]').getByRole('button', { name: /^confirmar$/i }).first().click(),
  ]);
  const destino = path.join(downloadDir, 'air-export-' + Date.now() + '.csv');
  await download.saveAs(destino);
  return destino;
}

/* ---------- Rodada ---------- */
/* Mesmo padrão do BI: sem sessão, a janela de login abre no PC principal e a rodada espera a pessoa
   entrar (login e Authenticator/código são feitos por ela, na janela). O agente não digita nada. */
const ESPERA_LOGIN_MIN = Number(process.env.AIR_ESPERA_LOGIN_MIN || '10');
async function esperarLoginNoPC(ctx, page) {
  await status({ lastRunStartedAt: new Date().toISOString(), step: 1, state: 'running', errorCode: 'pc_login', stepTxt: 'Login no AIR necessário — entre na janela que abriu no PC principal' });
  const t0 = Date.now();
  let ultimo = '';
  while (Date.now() - t0 < ESPERA_LOGIN_MIN * 60000) {
    await page.waitForTimeout(5000);
    if (await estaLogado(page).catch(() => false)) {
      await page.goto(AIR_URL, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
      await page.waitForTimeout(2000);
      return true;
    }
    /* a pessoa conclui o login na aba do Alloha; o passo clica de novo se a tela estiver em branco */
    const acao = await passoLogin(page).catch(e => 'erro: ' + e.message);
    const linha = (await diagnostico(page)).resumo + ' → ' + acao;
    if (linha !== ultimo) { console.log('[login]', linha); ultimo = linha; }
  }
  throw Object.assign(new Error(`O login no AIR não foi feito no PC principal em ${ESPERA_LOGIN_MIN} min.`), { code: 'login_required' });
}

async function rodada() {
  if (!GH_TOKEN || !GH_REPO) throw Object.assign(new Error('GITHUB_TOKEN/GITHUB_REPO não configurados.'), { code: 'config' });
  const inicio = new Date().toISOString();
  await status({ lastRunStartedAt: inicio, step: 1, stepTxt: 'Abrindo o AIR…', errorCode: '' });
  let { ctx, downloadDir, cdp } = await abrirContexto(!HEADED);
  try {
    /* no Chrome já aberto, usa a aba do AIR que a pessoa deixou logada */
    let page = (cdp && ctx.pages().find(p => /air\.sumicity\.net\.br/.test(p.url()))) || ctx.pages()[0] || await ctx.newPage();
    await page.goto(AIR_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
    /* espera até 30 s a tela carregar antes de concluir que não há sessão (evita abrir login à toa) */
    const esperarLogin = async (ms) => {
      for (let t = 0; t < ms / 2000; t++) {
        if (await estaLogado(page).catch(() => false)) return true;
        await page.waitForTimeout(2000);
      }
      return false;
    };
    let logado = await esperarLogin(30000);
    if (!logado && await clicarEntrarAlloha(page)) {
      /* clicou em "Entrar com login Alloha": se a conta já estiver reconhecida, o acesso segue sozinho */
      logado = await esperarLogin(30000);
    }
    if (!logado) {
      if (cdp) throw Object.assign(new Error('O AIR não está logado no Chrome do agente. Entre no AIR nessa janela e rode de novo.'), { code: 'login_required' });
      /* sem sessão válida: reabre a janela visível no PC principal, clica em "Entrar com login Alloha"
         e espera a pessoa concluir o que o Alloha pedir (senha, código etc.) */
      await ctx.close();
      ({ ctx, downloadDir } = await abrirContexto(false));
      page = ctx.pages()[0] || await ctx.newPage();
      await page.goto(AIR_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await page.waitForTimeout(2000);
      await clicarEntrarAlloha(page);
      await esperarLoginNoPC(ctx, page);
      await status({ lastRunStartedAt: inicio, step: 2, state: 'running', errorCode: '', stepTxt: 'Login feito — aplicando os filtros…' });
    }
    await status({ lastRunStartedAt: inicio, step: 2, stepTxt: 'Aplicando os filtros do prompt…' });
    await aplicarFiltros(page);
    await status({ lastRunStartedAt: inicio, step: 3, stepTxt: 'Exportando os chamados…' });
    const arquivo = await exportarCsv(page, downloadDir);
    const bruto = fs.readFileSync(arquivo, 'utf8');
    const { csv, n } = csvSomenteColunas(bruto);
    fs.unlinkSync(arquivo);
    if (!n) throw Object.assign(new Error('O export do AIR veio sem chamados.'), { code: 'vazio' });
    await status({ lastRunStartedAt: inicio, step: 4, stepTxt: `Gravando ${n} chamados na sincronização…` });
    await gravarNaSincronizacao(csv, n, inicio);
    await status({ lastRunStartedAt: inicio, lastRunConclusion: 'success', state: 'done', step: 4, stepTxt: `${n} chamados atualizados`, chamados: n, errorCode: '', lastError: '', finishedAt: new Date().toISOString() });
    console.log(`AIR: ${n} chamados gravados na sincronização.`);
  } finally {
    /* no Chrome do usuário não se fecha o navegador: ele continua aberto e logado */
    if (!cdp) await ctx.close();
  }
}

async function gravarNaSincronizacao(csv, n, inicio) {
  const agora = new Date().toISOString();
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    const { sha, text } = await lerArquivo(SYNC_FILE);
    if (text === null) throw new Error('data/sync-state.json não encontrado');
    const raw = JSON.parse(text);
    const st = raw && raw.z === 1 ? JSON.parse(zlib.gunzipSync(Buffer.from(raw.d, 'base64')).toString('utf8')) : raw;
    st.airCsv = csv;
    st.airCsvAt = agora;
    st.lastAirBaseAt = agora;
    st.lastAirFile = 'AIR (agente automático) ' + agora.slice(0, 16).replace('T', ' ');
    st.airLastUpd = agora;
    const conteudo = Buffer.from(JSON.stringify({ z: 1, d: zlib.gzipSync(Buffer.from(JSON.stringify(st), 'utf8')).toString('base64') }), 'utf8');
    try {
      await escreverArquivo(SYNC_FILE, conteudo, sha, `sync: base AIR via agente (${n} chamados)`);
      return;
    } catch (e) {
      if (e.status === 409 && tentativa < 3) continue; /* outro aparelho gravou antes: relê e tenta de novo */
      throw e;
    }
  }
}

/* --importar [arquivo]: pega o export feito pelo usuário (ou o mais recente export_chamados*.csv da
   pasta Downloads) e grava na sincronização, igual à rodada automática. O painel importa sozinho. */
function acharUltimoExport() {
  const pasta = process.env.AIR_IMPORT_DIR || path.join(os.homedir(), 'Downloads');
  const arquivos = fs.readdirSync(pasta)
    .filter(n => /^export_chamados.*\.csv$/i.test(n))
    .map(n => ({ n, t: fs.statSync(path.join(pasta, n)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  if (!arquivos.length) throw Object.assign(new Error('Nenhum export_chamados*.csv em ' + pasta), { code: 'vazio' });
  return path.join(pasta, arquivos[0].n);
}

async function importarExport(arquivo) {
  const inicio = new Date().toISOString();
  const alvo = arquivo || acharUltimoExport();
  console.log('Importando', alvo);
  const { csv, n } = csvSomenteColunas(fs.readFileSync(alvo, 'utf8'));
  if (!n) throw Object.assign(new Error('O arquivo não tem chamados.'), { code: 'vazio' });
  if (n >= Number(LIMITE_EXPORT)) console.log(`Atenção: ${n} linhas (limite ${LIMITE_EXPORT}). O prompt manda dividir por "Aberto em".`);
  await status({ lastRunStartedAt: inicio, step: 4, stepTxt: `Gravando ${n} chamados na sincronização…`, errorCode: '' });
  await gravarNaSincronizacao(csv, n, inicio);
  await status({ lastRunConclusion: 'success', state: 'done', step: 4, stepTxt: `${n} chamados atualizados`, chamados: n, errorCode: '', lastError: '', finishedAt: new Date().toISOString() });
  console.log(`AIR: ${n} chamados gravados na sincronização.`);
}

(async () => {
  if (process.argv.includes('--login')) return modoLogin();
  const i = process.argv.indexOf('--importar');
  if (i >= 0) {
    const arg = process.argv[i + 1];
    try {
      await importarExport(arg && !arg.startsWith('--') ? arg : null);
    } catch (e) {
      console.log('Erro:', e.message);
      await status({ lastRunConclusion: 'error', state: 'done', errorCode: e.code || 'erro', lastError: e.message, finishedAt: new Date().toISOString() }).catch(() => {});
      process.exitCode = 1;
    }
    process.exit(process.exitCode || 0);
  }
  try {
    await rodada();
  } catch (e) {
    console.log('Erro:', e.message);
    await status({ lastRunConclusion: 'error', state: 'done', errorCode: e.code || 'erro', lastError: e.message, finishedAt: new Date().toISOString() }).catch(() => {});
    process.exitCode = 1;
  }
  /* a conexão com o Chrome do usuário mantém o Node vivo: encerra explicitamente ao terminar */
  process.exit(process.exitCode || 0);
})();
