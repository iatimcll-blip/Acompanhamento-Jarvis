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

/* Filtros do prompt (Prompt-AIR_B2B.txt). As filas podem ser trocadas no painel ("Filas do AIR");
   sem escolha, valem as duas do roteiro (mesma lista de AIR_FILAS_PADRAO no painel). */
const FILA_PADRAO = ['CMO - REPARO B2B', 'CMO - REPARO CORRETIVO B2B'];
const REGIONAIS_MARCAR = ['NORDESTE', 'R4', 'R5', 'R6', 'R7'];
/* UFs dos clusters do B2B Abertos (mesma regra do painel). Fora disso (CE, PE, RJ…) não sobe para a sincronização. */
const UFS_CLUSTER = ['MA', 'PA', 'AP', 'AM', 'PI'];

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

/* todo status leva o início da rodada: sem ele o painel não reconhece o erro como sendo desta rodada */
let inicioRodada = new Date().toISOString();
/* modo local (air_local.js): o andamento e a base vão para quem pediu, sem gravar nada no GitHub */
let local = null;
async function status(patch) {
  if (patch.lastRunStartedAt) inicioRodada = patch.lastRunStartedAt;
  const atual = { state: 'running', updatedAt: new Date().toISOString(), lastRunStartedAt: inicioRodada, ...patch };
  if (local) { local.relatar(atual); return; }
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

/* Colunas só para a janela de detalhes do chamado (mesma lista de AIR_EXTRAS no painel). Opcionais: se o AIR
   não trouxer alguma, segue sem ela. CNPJ e telefones ficam de fora de propósito. */
const COLUNAS_EXTRAS = ['unidade', 'prioridade', 'classificacao_abertura', 'atribuido', 'responsavel_projeto', 'data_agendamento', 'data_confirmacao_agendamento', 'data_transferencia', 'data_encerramento', 'os', 'numero_os', 'status_os', 'status_contrato', 'identificador', 'tv', 'olt', 'placa', 'pon'];

function csvSomenteColunas(textoOriginal) {
  const linhas = lerCsv(textoOriginal);
  if (!linhas.length) return { csv: '', n: 0 };
  const cab = linhas[0].map(h => h.trim().toLowerCase());
  const idx = COLUNAS.map(c => cab.indexOf(c));
  const faltando = COLUNAS.filter((c, i) => idx[i] < 0);
  if (faltando.length) throw Object.assign(new Error('Colunas ausentes no export do AIR: ' + faltando.join(', ')), { code: 'colunas' });
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const todas = linhas.slice(1);
  /* chamados sem protocolo não entram na base: contados como "com erro" */
  const comProtocolo = todas.filter(l => (l[idx[0]] || '').trim() !== '');
  /* UFs fora dos clusters (CE, PE, RJ…) ficam de fora e não são gravados. UF em branco fica:
     o painel tenta identificar a UF pela cidade. */
  const ufIdx = idx[COLUNAS.indexOf('uf')];
  const dentro = l => { const uf = (l[ufIdx] || '').trim().toUpperCase(); return !uf || UFS_CLUSTER.includes(uf); };
  const validas = comProtocolo.filter(dentro);
  const extras = COLUNAS_EXTRAS.filter(c => cab.includes(c));
  const saida = [...idx, ...extras.map(c => cab.indexOf(c))];
  const corpo = validas.map(l => saida.map(i => q(l[i] || '')).join(','));
  return { csv: [[...COLUNAS, ...extras].map(q).join(','), ...corpo].join('\n') + '\n', n: corpo.length, descartados: todas.length - comProtocolo.length, foraClusters: comProtocolo.length - validas.length };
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
  await abrirChamados(page).catch(() => {});
  return true;
}

/* Tela de chamados do AIR (rota de lista). A raiz do AIR (/logistica/) cai na rota #/permissoes, que
   renderiza em branco com a sessão já logada: por isso a rodada sempre vai direto para #/chamado. */
const AIR_CHAMADOS = AIR_URL + '#/chamado';
/* Lupa de filtros na barra da lista: é um <a class="button is-light"> (versão 2.8.26 do AIR), não um <button> */
const LUPA = ':is(button,a):has(i.fa-search)';

/* Abre a lista de chamados; se a tela ficar em branco (o SPA não renderizou), recarrega a página. */
async function abrirChamados(page) {
  await page.goto(AIR_CHAMADOS, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  await page.waitForTimeout(3000);
  const tam = await page.evaluate(() => ((document.body && document.body.innerText) || '').trim().length).catch(() => 0);
  if (tam < 5) {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    await page.waitForTimeout(3000);
  }
}

/* Logado = a tela de chamados apareceu: pelo texto dos botões OU pela lupa de filtros visível.
   Página vazia, de permissões ou de login NÃO é sessão válida. */
async function estaLogado(page) {
  if (/\/login/.test(page.url())) return false;
  const txt = await page.evaluate(() => document.body.innerText || '');
  if (/Entrar com login Alloha|Autentique-se/.test(txt)) return false;
  if (/Carregar Chamados|Carregar Resumo|Ver todos/.test(txt)) return true;
  return (await page.locator(LUPA + ' >> visible=true').count().catch(() => 0)) > 0;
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
    await abrirChamados(page).catch(() => {});
    return 'login feito na aba do Alloha; recarreguei o AIR';
  }
  const d = await diagnostico(page);
  if (/\/login/.test(d.url) || d.vazia) {
    if (await clicarEntrarAlloha(page)) return 'cliquei em "Entrar com login Alloha"';
    await abrirChamados(page).catch(() => {});
    return 'recarreguei a página de login';
  }
  await abrirChamados(page).catch(() => {});
  return 'voltei ao AIR';
}

/* --login: a pessoa entra no AIR nesta janela; o agente clica no botão azul, acompanha o login e
   salva a sessão quando a lista de chamados aparece. Registra no log o estado da página a cada passo. */
async function modoLogin() {
  const { ctx } = await abrirContexto(false);
  const page = ctx.pages()[0] || await ctx.newPage();
  await abrirChamados(page).catch(() => {});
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
/* Filtros do roteiro confirmado: Situação Todos (desde 15/12; antes Aberto); Fila só CMO - REPARO B2B e CMO - REPARO CORRETIVO B2B;
   todos os status; regionais NORDESTE e R4–R7; "Aberto em" sem data.
   A lupa abre o formulário direto: não clica em "Carregar Chamados", que travava a tela. */
async function abrirFormulario(page) {
  /* o formulário pode já estar aberto (rodada anterior ou 2ª tentativa): a lupa fecha se clicar de novo */
  const formAberto = () => page.evaluate(() => [...document.querySelectorAll('label.b-radio')].some(l => l.offsetParent !== null && /^\s*Aberto\s*$/i.test(l.textContent || '')));
  if (!(await formAberto())) {
    const lupa = page.locator(LUPA + ' >> visible=true').first();
    await lupa.waitFor({ state: 'visible', timeout: 60000 });
    await lupa.click();
    await page.waitForTimeout(1200);
  }
}

/* Todas as filas que o AIR oferece no formulário (bloco "Fila (N)", em que N é a quantidade marcada). */
async function lerFilas(page) {
  await page.waitForFunction(() => document.querySelectorAll('section.listagem').length > 0, null, { timeout: 60000 });
  const filas = await page.evaluate(() => {
    const norm = s => s.replace(/\s+/g, ' ').trim().toUpperCase();
    const bloco = [...document.querySelectorAll('section.listagem')].find(s => s.parentElement.previousElementSibling && /^FILA \(\d+\)$/.test(norm(s.parentElement.previousElementSibling.textContent)));
    if (!bloco) return [];
    return [...new Set([...bloco.querySelectorAll('input[type=checkbox]')].map(c => norm((c.closest('label') || c.parentElement).textContent)).filter(n => n && n !== 'TODAS AS FILAS'))];
  });
  if (!filas.length) throw Object.assign(new Error('Não encontrei a lista de filas no formulário do AIR'), { code: 'filtros' });
  return filas.sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

/* Regionais do formulário e as unidades de cada uma: [{ nome, unidades: [...] }]. */
async function lerRegionais(page) {
  return page.evaluate(() => {
    const norm = s => s.replace(/\s+/g, ' ').trim().toUpperCase();
    return [...document.querySelectorAll('.containerRegional')].map(h => {
      const bloco = (h.closest('.collapse-trigger') || h).parentElement;
      const unidades = [...new Set([...(bloco ? bloco.querySelectorAll('input[type=checkbox]') : [])].map(c => norm((c.closest('label') || (c.id && document.querySelector('label[for="' + c.id + '"]')) || c.parentElement).textContent || '')).filter(Boolean))];
      return { nome: norm(h.textContent || ''), unidades };
    }).filter(g => g.nome);
  });
}

/* Todos os status do filtro "Status" do formulário (grupo que começa em "TODOS OS STATUS"). */
async function lerStatus(page) {
  return page.evaluate(() => {
    const norm = s => s.replace(/\s+/g, ' ').trim().toUpperCase();
    const lab = c => { const l = c.closest('label') || (c.id && document.querySelector('label[for="' + c.id + '"]')) || c.parentElement; return l ? norm(l.textContent) : ''; };
    const vis = [...document.querySelectorAll('input[type=checkbox]')].filter(c => c.offsetParent !== null);
    const labs = vis.map(lab);
    const i1 = labs.indexOf('TODOS OS STATUS');
    if (i1 < 0) return [];
    const i2 = labs.indexOf('TODOS OS STATUS', i1 + 1);
    return [...new Set(vis.slice(i1, i2 > 0 ? i2 : i1 + 26).map(lab).filter(n => n && n !== 'TODOS OS STATUS'))];
  });
}

/* Status do contrato. Acha o grupo de duas formas: (1) pelo título "Status Contrato" e os checkboxes que vêm depois dele;
   (2) pelo segundo "TODOS OS STATUS" do formulário, até o próximo "TODOS/TODAS", as filas ou as regionais (máx. 40).
   Marca os checkboxes do grupo com data-jv-ct (aplicarFiltros usa a marca) e devolve os nomes, sem o "TODOS". */
async function lerStatusContrato(page) {
  const nomes = await page.evaluate(() => {
    const norm = s => s.replace(/\s+/g, ' ').trim().toUpperCase();
    const lab = c => { const l = c.closest('label') || (c.id && document.querySelector('label[for="' + c.id + '"]')) || c.parentElement; return l ? norm(l.textContent) : ''; };
    document.querySelectorAll('[data-jv-ct]').forEach(c => c.removeAttribute('data-jv-ct'));
    const todos = [...document.querySelectorAll('input[type=checkbox]')];
    const vis = todos.filter(c => c.offsetParent !== null);
    const labs = vis.map(lab);
    let grupo = [], como = '';
    /* (1) pelo título */
    const titulos = [...document.querySelectorAll('body *')].filter(e => e.children.length <= 3 && norm(e.textContent || '').length < 40 && /^STATUS (DO )?CONTRATO( \(\d+\))?$/.test(norm(e.textContent || '')));
    /* o título "Status Contrato (0)" tem o grupo logo abaixo (lista com rolagem); testa cada título, do primeiro ao último */
    for (const t of titulos) {
      let a = t;
      for (let n = 0; n < 6 && a.parentElement && !grupo.length; n++) {
        a = a.parentElement;
        const cbs = [...a.querySelectorAll('input[type=checkbox]')].filter(c => (t.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) && c.offsetParent !== null);
        if (cbs.length >= 1 && cbs.length <= 40) grupo = cbs;
      }
      if (grupo.length) {
        const cortar = grupo.findIndex((c, i) => i > 0 && /^TODO[SA]S /.test(lab(c)));
        if (cortar > 0) grupo = grupo.slice(0, cortar);
        como = 'título';
        break;
      }
    }
    /* (2) pelo segundo "TODOS OS STATUS" */
    if (!grupo.length) {
      const i1 = labs.indexOf('TODOS OS STATUS');
      const i2 = i1 >= 0 ? labs.indexOf('TODOS OS STATUS', i1 + 1) : -1;
      if (i2 >= 0) {
        const nomeFila = s => /^FILA \(\d+\)$/.test(norm(s || ''));
        const blocoFila = [...document.querySelectorAll('section.listagem')].find(s => s.parentElement.previousElementSibling && nomeFila(s.parentElement.previousElementSibling.textContent));
        const dasFilas = new Set(blocoFila ? blocoFila.querySelectorAll('input[type=checkbox]') : []);
        const dasRegionais = new Set();
        document.querySelectorAll('.containerRegional').forEach(h => { const b = (h.closest('.collapse-trigger') || h).parentElement; if (b) b.querySelectorAll('input[type=checkbox]').forEach(c => dasRegionais.add(c)); });
        let j = i2;
        while (j + 1 < vis.length && j - i2 < 40 && !/^TODO[SA]S /.test(labs[j + 1]) && !dasFilas.has(vis[j + 1]) && !dasRegionais.has(vis[j + 1])) j++;
        grupo = vis.slice(i2, j + 1);
        como = 'segundo TODOS OS STATUS';
      }
    }
    const itens = grupo.filter(c => lab(c) !== 'TODOS OS STATUS');
    itens.forEach(c => c.setAttribute('data-jv-ct', '1'));
    return { como, nomes: [...new Set(itens.map(lab).filter(Boolean))] };
  });
  console.log('Status Contrato (' + (nomes.como || 'não achei o grupo') + '):', JSON.stringify(nomes.nomes));
  return nomes.nomes;
}

/* regSel: null = roteiro (todas as unidades das REGIONAIS_MARCAR); ou [{ r, u: [] }]: u vazio = todas as unidades da regional,
   senão só as unidades listadas. As demais regionais/unidades ficam desmarcadas. */
async function aplicarFiltros(page, filas, regSel, statusSel, contratoSel, situacao = 'TODOS') {
  await abrirFormulario(page);
  const disponiveis = await lerFilas(page);
  const norm = s => String(s).replace(/\s+/g, ' ').trim().toUpperCase();
  const FILA = [...new Set(filas.map(norm))];
  const ausentes = FILA.filter(f => !disponiveis.includes(f));
  if (ausentes.length) throw Object.assign(new Error('Fila(s) não encontrada(s) no AIR: ' + ausentes.join(', ')), { code: 'filtros' });
  const regionaisTela = await lerRegionais(page);
  if (local) local.regLer(regionaisTela);
  /* status: sem escolha = todos (roteiro); com escolha, só os marcados — e todos têm de existir no AIR */
  const statusTela = await lerStatus(page);
  if (local) local.statusLer(statusTela);
  const STAT = [...new Set((Array.isArray(statusSel) ? statusSel : []).map(norm).filter(Boolean))];
  const contratoTela = await lerStatusContrato(page);
  if (local) local.contratoLer(contratoTela);
  const CONT = [...new Set((Array.isArray(contratoSel) ? contratoSel : []).map(norm).filter(Boolean))];
  const ctAusentes = CONT.filter(x => !contratoTela.includes(x));
  if (ctAusentes.length) throw Object.assign(new Error('Status de contrato não encontrado(s) no AIR: ' + ctAusentes.join(', ')), { code: 'filtros' });
  const stAusentes = STAT.filter(x => !statusTela.includes(x));
  if (stAusentes.length) throw Object.assign(new Error('Status não encontrado(s) no AIR: ' + stAusentes.join(', ')), { code: 'filtros' });
  const SEL = {};
  if (Array.isArray(regSel) && regSel.length) {
    regSel.forEach(x => { if (x && x.r) SEL[norm(x.r)] = (Array.isArray(x.u) ? x.u : []).map(norm); });
  } else REGIONAIS_MARCAR.forEach(n => { SEL[norm(n)] = []; });
  const nomesTela = regionaisTela.map(g => g.nome);
  const regAusentes = Object.keys(SEL).filter(n => !nomesTela.includes(n));
  if (regAusentes.length) throw Object.assign(new Error('Regional(is) não encontrada(s) no AIR: ' + regAusentes.join(', ')), { code: 'filtros' });
  const unAusentes = [];
  Object.keys(SEL).forEach(n => { const g = regionaisTela.find(x => x.nome === n); SEL[n].forEach(u => { if (!g.unidades.includes(u)) unAusentes.push(n + ' / ' + u); }); });
  if (unAusentes.length) throw Object.assign(new Error('Unidade(s) não encontrada(s) no AIR: ' + unAusentes.join(', ')), { code: 'filtros' });
  const REGQTD = Object.keys(SEL).length;
  const r = await page.evaluate(({ FILA, SEL, STAT, CONT, SIT }) => {
    const norm = s => s.replace(/\s+/g, ' ').trim().toUpperCase();
    const lab = c => { const l = c.closest('label') || (c.id && document.querySelector('label[for="' + c.id + '"]')) || c.parentElement; return l ? norm(l.textContent) : ''; };
    /* Situação: rótulos "Concluído | Todos | Aberto" (radios). Pedido do usuário (15/12): sempre "Todos".
       Marca o "Todos" e confere (o selecionado tem a classe is-primary / input marcado). */
    const radiosSit = [...document.querySelectorAll('label.b-radio')].filter(l => l.offsetParent !== null);
    const lTodos = radiosSit.find(l => norm(l.textContent || '') === SIT);
    if (lTodos && !(lTodos.querySelector('input') || {}).checked) { const ip = lTodos.querySelector('input'); if (ip) ip.click(); else lTodos.click(); }
    const aberto = !!lTodos && !!(lTodos.querySelector('input') || {}).checked;
    const vis = [...document.querySelectorAll('input[type=checkbox]')].filter(c => c.offsetParent !== null);
    const labs = vis.map(lab);
    const fila = FILA.map(norm);
    /* grupo "Status" = do primeiro "TODOS OS STATUS" até o próximo (o de "Status Contrato") */
    const i1 = labs.indexOf('TODOS OS STATUS');
    const i2 = labs.indexOf('TODOS OS STATUS', i1 + 1);
    const grupoStatus = i1 >= 0 ? new Set(vis.slice(i1, i2 > 0 ? i2 : i1 + 26)) : new Set();
    const blocoFila = [...document.querySelectorAll('section.listagem')].find(s => s.parentElement.previousElementSibling && /^FILA \(\d+\)$/.test(norm(s.parentElement.previousElementSibling.textContent)));
    const cbsFila = [...blocoFila.querySelectorAll('input[type=checkbox]')];
    const doBlocoFila = new Set(cbsFila);
    /* fora do grupo Status e do bloco Fila: tudo desmarcado (as regionais são tratadas adiante) */
    vis.forEach((c, i) => {
      if (!doBlocoFila.has(c) && !grupoStatus.has(c) && c.checked) c.click();
    });
    /* Status do contrato (2º grupo): sem escolha fica desmarcado (roteiro); com escolha, só os pedidos */
    let marcadosContrato = 0;
    if (CONT.length) {
      const cbsCt = [...document.querySelectorAll('input[data-jv-ct]')];
      cbsCt.forEach(x => { const quer = CONT.includes(lab(x)); if (quer !== x.checked) x.click(); });
      marcadosContrato = cbsCt.filter(x => x.checked).length;
    }
    /* Status: sem escolha, todos marcados (roteiro); com escolha, só os pedidos (clique um a um, sem o "TODOS") */
    const cbsSt = [...grupoStatus];
    if (!STAT.length) cbsSt.forEach(c => { if (!c.checked) c.click(); });
    else cbsSt.forEach(c => { const n = lab(c); if (n === 'TODOS OS STATUS') return; const quer = STAT.includes(n); if (quer !== c.checked) c.click(); });
    /* filas: primeiro o "TODAS AS FILAS" (que mexe em todas), depois uma a uma */
    const nomeFila = c => norm((c.closest('label') || c.parentElement).textContent);
    cbsFila.forEach(c => { const quer = fila.includes(nomeFila(c)); if (quer !== c.checked) c.click(); });
    /* Regionais: cada uma é um cabeçalho (.containerRegional) que abre o grupo das suas unidades
       (ARA, ABT… para NORDESTE). Marca todas as unidades das regionais pedidas e desmarca as demais.
       O grupo pode estar recolhido: o clique no input funciona mesmo assim. */
    const grupos = [...document.querySelectorAll('.containerRegional')].map(h => ({
      nome: norm(h.textContent || ''),
      bloco: (h.closest('.collapse-trigger') || h).parentElement,
    }));
    let unidadesTotal = 0, unidadesMarcadas = 0;
    const nomeUn = c => norm(((c.closest('label') || (c.id && document.querySelector('label[for="' + c.id + '"]')) || c.parentElement) || { textContent: '' }).textContent || '');
    grupos.forEach(g => {
      const ped = SEL[g.nome]; /* undefined = regional não pedida; [] = todas as unidades */
      const cbs = g.bloco ? [...g.bloco.querySelectorAll('input[type=checkbox]')] : [];
      const quer = c => ped !== undefined && (ped.length === 0 || ped.includes(nomeUn(c)));
      cbs.forEach(c => { if (c.checked !== quer(c)) c.click(); });
      if (ped !== undefined) { const alvo = cbs.filter(quer); unidadesTotal += alvo.length; unidadesMarcadas += alvo.filter(c => c.checked).length; }
    });
    const marcadosFila = new Set(cbsFila.filter(c => c.checked).map(nomeFila)).size;
    const marcadosReg = grupos.filter(g => SEL[g.nome] !== undefined).length;
    const marcadosStatus = [...grupoStatus].filter(c => c.checked).length;
    const marcadosStatusSel = cbsSt.filter(c => lab(c) !== 'TODOS OS STATUS' && c.checked).length;
    return { aberto, marcadosFila, marcadosReg, unidadesTotal, unidadesMarcadas, marcadosStatus, marcadosStatusSel, marcadosContrato };
  }, { FILA, SEL, STAT, CONT, SIT: String(situacao).toUpperCase() });
  if (CONT.length && r.marcadosContrato !== CONT.length) throw Object.assign(new Error(`Status do contrato: ${r.marcadosContrato} de ${CONT.length} marcados`), { code: 'filtros' });
  if (!r.aberto) throw Object.assign(new Error('Situação "' + situacao + '" não pôde ser selecionada'), { code: 'filtros' });
  if (r.marcadosFila !== FILA.length) throw Object.assign(new Error(`Fila: ${r.marcadosFila} de ${FILA.length} marcadas`), { code: 'filtros' });
  if (r.marcadosReg !== REGQTD) throw Object.assign(new Error(`Regionais: ${r.marcadosReg} de ${REGQTD} encontradas na tela`), { code: 'filtros' });
  if (!r.unidadesTotal || r.unidadesMarcadas !== r.unidadesTotal) throw Object.assign(new Error(`Unidades das regionais: ${r.unidadesMarcadas} de ${r.unidadesTotal} marcadas`), { code: 'filtros' });
  if (!STAT.length && r.marcadosStatus < 20) throw Object.assign(new Error(`Status: ${r.marcadosStatus} marcados (esperado: todos)`), { code: 'filtros' });
  if (STAT.length && r.marcadosStatusSel !== STAT.length) throw Object.assign(new Error(`Status: ${r.marcadosStatusSel} de ${STAT.length} marcados`), { code: 'filtros' });
  /* o nome acessível do botão é "🔍 Filtrar" (ícone + texto): regex sem âncoras */
  await page.getByRole('button', { name: /filtrar/i }).first().click();
  /* espera a lista carregar por completo (o botão de exportar volta ao normal) */
  await page.locator('button:not(.is-loading):has(i.fa-table) >> visible=true').first().waitFor({ state: 'visible', timeout: 360000 });
  await page.waitForTimeout(1500);
  return disponiveis;
}

async function exportarCsv(page, downloadDir) {
  await page.locator('button:not(.is-loading):has(i.fa-table) >> visible=true').first().click({ timeout: 60000 });
  await page.waitForTimeout(800);
  await page.locator('#quantidadeExport').selectOption(LIMITE_EXPORT);
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 180000 }),
    page.locator('.modal-card, .modal-content, .modal, [role=dialog]').getByRole('button', { name: /confirmar/i }).first().click(),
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
  await status({ lastRunStartedAt: new Date().toISOString(), step: 1, pct: 25, state: 'running', errorCode: 'pc_login', stepTxt: 'Login no AIR necessário — entre na janela que abriu neste computador' });
  const t0 = Date.now();
  let ultimo = '';
  while (Date.now() - t0 < ESPERA_LOGIN_MIN * 60000) {
    await page.waitForTimeout(5000);
    if (await estaLogado(page).catch(() => false)) {
      await abrirChamados(page).catch(() => {});
      await page.waitForTimeout(2000);
      return true;
    }
    /* a pessoa conclui o login na aba do Alloha; o passo clica de novo se a tela estiver em branco */
    const acao = await passoLogin(page).catch(e => 'erro: ' + e.message);
    const linha = (await diagnostico(page)).resumo + ' → ' + acao;
    if (linha !== ultimo) { console.log('[login]', linha); ultimo = linha; }
  }
  throw Object.assign(new Error(`O login no AIR não foi feito neste computador em ${ESPERA_LOGIN_MIN} min.`), { code: 'login_required' });
}

/* Só atualiza se este PC alcança o site do AIR (rede/VPN no ar e site respondendo). */
async function verificarAcesso() {
  let motivo = '';
  for (let t = 1; t <= 2; t++) {
    try {
      const r = await fetch(AIR_URL, { signal: AbortSignal.timeout(20000) });
      if (r.status < 500) return;
      motivo = 'o site respondeu HTTP ' + r.status;
    } catch (e) { motivo = (e.cause && e.cause.code) || e.name || e.message; }
    if (t < 2) await new Promise(ok => setTimeout(ok, 5000));
  }
  throw Object.assign(new Error(`Este computador está sem acesso ao site do AIR (${motivo}). Nada foi alterado.`), { code: 'sem_acesso' });
}

async function rodada() {
  if (!local && (!GH_TOKEN || !GH_REPO)) throw Object.assign(new Error('GITHUB_TOKEN/GITHUB_REPO não configurados.'), { code: 'config' });
  const inicio = new Date().toISOString();
  await status({ lastRunStartedAt: inicio, step: 1, pct: 10, stepTxt: 'Verificando o acesso ao AIR…', errorCode: '' });
  await verificarAcesso();
  await status({ lastRunStartedAt: inicio, step: 1, pct: 20, stepTxt: 'Abrindo o AIR…', errorCode: '' });
  let { ctx, downloadDir, cdp } = await abrirContexto(!HEADED);
  try {
    /* no Chrome já aberto, usa a aba do AIR que a pessoa deixou logada */
    let page = (cdp && ctx.pages().find(p => /air\.sumicity\.net\.br/.test(p.url()))) || ctx.pages()[0] || await ctx.newPage();
    await abrirChamados(page);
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
      await abrirChamados(page);
      await page.waitForTimeout(2000);
      await clicarEntrarAlloha(page);
      await esperarLoginNoPC(ctx, page);
      await status({ lastRunStartedAt: inicio, step: 2, pct: 35, state: 'running', errorCode: '', stepTxt: 'Login feito — aplicando os filtros…' });
    }
    /* painel pediu só a lista de filas: lê o formulário e termina, sem filtrar nem exportar */
    if (local && local.soFilas) {
      await status({ lastRunStartedAt: inicio, step: 2, pct: 60, stepTxt: 'Lendo as filas do AIR…' });
      await abrirFormulario(page);
      local.filas(await lerFilas(page));
      local.regLer(await lerRegionais(page));
      local.statusLer(await lerStatus(page));
      local.contratoLer(await lerStatusContrato(page));
      await status({ lastRunStartedAt: inicio, lastRunConclusion: 'success', state: 'done', pct: 100, stepTxt: 'Lista de filas atualizada', errorCode: '', lastError: '' });
      return;
    }
    const filas = (local && local.escolhidas && local.escolhidas.length) ? local.escolhidas : FILA_PADRAO;
    /* Situação "Todos" (pedido do usuário, 15/12); se o export passar do limite do AIR, repete com "Aberto" */
    let situacao = (local && local.situacao) || 'TODOS';
    let bruto = '';
    for (;;) {
    let arquivo = null;
    let ultimoErro = null;
    /* até 2 tentativas: se a tela travar ou o export falhar, recarrega o AIR e tenta de novo */
    for (let t = 1; t <= 2 && !arquivo; t++) {
      try {
        await status({ lastRunStartedAt: inicio, step: 2, pct: 40, stepTxt: `Aplicando os filtros (tentativa ${t} de 2)…` });
        const disponiveis = await aplicarFiltros(page, filas, local && local.regionais, local && local.statusSel, local && local.contratoSel, situacao);
        if (local) local.filas(disponiveis);
        await status({ lastRunStartedAt: inicio, step: 3, pct: 60, stepTxt: `Exportando os chamados (tentativa ${t} de 2)…` });
        arquivo = await exportarCsv(page, downloadDir);
      } catch (e) {
        ultimoErro = e;
        console.log(`Tentativa ${t} falhou: ${e.message.split('\n')[0]}`);
        if (t < 2) {
          await abrirChamados(page).catch(() => {});
          await page.waitForTimeout(3000);
        }
      }
    }
    if (!arquivo) throw Object.assign(new Error(`Não foi possível exportar após 2 tentativas: ${ultimoErro.message.split('\n')[0]}`), { code: 'travou' });
    bruto = fs.readFileSync(arquivo, 'utf8');
    fs.unlinkSync(arquivo);
    /* export cheio = AIR cortou a lista: com "Todos" repete só com "Aberto"; sem jeito, melhor não atualizar do que mostrar uma base pela metade */
    if (lerCsv(bruto).length - 1 >= Number(LIMITE_EXPORT) && situacao === 'TODOS') {
      console.log('Situação Todos passou de ' + LIMITE_EXPORT + ' chamados: repetindo só com Aberto.');
      await status({ lastRunStartedAt: inicio, step: 2, pct: 35, stepTxt: 'Situação "Todos" passou do limite de ' + LIMITE_EXPORT + ' linhas; repetindo só com "Aberto"…' });
      situacao = 'ABERTO';
      await abrirChamados(page).catch(() => {});
      await page.waitForTimeout(3000);
      continue;
    }
    break;
    }
    if (lerCsv(bruto).length - 1 >= Number(LIMITE_EXPORT)) throw Object.assign(new Error(`As filas marcadas passam do limite de ${LIMITE_EXPORT} chamados do export. Marque menos filas.`), { code: 'limite' });
    const { csv, n, descartados, foraClusters } = csvSomenteColunas(bruto);
    if (!n) throw Object.assign(new Error('O export do AIR veio sem chamados.'), { code: 'vazio' });
    await status({ lastRunStartedAt: inicio, step: 4, pct: 80, chamados: n, stepTxt: `Gravando ${n} chamados na sincronização…` });
    await (local ? local.entregar : gravarNaSincronizacao)(csv, n, inicio, descartados);
    await status({ lastRunStartedAt: inicio, lastRunConclusion: 'success', state: 'done', step: 4, pct: 100, stepTxt: `${n} chamados atualizados${descartados ? `, ${descartados} com erro` : ''}`, chamados: n, chamadosComErro: descartados, foraClusters, errorCode: '', lastError: '', finishedAt: new Date().toISOString() });
    console.log(`AIR: ${n} chamados gravados na sincronização.`);
  } finally {
    /* no Chrome do usuário não se fecha o navegador: ele continua aberto e logado */
    if (!cdp) await ctx.close();
    /* o agente local continua rodando: desliga só a conexão, o Chrome fica aberto */
    else if (local) await ctx.browser().close().catch(() => {});
  }
}

/* Status em que o SLA fica parado (mesma regra de airStatusPausa no painel_jarvis.html). */
function statusPausa(v) {
  const k = String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return k.includes('EMESPERA') || k.includes('CONCLUID') || k.includes('CANCELAD') || k.includes('FECHAD') ||
    (k.includes('PENDENTE') && (k.includes('CLIENTE') || k.includes('AGENDAMENTO') || k.includes('VALIDA'))) ||
    (k.includes('AGUARDANDO') && (k.includes('CLIENTE') || (k.includes('LIBER') && k.includes('ACESSO'))));
}

/* Acrescenta a coluna "pausas" ("inicio/fim;inicio/"), continuando o histórico da base anterior por protocolo.
   O AIR não informa quando o status mudou: a pausa começa na primeira rodada que vê o chamado pausado. */
function comPausas(csv, st, agora) {
  const antes = new Map();
  (Array.isArray(st.dAir) ? st.dAir : []).forEach(d => { if (d.pausas) antes.set(String(d.protocolo), d.pausas); });
  const velho = lerCsv(st.airCsv || '');
  const iPa = velho.length ? velho[0].indexOf('pausas') : -1;
  if (iPa >= 0) velho.slice(1).forEach(l => antes.set(String(l[velho[0].indexOf('protocolo')]), l[iPa] || ''));
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const [cab, ...linhas] = lerCsv(csv);
  const iProt = cab.indexOf('protocolo'), iSt = cab.indexOf('status');
  const corpo = linhas.map(l => {
    const lista = String(antes.get(String(l[iProt])) || '').split(';').filter(Boolean).map(p => p.split('/'));
    const ultima = lista[lista.length - 1], aberta = !!ultima && !ultima[1], pausado = statusPausa(l[iSt]);
    if (pausado && !aberta) lista.push([agora, '']);
    else if (!pausado && aberta) ultima[1] = agora;
    return [...l, lista.map(p => p[0] + '/' + (p[1] || '')).join(';')].map(q).join(',');
  });
  return [[...cab, 'pausas'].map(q).join(','), ...corpo].join('\n') + '\n';
}

async function gravarNaSincronizacao(csv, n, inicio, descartados = 0) {
  const agora = new Date().toISOString();
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    const { sha, text } = await lerArquivo(SYNC_FILE);
    if (text === null) throw new Error('data/sync-state.json não encontrado');
    const raw = JSON.parse(text);
    const st = raw && raw.z === 1 ? JSON.parse(zlib.gunzipSync(Buffer.from(raw.d, 'base64')).toString('utf8')) : raw;
    st.airCsv = comPausas(csv, st, agora);
    st.airCsvAt = agora;
    st.lastAirBaseAt = agora;
    st.lastAirFile = 'AIR (agente automático) ' + agora.slice(0, 16).replace('T', ' ');
    st.airLastUpd = agora;
    st.airErrosQtd = descartados;
    st.airErrosAt = agora;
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
  const { csv, n, descartados } = csvSomenteColunas(fs.readFileSync(alvo, 'utf8'));
  if (!n) throw Object.assign(new Error('O arquivo não tem chamados.'), { code: 'vazio' });
  if (descartados) console.log(`${descartados} chamados sem protocolo ficaram de fora (contados como com erro).`);
  if (n >= Number(LIMITE_EXPORT)) console.log(`Atenção: ${n} linhas (limite ${LIMITE_EXPORT}). O prompt manda dividir por "Aberto em".`);
  await status({ lastRunStartedAt: inicio, step: 4, stepTxt: `Gravando ${n} chamados na sincronização…`, errorCode: '' });
  await gravarNaSincronizacao(csv, n, inicio, descartados);
  await status({ lastRunConclusion: 'success', state: 'done', step: 4, stepTxt: `${n} chamados atualizados`, chamados: n, errorCode: '', lastError: '', finishedAt: new Date().toISOString() });
  console.log(`AIR: ${n} chamados gravados na sincronização.`);
}

module.exports = {
  comPausas,
  _teste: { aplicarFiltros, lerRegionais, lerStatus, lerStatusContrato },
  rodadaLocal: async (relatar, entregar, opcoes = {}) => {
    local = { relatar, entregar, escolhidas: opcoes.filas, regionais: opcoes.regionais, soFilas: !!opcoes.soFilas, filas: opcoes.aoLerFilas || (() => {}), regLer: opcoes.aoLerRegionais || (() => {}), statusSel: opcoes.status, statusLer: opcoes.aoLerStatus || (() => {}), contratoSel: opcoes.contrato, situacao: opcoes.situacao === 'ABERTO' ? 'ABERTO' : 'TODOS', contratoLer: opcoes.aoLerContrato || (() => {}) };
    await rodada();
  },
};

if (require.main === module) (async () => {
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
