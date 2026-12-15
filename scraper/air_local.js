/* Agente AIR deste computador. Fica ouvindo só em 127.0.0.1; o botão "Atualizar" do B2B Open (AIR),
   aberto neste mesmo computador, pede a busca. O agente entra no AIR (sessão da própria pessoa; senha e
   código são sempre digitados por ela), aplica os filtros do roteiro, exporta e devolve a base ao painel.
   Não grava nada no GitHub e não guarda senha nem token. */
process.env.AIR_CDP_URL = process.env.AIR_CDP_URL || 'http://127.0.0.1:9222';
process.env.AIR_HEADED = '1';
const http = require('http');
const air = require('./air_export.js');

const PORTA = 47831;
/* só o painel publicado pode pedir: outro site aberto no navegador não recebe os chamados */
const ORIGEM = 'https://iatimcll-blip.github.io';

/* 2 = aceita as filas escolhidas no painel; 3 = aceita também as regionais/unidades; 4 = aceita também os status; 5 = aceita também o status do contrato; 6/7 = leitura corrigida do grupo Status Contrato; 8 = Situação "Todos" (antes "Aberto"); 9 = se "Todos" passar de 5000 linhas, repete com "Aberto"; 10 = o painel escolhe a Situação (B2B Todos, B2C Aberto).
   O painel confere antes de pedir. */
const VERSAO = 10;
let estado = { state: 'idle' };
let rodando = false;

async function atualizar(anteriores, filas, soFilas, regionais, statusSel, contratoSel, situacao) {
  rodando = true;
  const id = Date.now();
  let base = null;
  let lista = null;
  let listaReg = null;
  let listaSt = null;
  let listaCt = null;
  estado = { id, state: 'running', pct: 5, stepTxt: 'Iniciando…' };
  try {
    await air.rodadaLocal(
      s => { estado = { ...s, id, ...(s.lastRunConclusion === 'success' ? { ...base, filas: lista, regionais: listaReg, status: listaSt, contrato: listaCt } : {}) }; },
      (csv, n, inicio, descartados) => {
        const at = new Date().toISOString();
        base = { at, csv: air.comPausas(csv, { dAir: anteriores }, at), descartados };
      },
      { filas, regionais, status: statusSel, contrato: contratoSel, situacao, soFilas, aoLerFilas: f => { lista = f; }, aoLerRegionais: r => { listaReg = r; }, aoLerStatus: x => { listaSt = x; }, aoLerContrato: x => { listaCt = x; } });
  } catch (e) {
    console.log('Erro:', e.message);
    estado = { id, state: 'done', lastRunConclusion: 'error', errorCode: e.code || 'erro', lastError: String(e.message).split('\n')[0] };
  } finally {
    rodando = false;
  }
}

function responder(res, codigo, corpo) {
  res.writeHead(codigo, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': ORIGEM, Vary: 'Origin' });
  res.end(JSON.stringify(corpo));
}

http.createServer((req, res) => {
  if (req.headers.host !== '127.0.0.1:' + PORTA || req.headers.origin !== ORIGEM) { res.writeHead(403); return res.end(); }
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': ORIGEM, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Private-Network': 'true' });
    return res.end();
  }
  if (req.method === 'GET' && req.url === '/status') return responder(res, 200, { ...estado, versao: VERSAO });
  if (req.method === 'POST' && req.url === '/atualizar' && req.headers['content-type'] === 'application/json') {
    let corpo = '';
    req.on('data', c => { corpo += c; if (corpo.length > 2e6) req.destroy(); });
    req.on('end', () => {
      let anteriores = [], filas = [], soFilas = false, regionais = null, statusSel = [], contratoSel = [], situacao = 'TODOS';
      try {
        const j = JSON.parse(corpo);
        if (Array.isArray(j.anteriores)) anteriores = j.anteriores;
        if (Array.isArray(j.filas)) filas = j.filas.filter(f => typeof f === 'string' && f.length <= 150).slice(0, 500);
        if (Array.isArray(j.regionais) && j.regionais.length) regionais = j.regionais.slice(0, 100).filter(x => x && typeof x.r === 'string' && x.r.length <= 80).map(x => ({ r: x.r, u: (Array.isArray(x.u) ? x.u : []).filter(u => typeof u === 'string' && u.length <= 80).slice(0, 300) }));
        if (Array.isArray(j.status)) statusSel = j.status.filter(x => typeof x === 'string' && x.length <= 120).slice(0, 100);
        if (Array.isArray(j.contrato)) contratoSel = j.contrato.filter(x => typeof x === 'string' && x.length <= 120).slice(0, 100);
        soFilas = j.soFilas === true;
        situacao = j.situacao === 'ABERTO' ? 'ABERTO' : 'TODOS';
      } catch (_) {}
      const emAndamento = rodando;
      if (!rodando) atualizar(anteriores, filas, soFilas, regionais, statusSel, contratoSel, situacao);
      responder(res, 200, { ok: true, id: estado.id, emAndamento });
    });
    return;
  }
  responder(res, 404, { ok: false });
}).listen(PORTA, '127.0.0.1', () => console.log('Agente AIR deste computador pronto (porta ' + PORTA + ').'))
  .on('error', e => { console.log(e.code === 'EADDRINUSE' ? 'O agente já está rodando.' : e.message); process.exit(1); });
