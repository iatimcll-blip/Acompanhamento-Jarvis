/*
 * Cloudflare Worker: dispara o ciclo do Agente Atrix (workflow_dispatch em
 * .github/workflows/atrix-sync.yml) a partir de QUALQUER dispositivo, sem exigir um
 * Token do GitHub configurado no navegador de quem clica.
 *
 * Por que existe: painel_jarvis.html vive num repositório GitHub PÚBLICO. Um token com
 * permissão de escrita nunca pode ficar embutido no HTML nem no estado sincronizado
 * (ambos públicos) — isso equivaleria a publicar a senha do repositório pra qualquer
 * pessoa. Este Worker guarda o token real como secret do Cloudflare (nunca visível ao
 * navegador) e só expõe UMA ação fixa: disparar esse workflow específico. Protegido por
 * um segredo compartilhado simples (não é autenticação de usuário real — decisão
 * consciente, ver painel_jarvis.html, comentário perto de ATRIX_WORKER_URL) e por um
 * limite de frequência checado contra o histórico real de execuções do GitHub Actions
 * (não depende de nenhum estado local do navegador, então vale pra todos os dispositivos
 * ao mesmo tempo).
 */

const GH_API = 'https://api.github.com';

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function corsHeaders(env) {
  return {
    'Access-Control-Allow-Origin': env.ALLOWED_ORIGIN || 'https://iatimcll-blip.github.io',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

function json(data, status, env) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders(env) },
  });
}

function ghHeaders(env, extra = {}) {
  return {
    Authorization: `Bearer ${env.GH_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'atrix-trigger-worker',
    ...extra,
  };
}


/*
 * SEGURANÇA (2026-12-22): o segredo compartilhado que ficava no HTML público foi
 * ELIMINADO. Agora toda ação que ESCREVE (gravar a base, disparar robôs, publicar
 * chamados) exige uma sessão assinada (HMAC-SHA256, 12 h) emitida por `login`, que
 * confere usuário e senha NO SERVIDOR contra os cadastros da base (PBKDF2). Leituras
 * (sync_get e status) continuam abertas porque os mesmos dados já são públicos no
 * repositório. Quem não é Admin não consegue alterar cadastros/papéis/permissões de
 * ninguém (o Worker reimpõe a lista de usuários) — só a própria senha.
 * Secret necessário: SESSION_SECRET (wrangler secret put SESSION_SECRET).
 */
const SESSAO_HORAS = 12;
const MAX_CONTENT_B64 = 8 * 1024 * 1024;   // base64 do sync-state (hoje ~2 MB)
const MAX_TICKETS = 20000;
const enc = new TextEncoder();

function b64u(bytes) {
  let b = '';
  for (const x of bytes) b += String.fromCharCode(x);
  return btoa(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function unb64u(str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) str += '=';
  const b = atob(str);
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}
function iguais(a, b) { // comparação em tempo constante
  a = String(a); b = String(b);
  let d = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}
async function hmacKey(env) {
  return crypto.subtle.importKey('raw', enc.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}
async function emitirToken(env, u, r, v) {
  const corpo = b64u(enc.encode(JSON.stringify({ u, r, v, exp: Date.now() + SESSAO_HORAS * 3600e3 })));
  const sig = b64u(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(corpo))));
  return corpo + '.' + sig;
}
async function lerSessao(request, env) {
  if (!env.SESSION_SECRET) return null;
  const h = request.headers.get('Authorization') || '';
  const t = h.startsWith('Bearer ') ? h.slice(7).trim() : '';
  const [corpo, sig] = t.split('.');
  if (!corpo || !sig) return null;
  const esperado = b64u(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode(corpo))));
  if (!iguais(sig, esperado)) return null;
  try {
    const d = JSON.parse(new TextDecoder().decode(unb64u(corpo)));
    if (!d || typeof d.u !== 'string' || !(d.exp > Date.now())) return null;
    return d;
  } catch (e) { return null; }
}

/* base64 do arquivo sync-state.json  <->  objeto de estado (mesmo formato do painel) */
/* a base passa de 14 MB aberta: aqui cada conversão conta no limite de processamento do Worker */
function bytesDeB64(s) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(s);
  const bin = atob(s);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}
async function gunzipB64(d) {
  const bytes = bytesDeB64(d);
  const ds = new DecompressionStream('gzip');
  const w = ds.writable.getWriter(); w.write(bytes); w.close();
  return new Response(ds.readable).text();
}
/* arquivo da base (texto)  ->  texto do estado */
async function textoDoEstado(arquivo) {
  const w = JSON.parse(arquivo);
  if (w && typeof w.z !== 'undefined' && w.d) return w.z === 1 ? gunzipB64(w.d) : decodeURIComponent(escape(atob(w.d)));
  return arquivo;
}
async function codificarEstado(st) {
  const cs = new Blob([JSON.stringify(st)]).stream().pipeThrough(new CompressionStream('gzip'));
  const gz = new Uint8Array(await new Response(cs).arrayBuffer());
  let b = '';
  for (let i = 0; i < gz.length; i++) b += String.fromCharCode(gz[i]);
  return btoa(JSON.stringify({ z: 1, d: btoa(b) }));
}

/* p3: o navegador manda D = PBKDF2(SHA-256(senha), sal, iter) (o Worker não aguenta 600 mil voltas);
   aqui só se confere SHA-256(D) contra o que está gravado — D nunca aparece na base pública. */
async function sha256hex(t) {
  const b = await crypto.subtle.digest('SHA-256', enc.encode(t));
  return Array.from(new Uint8Array(b)).map(x => x.toString(16).padStart(2, '0')).join('');
}
/* Lista de usuários lida dentro do texto da base, sem abrir o resto. Só vale quando a chave
   aparece uma única vez; em qualquer dúvida devolve null e quem chamou abre a base inteira. */
function usuariosNoTexto(txt) {
  const chave = '"users":[';
  const k = txt.indexOf(chave);
  if (k < 0 || txt.indexOf(chave, k + 1) >= 0) return null;
  const ini = k + chave.length - 1;
  let nivel = 0, aspas = false;
  for (let i = ini; i < txt.length; i++) {
    const c = txt[i];
    if (aspas) { if (c === '\\') i++; else if (c === '"') aspas = false; continue; }
    if (c === '"') aspas = true;
    else if (c === '[' || c === '{') nivel++;
    else if ((c === ']' || c === '}') && --nivel === 0) {
      try { return JSON.parse(txt.slice(ini, i + 1)); } catch (e) { return null; }
    }
  }
  return null;
}
async function usuariosDaBase(env) {
  const res = await fetch(`${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/contents/${env.SYNC_STATE_FILE}?ref=${env.GH_BRANCH}`, { headers: ghHeaders(env, { Accept: 'application/vnd.github.raw+json' }) });
  if (res.status === 404) return [];
  if (!res.ok) throw new Error('Falha ao ler sync-state (HTTP ' + res.status + ')');
  const txt = await textoDoEstado(await res.text());
  const lista = usuariosNoTexto(txt);
  if (lista) return lista;
  const st = JSON.parse(txt);
  return Array.isArray(st && st.users) ? st.users : [];
}
/* formato que o painel grava: {"z":1,"d":"..."} em base64 */
function pareceEstado(content) {
  try {
    const c = String(content).replace(/\s+$/, '');
    return c.length % 4 === 0 && atob(c.slice(0, 16)) === '{"z":1,"d":"' && atob(c.slice(-8)).endsWith('"}');
  } catch (e) { return false; }
}
/* LEITURA PROTEGIDA: com EXIGIR_LOGIN = "1" nada é lido sem sessão. */
const exigirLogin = env => String(env.EXIGIR_LOGIN || '') === '1';

/* Antes de entrar, o navegador precisa do sal do usuário para calcular D. Usuário inexistente
   recebe um sal falso, sempre o mesmo, para não revelar quem está cadastrado. */
async function limitar(env, request, chave) {
  if (!env.LOGIN_LIMITER) return true;
  const ip = request.headers.get('CF-Connecting-IP') || 'x';
  return (await env.LOGIN_LIMITER.limit({ key: ip + '|' + chave })).success;
}
async function salDoLogin(env, request, payload) {
  const nome = String(payload.username || '').trim().slice(0, 60).toLowerCase();
  if (!nome) return { ok: false, status: 400, error: 'Informe o usuário.' };
  if (!await limitar(env, request, 'sal|' + nome)) return { ok: false, status: 429, error: 'Muitas tentativas. Aguarde 1 minuto.' };
  const u = (await usuariosDaBase(env)).find(x => !x.isGuest && x.pass && x.passType === 'p3' && String(x.username).toLowerCase() === nome);
  const p = u ? String(u.pass).split('$') : [];
  if (p.length === 4 && p[0] === 'p3') return { ok: true, iter: Number(p[1]), sal: p[2] };
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(env), enc.encode('sal|' + nome)));
  return { ok: true, iter: 600000, sal: Array.from(h.slice(0, 16)).map(x => x.toString(16).padStart(2, '0')).join('') };
}

/* Arquivos de dados que o painel pode pedir com sessão. Lista fechada: não é um leitor genérico. */
const ARQUIVOS = {
  'data/atrix_updates.json': {},
  'data/atrix-runner-status.json': {},
  'data/pbi_abertos.xlsx': {},
  /* modelo da escala DSR: tem nomes e afastamentos, por isso só com login */
  'assets/templates/Escala 2026 GG NO.xlsx': {},
  'data/sync-sobreaviso.json': { grava: true },
  'data/sync-dsr-volante.json': { grava: true },
};
const temArquivo = a => Object.prototype.hasOwnProperty.call(ARQUIVOS, a);
async function lerArquivo(env, arquivo, ref) {
  const r = /^[0-9a-f]{40}$/.test(String(ref || '')) ? ref : env.GH_BRANCH;
  const base = `${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}`;
  const res = await fetch(`${base}/contents/${arquivo}?ref=${r}`, { headers: ghHeaders(env) });
  if (res.status === 404) return { sha: '', content: '' };
  if (!res.ok) throw new Error('Falha ao ler o arquivo (HTTP ' + res.status + ')');
  const j = await res.json();
  if (j.content && j.encoding === 'base64') return { sha: j.sha, content: j.content };
  const b = await fetch(`${base}/git/blobs/${j.sha}`, { headers: ghHeaders(env) });
  if (!b.ok) throw new Error('Falha ao ler o arquivo (HTTP ' + b.status + ')');
  return { sha: j.sha, content: (await b.json()).content || '' };
}
async function gravarArquivo(env, arquivo, sha, content) {
  const res = await fetch(`${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/contents/${arquivo}`, {
    method: 'PUT',
    headers: ghHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ message: 'sync: ' + arquivo.split('/').pop() + ' (via worker)', content, branch: env.GH_BRANCH, ...(sha ? { sha } : {}) }),
  });
  if (!res.ok) { const e = new Error('Falha ao gravar (HTTP ' + res.status + ')'); e.status = res.status; throw e; }
}
const versaoSenha = u => String((u && u.pass) || '').slice(-16);

async function fazerLogin(env, request, payload) {
  const nome = String(payload.username || '').trim().slice(0, 60);
  const pre = String(payload.d || '');
  if (!nome || !/^[0-9a-f]{64}$/.test(pre)) return { ok: false, status: 400, error: 'Dados de login inválidos.' };
  if (env.LOGIN_LIMITER) {
    const ip = request.headers.get('CF-Connecting-IP') || 'x';
    const r = await env.LOGIN_LIMITER.limit({ key: ip + '|' + nome.toLowerCase() });
    if (!r.success) return { ok: false, status: 429, error: 'Muitas tentativas. Aguarde 1 minuto.' };
  }
  const users = await usuariosDaBase(env);
  const u = users.find(x => !x.isGuest && x.pass && String(x.username).toLowerCase() === nome.toLowerCase());
  let ok = false;
  if (u && u.passType === 'p3') {
    const p = String(u.pass).split('$');
    ok = p.length === 4 && p[0] === 'p3' && iguais(await sha256hex(pre), p[3]);
  } else {
    await sha256hex(pre); // custo parecido, sem revelar se o usuário existe
  }
  if (!ok) return { ok: false, status: 401, error: 'Usuário ou senha inválidos.' };
  const token = await emitirToken(env, u.username, u.role || 'viewer', versaoSenha(u));
  return { ok: true, status: 200, token, role: u.role || 'viewer', expiraEm: Date.now() + SESSAO_HORAS * 3600e3 };
}

/* Quem não é Admin só pode mudar a PRÓPRIA senha; o resto de `users` vem da base atual. */
async function protegerUsuarios(env, sessao, content) {
  const atual = await usuariosDaBase(env);
  const eu = atual.find(x => x.username === sessao.u);
  if (!eu || versaoSenha(eu) !== sessao.v) return { erro: 'Sessão expirada. Entre novamente.', status: 401 };
  /* o Admin pode mudar tudo: basta conferir o formato, sem abrir a base inteira */
  if (eu.role === 'admin' && pareceEstado(content)) return { content, admin: true };
  let novo, txt;
  try { txt = await textoDoEstado(new TextDecoder().decode(bytesDeB64(content))); novo = JSON.parse(txt); } catch (e) { return { erro: 'Conteúdo inválido.' }; }
  if (!novo || typeof novo !== 'object' || Array.isArray(novo)) return { erro: 'Conteúdo inválido.' };
  if (eu.role === 'admin') return { content, admin: true };
  const final = atual.map(x => ({ ...x }));
  const meuNovo = (Array.isArray(novo.users) ? novo.users : []).find(x => x && x.username === sessao.u);
  const k = final.findIndex(x => x.username === sessao.u);
  if (meuNovo && k >= 0 && meuNovo.pass !== final[k].pass && meuNovo.passType === 'p3' && /^p3\$\d{5,7}\$[0-9a-f]{32}\$[0-9a-f]{64}$/.test(String(meuNovo.pass || ''))) {
    final[k] = { ...final[k], pass: meuNovo.pass, passType: 'p3', trocar: false };
  }
  /* o texto também tem de dar a mesma lista em usuariosNoTexto: chave repetida ou escondida não passa */
  const certo = JSON.stringify(final);
  const mudou = certo !== JSON.stringify(novo.users) || certo !== JSON.stringify(usuariosNoTexto(txt));
  novo.users = final;
  if (mudou && novo.usersAt !== undefined) novo.usersAt = new Date().toISOString();
  return { content: mudou ? await codificarEstado(novo) : content, admin: false };
}

async function getLatestRunAgeMinutes(env) {
  const url = `${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/actions/workflows/${env.WORKFLOW_FILE}/runs?per_page=1`;
  const res = await fetch(url, { headers: ghHeaders(env) });
  if (!res.ok) return null; // se a checagem falhar, não bloqueia o disparo
  const data = await res.json();
  const run = (data.workflow_runs || [])[0];
  if (!run || !run.created_at) return null;
  return (Date.now() - new Date(run.created_at).getTime()) / 60000;
}

async function cancelQueuedRuns(env) {
  const url = `${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/actions/workflows/${env.WORKFLOW_FILE}/runs?status=queued&per_page=20`;
  const res = await fetch(url, { headers: ghHeaders(env) });
  if (!res.ok) return;
  const data = await res.json();
  for (const run of data.workflow_runs || []) {
    await fetch(`${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/actions/runs/${run.id}/cancel`, {
      method: 'POST',
      headers: ghHeaders(env),
    }).catch(() => {});
  }
}

async function pushTicketsJson(env, tickets) {
  if (!Array.isArray(tickets) || !tickets.length) return; // nada pra atualizar, mantém o arquivo atual
  const path = env.TICKETS_FILE;
  const getUrl = `${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/contents/${path}?ref=${env.GH_BRANCH}`;
  let sha = null;
  const info = await fetch(getUrl, { headers: ghHeaders(env) });
  if (info.ok) {
    const j = await info.json();
    sha = j.sha || null;
  }
  const putUrl = `${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/contents/${path}`;
  const body = {
    message: `chore: exportar chamados B2B (${tickets.length})`,
    content: utf8ToBase64(JSON.stringify(tickets, null, 2)),
    branch: env.GH_BRANCH,
  };
  if (sha) body.sha = sha;
  const res = await fetch(putUrl, {
    method: 'PUT',
    headers: ghHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`Falha ao publicar chamados (HTTP ${res.status}): ${errBody}`);
  }
}

async function dispatchWorkflow(env, workflowFile) {
  const url = `${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/actions/workflows/${workflowFile || env.WORKFLOW_FILE}/dispatches`;
  const res = await fetch(url, {
    method: 'POST',
    headers: ghHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({ ref: env.GH_BRANCH }),
  });
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    throw new Error(`Falha ao disparar o workflow (HTTP ${res.status}): ${errBody}`);
  }
}

/*
 * Ações de sincronização geral (pedido do usuário, 2026-09-16): reconstrução total
 * do fluxo de sync — em vez de cada dispositivo precisar gerar/configurar um Personal
 * Access Token do GitHub (fonte de uma sessão inteira de troubleshooting sem sucesso,
 * mesmo com token aparentemente bem configurado), a ESCRITA do estado sincronizado
 * (data/sync-state.json) passa a acontecer aqui, reaproveitando o MESMO GH_TOKEN que
 * já escreve com sucesso em pushTicketsJson() acima (permissão Contents:write já
 * comprovada funcionando neste repositório). A LEITURA nunca precisou de token (já
 * lê via raw.githubusercontent.com público, direto do navegador) — só a escrita
 * ganha esse proxy. `sync_get`/`sync_put` são deliberadamente burros (não fazem
 * merge nenhum) — toda a lógica de merge por chave/união já existe e continua
 * rodando no painel_jarvis.html; aqui só repassa sha+content pro GitHub.
 */
/* A resposta do GitHub já tem sha e content: ela é repassada em fluxo, só com "ok" na frente, sem
   abrir nem remontar os ~5 MB (isso estourava o limite de processamento e a leitura falhava).
   Acima de 1 MB a Contents API só devolve o sha; o conteúdo vem da Git Data API (até 100 MB). */
async function responderEstado(env) {
  const base = `${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}`;
  const info = await fetch(`${base}/contents/${env.SYNC_STATE_FILE}?ref=${env.GH_BRANCH}`, { headers: ghHeaders(env) });
  if (info.status === 404) return json({ ok: true, sha: null, content: null }, 200, env);
  if (!info.ok) throw new Error('Falha ao ler sync-state (HTTP ' + info.status + ')');
  const j = await info.json();
  if (!j.sha) return json({ ok: true, sha: null, content: null }, 200, env);
  if (j.content && j.encoding === 'base64') return json({ ok: true, sha: j.sha, content: j.content }, 200, env);
  const blob = await fetch(`${base}/git/blobs/${j.sha}`, { headers: ghHeaders(env) });
  if (!blob.ok) throw new Error('Falha ao ler conteúdo do sync-state (HTTP ' + blob.status + ')');
  const leitor = blob.body.getReader();
  const { value } = await leitor.read();
  if (!value || value[0] !== 123) throw new Error('Resposta inesperada do GitHub');
  leitor.releaseLock();
  const { readable, writable } = new TransformStream();
  (async () => {
    const w = writable.getWriter();
    await w.write(enc.encode('{"ok":true,'));
    await w.write(value.subarray(1));
    w.releaseLock();
    await blob.body.pipeTo(writable);
  })().catch(e => writable.abort(e).catch(() => {}));
  return new Response(readable, { status: 200, headers: json({}, 200, env).headers });
}

async function putSyncState(env, sha, content) {
  const path = env.SYNC_STATE_FILE;
  const url = `${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/contents/${path}`;
  const body = {
    message: 'sync: painel (via worker) ' + new Date().toISOString().slice(0, 16).replace('T', ' '),
    content,
    branch: env.GH_BRANCH,
  };
  if (sha) body.sha = sha;
  const res = await fetch(url, {
    method: 'PUT',
    headers: ghHeaders(env, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  const respBody = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(respBody.message || `Falha ao salvar sync-state (HTTP ${res.status})`);
    err.status = res.status;
    err.ghBody = respBody;
    throw err;
  }
  return respBody;
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders(env) });
    }
    if (request.method !== 'POST') {
      return json({ ok: false, error: 'Método não suportado.' }, 405, env);
    }

    let payload;
    try {
      payload = await request.json();
    } catch (e) {
      return json({ ok: false, error: 'Corpo da requisição inválido.' }, 400, env);
    }

    const acao = payload.action || 'atrix';
    const ACOES = ['atrix', 'login', 'login_sal', 'sync_get', 'sync_put', 'arquivo_get', 'arquivo_put', 'pbi_status', 'pbi_dispatch', 'air_status', 'air_dispatch'];
    /* ação desconhecida não pode cair no disparo do Atrix */
    if (!ACOES.includes(acao)) return json({ ok: false, error: 'Ação desconhecida.' }, 400, env);
    const LEITURAS = exigirLogin(env) ? [] : ['sync_get', 'pbi_status', 'air_status'];
    if (!env.SESSION_SECRET) return json({ ok: false, error: 'Servidor sem SESSION_SECRET configurado.' }, 503, env);
    if (acao === 'login') {
      try {
        const r = await fazerLogin(env, request, payload);
        if (!r.ok) return json({ ok: false, error: r.error }, r.status, env);
        return json({ ok: true, token: r.token, role: r.role, expiraEm: r.expiraEm }, 200, env);
      } catch (e) { return json({ ok: false, error: 'Falha ao validar o login.' }, 500, env); }
    }
    if (acao === 'login_sal') {
      try {
        const r = await salDoLogin(env, request, payload);
        return json(r, r.ok ? 200 : r.status, env);
      } catch (e) { return json({ ok: false, error: 'Falha ao preparar o login.' }, 500, env); }
    }
    let sessao = null;
    if (!LEITURAS.includes(acao)) {
      sessao = await lerSessao(request, env);
      if (!sessao) return json({ ok: false, error: 'Não autorizado. Entre novamente.' }, 401, env);
    }

    if (acao === 'arquivo_get' || acao === 'arquivo_put') {
      try {
        const arquivo = String(payload.arquivo || '');
        if (!temArquivo(arquivo)) return json({ ok: false, error: 'Arquivo não permitido.' }, 403, env);
        if (acao === 'arquivo_get') return json({ ok: true, ...await lerArquivo(env, arquivo, payload.ref) }, 200, env);
        if (!ARQUIVOS[arquivo].grava || !['admin', 'sr'].includes(sessao.r)) return json({ ok: false, error: 'Seu usuário não pode gravar aqui.' }, 403, env);
        if (typeof payload.content !== 'string' || !payload.content || payload.content.length > MAX_CONTENT_B64) return json({ ok: false, error: 'Conteúdo inválido ou grande demais.' }, 413, env);
        await gravarArquivo(env, arquivo, payload.sha || '', payload.content);
        return json({ ok: true }, 200, env);
      } catch (e) {
        return json({ ok: false, error: e.message || 'Erro desconhecido.' }, e.status === 409 ? 409 : 500, env);
      }
    }

    /* Ações de sincronização geral — ver comentário grande antes de getSyncState().
       Roteadas por payload.action; ausente = comportamento original (disparo do Atrix),
       pra não quebrar o botão que já funciona. */
    if (payload.action === 'sync_get') {
      try {
        return await responderEstado(env);
      } catch (e) {
        return json({ ok: false, error: e.message || 'Erro desconhecido.' }, 500, env);
      }
    }
    /* Botão "BI" do B2B Abertos (2026-11-10): dispara o agente que exporta a Base de
       Reparos do Power BI (.github/workflows/pbi-sync.yml). Se já houver uma rodada na fila
       ou rodando, não dispara outra — o painel só passa a acompanhar a que existe. */
    /* Status do agente do BI lido pela API (sem o cache de ~5 min do raw.githubusercontent),
       para o botão mostrar o andamento ao vivo. Só este arquivo — não é um leitor genérico. */
    if (payload.action === 'pbi_status') {
      try {
        /* alvo 'enc' = botão BI ENC do B2B Encerrados (2026-11-12) */
        /* alvo 'atrix' = status do agente Atrix do B2B Abertos (barras de % ao vivo, sem o cache do raw) */
        const arq = payload.alvo === 'atrix' ? 'data/atrix-runner-status.json' : payload.alvo === 'enc' ? 'data/pbi-enc-status.json' : payload.alvo === 'rede' ? 'data/pbi-rede-status.json' : payload.alvo === 'ofs' ? 'data/ofs-status.json' : 'data/pbi-runner-status.json';
        const url = `${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/contents/${arq}?ref=${env.GH_BRANCH}`;
        const r = await fetch(url, { headers: ghHeaders(env, { Accept: 'application/vnd.github.raw+json' }) });
        if (r.status === 404) return json({ ok: true, status: null, alvo: payload.alvo || '', ofs: true }, 200, env);
        if (!r.ok) return json({ ok: false, error: 'HTTP ' + r.status }, 502, env);
        return json({ ok: true, status: JSON.parse(await r.text()), alvo: payload.alvo || '', ofs: true }, 200, env);
      } catch (e) {
        return json({ ok: false, error: e.message || 'Erro desconhecido.' }, 500, env);
      }
    }
    if (payload.action === 'pbi_dispatch') {
      try {
        const wf = payload.alvo === 'enc' ? (env.PBI_ENC_WORKFLOW_FILE || 'pbi-enc-sync.yml') : payload.alvo === 'rede' ? (env.PBI_REDE_WORKFLOW_FILE || 'pbi-rede-sync.yml') : payload.alvo === 'ofs' ? 'ofs-sync.yml' : (env.PBI_WORKFLOW_FILE || 'pbi-sync.yml');
        const base = `${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/actions/workflows/${wf}/runs?per_page=5`;
        const r = await fetch(base, { headers: ghHeaders(env) });
        if (r.ok) {
          const d = await r.json();
          /* rodada parada na fila há mais de 45 min (reserva no PC desligado) não conta como "em andamento": é cancelada */
          const lista = d.workflow_runs || [];
          const velha = x => (x.status === 'queued' || x.status === 'waiting' || x.status === 'pending') && Date.now() - new Date(x.created_at).getTime() > 45 * 60000;
          for (const x of lista.filter(velha)) {
            await fetch(`${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/actions/runs/${x.id}/cancel`, { method: 'POST', headers: ghHeaders(env) }).catch(() => {});
          }
          const ativa = lista.find(x => !velha(x) && (x.status === 'queued' || x.status === 'in_progress' || x.status === 'waiting' || x.status === 'pending'));
          if (ativa) return json({ ok: true, alreadyRunning: true, startedAt: ativa.created_at }, 200, env);
        }
        await dispatchWorkflow(env, wf);
        return json({ ok: true }, 200, env);
      } catch (e) {
        return json({ ok: false, error: e.message || 'Erro desconhecido.' }, 500, env);
      }
    }
    /* Botão "AIR" do painel B2B Open (AIR): dispara o agente que exporta a base do AIR
       (.github/workflows/air-sync.yml) e lê o andamento (data/air-runner-status.json). */
    if (payload.action === 'air_status') {
      try {
        const url = `${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/contents/data/air-runner-status.json?ref=${env.GH_BRANCH}`;
        const r = await fetch(url, { headers: ghHeaders(env, { Accept: 'application/vnd.github.raw+json' }) });
        if (r.status === 404) return json({ ok: true, status: null }, 200, env);
        if (!r.ok) return json({ ok: false, error: 'HTTP ' + r.status }, 502, env);
        return json({ ok: true, status: JSON.parse(await r.text()) }, 200, env);
      } catch (e) {
        return json({ ok: false, error: e.message || 'Erro desconhecido.' }, 500, env);
      }
    }
    if (payload.action === 'air_dispatch') {
      try {
        const wf = env.AIR_WORKFLOW_FILE || 'air-sync.yml';
        const base = `${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/actions/workflows/${wf}/runs?per_page=5`;
        const r = await fetch(base, { headers: ghHeaders(env) });
        if (r.ok) {
          const d = await r.json();
          /* rodada parada na fila há mais de 45 min (reserva no PC desligado) não conta como "em andamento": é cancelada */
          const lista = d.workflow_runs || [];
          const velha = x => (x.status === 'queued' || x.status === 'waiting' || x.status === 'pending') && Date.now() - new Date(x.created_at).getTime() > 45 * 60000;
          for (const x of lista.filter(velha)) {
            await fetch(`${GH_API}/repos/${env.GH_OWNER}/${env.GH_REPO}/actions/runs/${x.id}/cancel`, { method: 'POST', headers: ghHeaders(env) }).catch(() => {});
          }
          const ativa = lista.find(x => !velha(x) && (x.status === 'queued' || x.status === 'in_progress' || x.status === 'waiting' || x.status === 'pending'));
          if (ativa) return json({ ok: true, alreadyRunning: true, startedAt: ativa.created_at }, 200, env);
        }
        await dispatchWorkflow(env, wf);
        return json({ ok: true }, 200, env);
      } catch (e) {
        return json({ ok: false, error: e.message || 'Erro desconhecido.' }, 500, env);
      }
    }
    if (payload.action === 'sync_put') {
      try {
        if (typeof payload.content !== 'string' || !payload.content || payload.content.length > MAX_CONTENT_B64) {
          return json({ ok: false, error: 'Conteúdo inválido ou grande demais.' }, 413, env);
        }
        const pr = await protegerUsuarios(env, sessao, payload.content);
        if (pr.erro) return json({ ok: false, error: pr.erro }, pr.status || 400, env);
        await putSyncState(env, payload.sha || null, pr.content);
        return json({ ok: true }, 200, env);
      } catch (e) {
        const status = e.status === 409 ? 409 : 500;
        return json({ ok: false, error: e.message || 'Erro desconhecido.', ghBody: e.ghBody }, status, env);
      }
    }

    const minInterval = Number(env.MIN_INTERVAL_MIN || '10');
    try {
      if (!payload.force) {
        const minsAgo = await getLatestRunAgeMinutes(env);
        if (minsAgo !== null && minsAgo < minInterval) {
          return json({
            ok: false,
            error: 'rate_limited',
            minsAgo: Math.floor(minsAgo),
            minsRemaining: Math.ceil(minInterval - minsAgo),
          }, 409, env);
        }
      }

      if (Array.isArray(payload.tickets) && payload.tickets.length > MAX_TICKETS) {
        return json({ ok: false, error: 'Lista de chamados grande demais.' }, 413, env);
      }
      await pushTicketsJson(env, payload.tickets);
      await cancelQueuedRuns(env);
      await dispatchWorkflow(env);

      return json({ ok: true }, 200, env);
    } catch (e) {
      return json({ ok: false, error: e.message || 'Erro desconhecido.' }, 500, env);
    }
  },
};
