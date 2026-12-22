/* Espelho do OFS neste computador. Fica ouvindo só em 127.0.0.1; o painel OFS do Jarvis (aberto neste mesmo
   computador) mostra a tela de um navegador que este agente abre e repassa cliques e teclas.
   O OFS não pode ser aberto dentro de outra página; aqui ele roda como página principal de um navegador próprio,
   então login e autenticação são os normais e quem digita é sempre a pessoa. O agente não lê, não grava e não
   envia senha, código ou cookie para lugar nenhum: o perfil do navegador fica só neste computador. */
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { chromium } = require('playwright');

const PORTA = 47832;
const ORIGEM = 'https://iatimcll-blip.github.io';
const OFS = 'https://alloha.fs.ocs.oraclecloud.com/';
const VERSAO = 3;
const PERFIL = path.join(process.env.LOCALAPPDATA || process.env.HOME || '.', 'JarvisOfsEspelho', 'perfil');

let ctx = null;
let page = null;
let abrindo = null;
let ultimoUso = Date.now();
let hashTela = '';

async function garantir(w, h) {
  if (page && !page.isClosed()) return page;
  if (abrindo) return abrindo;
  abrindo = (async () => {
    ctx = await chromium.launchPersistentContext(PERFIL, {
      channel: 'chrome',
      headless: true,
      viewport: { width: w, height: h },
      locale: 'pt-BR',
    });
    ctx.on('close', () => { ctx = null; page = null; });
    page = ctx.pages()[0] || (await ctx.newPage());
    /* links que abririam outra aba/janela passam a abrir na mesma tela espelhada */
    ctx.on('page', async p => {
      if (p === page) return;
      try { await p.waitForLoadState('domcontentloaded', { timeout: 15000 }); } catch (_) {}
      const u = p.url();
      try { await p.close(); } catch (_) {}
      if (u && u !== 'about:blank') { try { await page.goto(u); } catch (_) {} }
    });
    await page.goto(OFS, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
    return page;
  })();
  try { return await abrindo; } finally { abrindo = null; }
}

function responder(res, codigo, corpo, tipo) {
  const base = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': ORIGEM, 'Access-Control-Expose-Headers': 'X-Hash', Vary: 'Origin' };
  if (Buffer.isBuffer(corpo)) { res.writeHead(codigo, { ...base, 'Content-Type': tipo, 'X-Hash': hashTela }); return res.end(corpo); }
  res.writeHead(codigo, { ...base, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(corpo));
}

function lerJson(req) {
  return new Promise((ok, erro) => {
    let c = '';
    req.on('data', d => { c += d; if (c.length > 1e5) { req.destroy(); erro(new Error('grande')); } });
    req.on('end', () => { try { ok(JSON.parse(c || '{}')); } catch (e) { erro(e); } });
  });
}

const TECLAS = new Set(['Enter', 'Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);

async function evento(e) {
  if (!page || page.isClosed()) return;
  const n = v => Math.max(0, Math.min(4000, Number(v) || 0));
  switch (e.tipo) {
    case 'move': return page.mouse.move(n(e.x), n(e.y));
    case 'click': await page.mouse.move(n(e.x), n(e.y)); return page.mouse.click(n(e.x), n(e.y), { button: e.botao === 2 ? 'right' : 'left', clickCount: e.duplo ? 2 : 1 });
    case 'wheel': await page.mouse.move(n(e.x), n(e.y)); return page.mouse.wheel(Number(e.dx) || 0, Number(e.dy) || 0);
    case 'texto': if (typeof e.texto === 'string' && e.texto.length <= 500) return page.keyboard.insertText(e.texto); return;
    case 'tecla': if (TECLAS.has(e.tecla)) return page.keyboard.press(e.tecla); return;
    case 'atalho': if (['a', 'c', 'v', 'x'].includes(e.tecla)) return page.keyboard.press('Control+' + e.tecla); return;
  }
}

const srv = http.createServer(async (req, res) => {
  if (req.headers.host !== '127.0.0.1:' + PORTA || req.headers.origin !== ORIGEM) { res.writeHead(403); return res.end(); }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': ORIGEM, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600', 'Access-Control-Allow-Private-Network': 'true', Vary: 'Origin' });
    return res.end();
  }
  ultimoUso = Date.now();
  try {
    if (req.method === 'GET' && req.url === '/status') {
      return responder(res, 200, { versao: VERSAO, aberto: !!(page && !page.isClosed()), url: page && !page.isClosed() ? page.url().split('?')[0] : '' });
    }
    if (req.method === 'POST' && req.url === '/abrir') {
      const b = await lerJson(req);
      const w = Math.max(400, Math.min(2400, Number(b.w) || 1280));
      const h = Math.max(300, Math.min(1600, Number(b.h) || 700));
      const p = await garantir(w, h);
      await p.setViewportSize({ width: w, height: h }).catch(() => {});
      return responder(res, 200, { ok: true });
    }
    if (req.method === 'GET' && req.url.startsWith('/tela')) {
      if (!page || page.isClosed()) return responder(res, 409, { erro: 'fechado' });
      /* qualidade moderada e só envia a imagem quando a tela mudou (deixa o painel leve) */
      const img = await page.screenshot({ type: 'jpeg', quality: 55 });
      hashTela = crypto.createHash('md5').update(img).digest('hex');
      const antes = (new URL(req.url, 'http://x').searchParams.get('h') || '');
      if (antes === hashTela) return responder(res, 200, { igual: true, hash: hashTela });
      return responder(res, 200, img, 'image/jpeg');
    }
    if (req.method === 'POST' && req.url === '/evento') {
      await evento(await lerJson(req));
      return responder(res, 200, { ok: true });
    }
    if (req.method === 'POST' && req.url === '/ir') {
      const b = await lerJson(req);
      if (page && !page.isClosed() && b.destino === 'ofs') await page.goto(OFS, { waitUntil: 'domcontentloaded' }).catch(() => {});
      return responder(res, 200, { ok: true });
    }
    if (req.method === 'POST' && req.url === '/fechar') {
      if (ctx) await ctx.close().catch(() => {});
      return responder(res, 200, { ok: true });
    }
    res.writeHead(404); res.end();
  } catch (e) {
    responder(res, 500, { erro: String(e.message).split('\n')[0] });
  }
});

/* fecha o navegador depois de 15 minutos sem uso (libera memória; a sessão fica salva no perfil) */
setInterval(() => {
  if (ctx && Date.now() - ultimoUso > 15 * 60 * 1000) ctx.close().catch(() => {});
}, 60 * 1000).unref();

srv.listen(PORTA, '127.0.0.1', () => console.log('Espelho do OFS ouvindo em 127.0.0.1:' + PORTA + ' (versão ' + VERSAO + ')'));
