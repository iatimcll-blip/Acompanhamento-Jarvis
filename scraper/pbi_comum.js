/* Partes comuns dos agentes do BI (pbi_export.js e pbi_enc_export.js).
 *
 * 1) (2026-11-30, pedido do usuário) O BI não depende do PC principal: roda num servidor do GitHub e,
 *    quando a Microsoft pede autenticação, solicita o Microsoft Authenticator ali mesmo — o número
 *    aparece no painel, em qualquer aparelho. Depois da aprovação a sessão é guardada CIFRADA
 *    (AES-256-GCM, chave derivada do secret PBI_SESSION) no cache do GitHub Actions, para só pedir
 *    de novo quando a Microsoft exigir. Nada da sessão vai para o repositório nem para os logs.
 *
 * 2) Reserva: só se a Microsoft não liberar o login pela nuvem, a rodada vai para o PC principal;
 *    ali, login vencido vira um pedido em <AUTH_DIR>/precisa-login-<alvo>.json para o vigia
 *    (pbi_login_vigia.js) abrir a janela de login.
 *
 * O agente NUNCA digita credenciais (nem e-mail, nem senha).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const zlib = require('zlib');

/* ── Sessão do Power BI ── */
function chaveSessao() {
  const s = (process.env.PBI_SESSION || '').trim();
  return s ? Buffer.from(crypto.hkdfSync('sha256', s, 'jarvis-pbi', 'sessao-cache-v1', 32)) : null;
}
/* grava a sessão atual cifrada no arquivo que o workflow guarda no cache (só os cookies) */
function guardarSessaoCifrada(stateFile) {
  const arq = process.env.PBI_SESSAO_CACHE || '', k = chaveSessao();
  if (!arq || !k) return false;
  const st = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const dados = Buffer.concat([c.update(zlib.gzipSync(JSON.stringify({ cookies: st.cookies || [], origins: [] }))), c.final()]);
  fs.mkdirSync(path.dirname(arq), { recursive: true });
  fs.writeFileSync(arq, Buffer.concat([Buffer.from('JPS1'), iv, c.getAuthTag(), dados]));
  try { if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'sessao=true\n'); } catch (_) {}
  return true;
}
function abrirSessaoCifrada(log) {
  const arq = process.env.PBI_SESSAO_CACHE || '', k = chaveSessao();
  if (!arq || !k || !fs.existsSync(arq)) return null;
  try {
    const b = fs.readFileSync(arq);
    if (b.subarray(0, 4).toString() !== 'JPS1') throw new Error('formato');
    const d = crypto.createDecipheriv('aes-256-gcm', k, b.subarray(4, 16));
    d.setAuthTag(b.subarray(16, 32));
    return zlib.gunzipSync(Buffer.concat([d.update(b.subarray(32)), d.final()]));
  } catch (_) {
    /* secret trocado (login novo) ou arquivo estragado: vale o secret */
    if (log) log('Sessão guardada não pôde ser aberta (o secret mudou?) — usando o secret.');
    return null;
  }
}
/* ordem: arquivo já existente (PC) > sessão guardada na nuvem > secret PBI_SESSION */
function carregarSessao(authDir, stateFile, log) {
  if (fs.existsSync(stateFile)) return 'arquivo';
  let dados = abrirSessaoCifrada(log), origem = 'cache';
  if (!dados) {
    const v = (process.env.PBI_SESSION || '').trim();
    if (!v) return '';
    try { dados = zlib.gunzipSync(Buffer.from(v, 'base64')); }
    catch (e) { throw Object.assign(new Error('O secret PBI_SESSION está inválido (' + e.message + ').'), { code: 'login_required' }); }
    origem = 'secret';
  }
  fs.mkdirSync(authDir, { recursive: true });
  fs.writeFileSync(stateFile, dados);
  if (log) log(origem === 'cache' ? 'Sessão do Power BI carregada da última autenticação (guardada cifrada).' : 'Sessão do Power BI carregada do secret.');
  return origem;
}
/* chamada sempre que o relatório abriu: guarda os cookies renovados */
async function salvarSessao(ctx, stateFile, log) {
  try { await ctx.storageState({ path: stateFile }); guardarSessaoCifrada(stateFile); }
  catch (e) { if (log) log('aviso: sessão não guardada: ' + e.message); }
}

/* A Microsoft pediu autenticação: solicita o Authenticator, publica o número no status e segue depois
   da aprovação. Devolve o resultado de aguardarRelatorio ou lança o erro com o motivo. */
const MOTIVOS = {
  bloqueado: 'A Microsoft recusou o acesso a partir deste servidor (regra de segurança da conta).',
  sem_conta: 'A sessão guardada não reconhece mais a conta — é preciso renovar o secret PBI_SESSION uma vez.',
  falha: 'Não foi possível pedir a aprovação no Microsoft Authenticator.'
};
async function resolverLogin(page, { url, botao, status, ctx, stateFile, prazo, log, pronto }) {
  const erro = (msg, code) => Object.assign(new Error(msg), { code });
  const fila = minutosNaFila();
  /* pedido parado na fila: quem clicou não está mais olhando — não dispara o código à toa */
  if (fila > PEDIDO_VELHO_MIN) throw erro('O pedido esperou ' + fila + ' min na fila e a Microsoft pediu autenticação. Clique em ' + botao + ' de novo para receber o código.', 'pedido_velho');
  await status({ step: 1, stepTxt: 'A Microsoft pediu autenticação — solicitando aprovação no Microsoft Authenticator…' });
  const r = await autenticarComReenvio(page, url, async (n, vez, de) => {
    await status({ step: 1, stepTxt: (n ? 'Aprove no Microsoft Authenticator do celular: número ' + n : 'Aprove a notificação no Microsoft Authenticator do celular') + ' (pedido ' + vez + ' de ' + de + ')', errorCode: 'mfa', mfaNumero: n || '', mfaAte: new Date(Date.now() + AUTH_ESPERA_MS).toISOString(), mfaNuvem: !!process.env.PBI_SESSAO_CACHE });
  }, log);
  await status({ errorCode: '', mfaNumero: '', mfaAte: '' });
  if (r === 'timeout') throw erro('Ninguém aprovou o código do Microsoft Authenticator. Clique em ' + botao + ' de novo para receber um código novo — a aprovação é feita no celular.', 'mfa_timeout');
  if (r !== true) throw erro(MOTIVOS[r] || MOTIVOS.falha, 'login_recusado');
  await salvarSessao(ctx, stateFile, log);
  await status({ step: 1, stepTxt: 'Autenticado pelo Authenticator — abrindo o relatório' });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
  const ok = await aguardarRelatorio(page, prazo, pronto);
  if (ok === 'login') throw erro('A Microsoft pediu autenticação de novo logo depois da aprovação.', 'login_recusado');
  await salvarSessao(ctx, stateFile, log);
  return ok;
}

/* Rodapé dos relatórios: "Ticket mais recente: dd/mm/aaaa hh:mm:ss" (Abertos) ou "Reparo mais recente: …"
   (Encerrados) — diz até quando vão os dados do Power BI. Vai para o painel, ao lado do botão. */
const RE_RECENTE = /(?:Ticket|Reparo|Chamado)\s*(?:mais\s*)?recente\s*:?\s*(\d{2}\/\d{2}\/\d{4})\s*(\d{2}:\d{2}(?::\d{2})?)/i;
async function lerTicketRecente(page, ms = 15000) {
  const fim = Date.now() + ms;
  do {
    const txt = await page.evaluate(() => [...document.querySelectorAll('visual-container')].map(v => v.textContent || '').join('\n')).catch(() => '');
    const m = RE_RECENTE.exec(String(txt).replace(/\u00a0/g, ' '));
    if (m) return m[1] + ' ' + m[2];
    await page.waitForTimeout(1000);
  } while (Date.now() < fim);
  return '';
}

/* job "nuvem": avisa o workflow que o PC deve assumir (sem marcar a rodada como falha) */
function saidaFallback() {
  try { if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'fallback=true\n'); } catch (_) {}
}

/* vigia vivo = gravou o batimento há menos de 90 s */
function vigiaVivo(authDir) {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(authDir, 'vigia.json'), 'utf8'));
    return Date.now() - new Date(v.at).getTime() < 90000;
  } catch (_) { return false; }
}

/* deixa o pedido de login para o vigia; devolve true se o vigia está rodando para atender */
function pedirLoginNoPC(authDir, alvo) {
  try {
    fs.writeFileSync(path.join(authDir, 'precisa-login-' + alvo + '.json'), JSON.stringify({ alvo, at: new Date().toISOString() }));
  } catch (_) { return false; }
  return vigiaVivo(authDir);
}

/* 3) Pedido do usuário (2026-11-26): quando a Microsoft pedir para autenticar, solicitar o
 *    AUTHENTICATOR em vez da senha. Na tela "Insira a senha" o agente clica em "Entrar de outra
 *    forma" › "Aprovar uma solicitação em meu aplicativo Microsoft Authenticator", lê o número que
 *    aparece (correspondência de números) e o publica no status — o painel mostra o número e a
 *    pessoa aprova no celular. Nunca digita senha nem e-mail. Se ninguém aprovar em
 *    AUTH_ESPERA_MS, devolve false (o agente segue o caminho antigo: login vencido).
 *    onNumero(numero|'') é chamado quando o pedido é enviado ao celular. */
const AUTH_ESPERA_MS = 4 * 60000;
const HOST_LOGIN = /login\.microsoftonline\.com|login\.live\.com|login\.microsoft\.com/i;
const SEL_FORM = 'input[name="loginfmt"], input[type="password"], #i0116, #i0118';

/* 2026-11-28: o repositório é público (os logs do Actions também) — nunca imprimir e-mail de conta */
const mascarar = t => String(t || '').replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '«conta»');

/* Pedido que ficou na fila (PC do agente desligado/em suspensão): minutos entre o clique e agora.
   PBI_PEDIDO_EM = segundos Unix gravados pelo job "onde" no momento do clique. */
const PEDIDO_VELHO_MIN = 15;
function minutosNaFila() {
  const t = Number(process.env.PBI_PEDIDO_EM || 0);
  return t > 0 ? Math.max(0, Math.round((Date.now() / 1000 - t) / 60)) : 0;
}

/* Ninguém aprovou o código: pede OUTRO (nova tela de login = novo número), até AUTH_RODADAS vezes.
   Devolve true | 'timeout' (ninguém aprovou) | false (não deu para usar o Authenticator). */
const AUTH_RODADAS = 2;
async function autenticarComReenvio(page, url, onNumero, log) {
  let r = false;
  for (let i = 1; i <= AUTH_RODADAS; i++) {
    r = await autenticarPeloAuthenticator(page, n => onNumero(n, i, AUTH_RODADAS), log);
    if (r !== 'timeout' || i === AUTH_RODADAS) return r;
    try { (log || console.log)('Authenticator: pedindo um código novo (' + (i + 1) + ' de ' + AUTH_RODADAS + ').'); } catch (_) {}
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 }).catch(() => {});
    if (await aguardarRelatorio(page, 60000) === 'ok') return true;
  }
  return r;
}

/* Nenhuma etapa pode ficar presa em silêncio até o GitHub cancelar a rodada */
function comPrazo(promessa, ms, nome) {
  let t;
  return Promise.race([promessa, new Promise((_, err) => { t = setTimeout(() => err(new Error('Passou do prazo de ' + Math.round(ms / 60000) + ' min ao ' + nome + '.')), ms); })]).finally(() => clearTimeout(t));
}

/* fechar o navegador nunca pode segurar a rodada (com o PC sem memória o close fica pendurado) */
const fechar = alvo => comPrazo(Promise.resolve().then(() => alvo.close()), 15000, 'fechar o navegador').catch(() => {});

/* Vigia da rodada (2026-11-28): se algo travar, publica o erro e encerra ANTES de o GitHub cancelar o job —
   assim o painel nunca fica parado em "rodando". Nuvem: job de 15 min; PC: job de 22 min. */
function vigiarRodada(publicarErro, estaRodando, log) {
  const min = Number(process.env.PBI_PRAZO_MIN) || (process.env.PBI_FALLBACK_PC === '1' ? 13 : 19);
  const t = setTimeout(async () => {
    const rodando = estaRodando();
    try { (log || console.log)('Prazo da rodada (' + min + ' min) esgotado' + (rodando ? ' — encerrando com erro.' : ' — encerrando.')); } catch (_) {}
    if (rodando) await comPrazo(publicarErro('A rodada passou de ' + min + ' min sem terminar (o computador do agente pode estar sem memória ou sem rede). Clique de novo.'), 60000, 'publicar o erro').catch(() => {});
    process.exit(rodando ? 1 : 0);
  }, min * 60000);
  t.unref();
  return () => clearTimeout(t);
}

/* Espera o relatório (contador Total) ou uma tela de login. Passagem rápida pelo login.microsoftonline.com
   (SSO silencioso) não conta: só vale como login se aparecer uma tela de autenticação ou a página
   ficar >8 s no domínio da Microsoft. */
async function aguardarRelatorio(page, ms, pronto) {
  const fim = Date.now() + ms; let desde = 0;
  while (Date.now() < fim) {
    if (await page.locator(pronto || 'svg[aria-label^="Total "]').count().catch(() => 0)) return 'ok';
    if (HOST_LOGIN.test(page.url())) {
      if (!desde) desde = Date.now();
      if (Date.now() - desde > 1500 && await page.locator(SEL_FORM + ', #idA_PWD_SwitchToCredPicker, #idSIButton9, #idRichContext_DisplaySign').count().catch(() => 0)) return 'login';
      if (Date.now() - desde > 8000) return 'login';
    } else desde = 0;
    await page.waitForTimeout(700);
  }
  return HOST_LOGIN.test(page.url()) ? 'login' : 'timeout';
}

/* Resolve as telas de autenticação da Microsoft pedindo o Authenticator — e PEDINDO DE NOVO se a
   solicitação falhar. Telas: senha > "Entrar de outra forma"; lista de métodos > Authenticator;
   "A solicitação não foi enviada" > Avançar (reenvia, até 4 envios); número de correspondência (publicado
   via onNumero); "Continuar conectado?" > Sim; escolha de conta. Nunca digita senha nem e-mail. */
const BLOQUEIO = /AADSTS53\d{3,4}|não (é possível|pode) acessar (isso|isto|este recurso)|não tem acesso a (isso|isto|este recurso)|acesso condicional|não atende aos critérios|You can(no|')t (get there from here|access this)|sign-in was blocked|Sua (entrada|conta) foi bloqueada/i;
async function autenticarPeloAuthenticator(page, onNumero, log) {
  const L = (...a) => { try { (log || console.log)(...a); } catch (_) {} };
  const fim = Date.now() + AUTH_ESPERA_MS + 150000;
  let maisCliques = 0, telaDesde = 0, telaChave = '', backs = 0, diagTelas = 0, diagPasskey = false, diagFeito = false, envios = 0, numeroPublicado = null, ultimaAcao = 0, esperaDesde = 0, ultimoTitulo = '', semContaDesde = 0;
  const texto = () => page.evaluate(() => ((document.body && document.body.innerText) || '').replace(/\s+/g, ' ').slice(0, 600)).catch(() => '');
  try {
    while (Date.now() < fim) {
      const u = page.url();
      if (!HOST_LOGIN.test(u)) {
        if (/powerbi\.com|fs\.ocs\.oraclecloud\.com/i.test(u)) { L('Authenticator: autenticado, de volta ao ' + (/powerbi/i.test(u) ? 'Power BI' : 'OFS') + '.'); return true; }
        await page.waitForTimeout(1000); continue;
      }
      const t = await texto();
      /* 1) aguardando aprovação no celular (com ou sem número) */
      const numero = await page.evaluate(() => {
        const ok = e => e.offsetParent !== null && /^\s*\d{1,3}\s*$/.test(e.textContent || '');
        const el = [...document.querySelectorAll('[id$="DisplaySign"], .displaySign')].find(ok)
          || [...document.querySelectorAll('div,span')].filter(e => e.children.length === 0).find(ok);
        return el ? el.textContent.trim() : '';
      }).catch(() => '');
      const telaAprovar = /Aprovar entrada|Abra o aplicativo (Microsoft )?Authenticator|aprove a solicitação|Aprovar solicitação|Verifique seu telefone|Approve sign in/i.test(t);
      const titulo = await page.evaluate(() => { const h = [...document.querySelectorAll('#loginHeader, [role="heading"], h1')].find(e => e.offsetParent !== null); return h ? h.textContent.replace(/\s+/g, ' ').trim() : ''; }).catch(() => '');
      if (titulo && titulo !== ultimoTitulo) { ultimoTitulo = titulo; L('Authenticator: tela «' + mascarar(titulo).slice(0, 60) + '»'); if (diagTelas++ < 8) { try { const c = await page.evaluate(() => [...document.querySelectorAll('a,button,input[type=submit],[role=button],[role=link],[data-bind*="tile"]')].filter(e => e.offsetParent !== null).map(e => ((e.id ? '#' + e.id + ' ' : '') + (e.innerText || e.value || '')).replace(/\\s+/g, ' ').trim().slice(0, 60)).slice(0, 12)); L('   opções: ' + mascarar(c.join(' | '))); } catch (_) {} } }
      { const chave = titulo + '|' + t.slice(0, 80); if (chave !== telaChave) { telaChave = chave; telaDesde = Date.now(); } else if (!numero && !telaAprovar && Date.now() - telaDesde > 90000) { L('Authenticator: a mesma tela ficou parada por 90 s («' + mascarar(titulo).slice(0, 50) + '») — desistindo para tentar o PC principal.'); return false; } }
      if (BLOQUEIO.test(t)) { L('Authenticator: a Microsoft recusou o acesso deste servidor.'); return 'bloqueado'; }
      if (numero || telaAprovar) {
        if (!esperaDesde) esperaDesde = Date.now();
        if (numeroPublicado === null || numero !== numeroPublicado) { numeroPublicado = numero; await onNumero(numero); L('Authenticator: aguardando aprovação no celular' + (numero ? ' (número ' + numero + ')' : '') + '.'); }
        if (Date.now() - esperaDesde > AUTH_ESPERA_MS) { L('Authenticator: ninguém aprovou em ' + (AUTH_ESPERA_MS / 60000) + ' min.'); return 'timeout'; }
        await page.waitForTimeout(1500); continue;
      }
      esperaDesde = 0;
      /* 2) solicitação não enviada / negada / expirada > PEDE DE NOVO (Avançar) */
      if (/A solicitação não foi enviada|Não foi possível enviar uma notificação|solicitação (foi )?negada|solicitação expirou|Sign-in was denied|request wasn't sent/i.test(t)) {
        if (!diagFeito) { diagFeito = true; try {
          const d = await page.evaluate(() => ({ txt: ((document.body && document.body.innerText) || '').replace(/\s+/g, ' ').slice(0, 420), ctl: [...document.querySelectorAll('a,button,input[type=submit],[role=button]')].filter(e => e.offsetParent !== null).map(e => ((e.id ? '#' + e.id + ' ' : '') + (e.innerText || e.value || '')).replace(/\s+/g, ' ').trim().slice(0, 50)).slice(0, 12) }));
          L('Diagnóstico da tela: ' + mascarar(d.txt)); L('Diagnóstico dos botões: ' + mascarar(d.ctl.join(' | ')));
        } catch (_) {} }
        if (envios >= 5) { L('Authenticator: a Microsoft não enviou/recebeu a solicitação após ' + envios + ' tentativas.'); return false; }
        const av = page.locator('#idSIButton9, #idSubmit_SAOTCAS_Continue, input[type=submit]').first();
        if (await av.count()) { envios++; L('Authenticator: solicitação falhou — pedindo a autenticação de novo (tentativa ' + (envios + 1) + ').'); numeroPublicado = null; await page.waitForTimeout(8000 * envios); await av.click().catch(() => {}); await page.waitForTimeout(2500); continue; }
      }
      /* 3) "Continuar conectado?" > Sim */
      if (await page.locator('#KmsiCheckboxField, #KmsiDescription').count().catch(() => 0)) { await page.locator('#idSIButton9').click().catch(() => {}); L('Authenticator: "Continuar conectado" > Sim.'); await page.waitForTimeout(2000); continue; }
      /* 3b) 2026-12-23: a Microsoft passou a abrir a tela de chave de acesso (Windows Hello, impressão digital, PIN ou chave
         de segurança), que o servidor não tem como usar e que travava a rodada até o tempo esgotar. Aqui se escolhe
         "Entrar de outra forma" (ou Cancelar) para cair na lista de métodos, onde o passo 4 escolhe o Authenticator. */
      if (/Detec[cç][aã]o Facial|impress[aã]o digital|chave de seguran|Windows Hello|passkey|security key|fingerprint/i.test(titulo + ' ' + t.slice(0, 200)) && Date.now() - ultimaAcao > 4000) {
        if (!diagPasskey) { diagPasskey = true; try {
          const d = await page.evaluate(() => ({ txt: ((document.body && document.body.innerText) || '').replace(/\s+/g, ' ').slice(0, 420), ctl: [...document.querySelectorAll('a,button,input[type=submit],[role=button],[role=link]')].filter(e => e.offsetParent !== null).map(e => ((e.id ? '#' + e.id + ' ' : '') + (e.innerText || e.value || '')).replace(/\s+/g, ' ').trim().slice(0, 50)).slice(0, 14) }));
          L('Diagnóstico (chave de acesso) tela: ' + mascarar(d.txt)); L('Diagnóstico (chave de acesso) botões: ' + mascarar(d.ctl.join(' | ')));
        } catch (_) {} }
        /* Confirmado em 2026-12-23 (log da rodada): essa tela tem "Voltar" (#idBtn_Back) e "Tentar novamente" (#idSIButton9). Voltar leva à
           lista de métodos/senha, onde os passos abaixo escolhem o Authenticator. */
        /* "…" (#moreOptions) abre o menu de outras formas de entrar; escolhe o Authenticator (nunca a senha). */
        const mais = page.locator('#moreOptions');
        if (maisCliques < 3 && await mais.count().catch(() => 0) && await mais.isVisible().catch(() => false)) {
          maisCliques++; ultimaAcao = Date.now(); L('Authenticator: abrindo o menu de outras formas de entrar (' + maisCliques + ').');
          const folhas = () => page.evaluate(() => [...document.querySelectorAll('a,button,li,span,div,[role]')].filter(e => e.offsetParent !== null && e.children.length <= 1).map(e => (e.id ? '#' + e.id + ' ' : '') + (e.innerText || '').replace(/\s+/g, ' ').trim()).filter(x => x && x.length < 70));
          const antes = new Set(await folhas().catch(() => []));
          await mais.click().catch(() => {}); await page.waitForTimeout(1500);
          const novos = (await folhas().catch(() => [])).filter(x => !antes.has(x));
          L('   menu (novos itens): ' + mascarar([...new Set(novos)].slice(0, 12).join(' | ')));
          const alvo = page.locator('a,button,li,[role=menuitem],[role=link],[role=button],span,div').filter({ hasText: /^\s*(Op[cç][õo]es de (entrada|login|logon)|Sign-in options|Outras? (formas?|maneiras?|op[cç][õo]es)|Other ways|Usar (o )?Authenticator)/i }).last();
          if (await alvo.count().catch(() => 0)) { L('Authenticator: escolhendo "opções de entrada" no menu.'); await alvo.click().catch(() => {}); await page.waitForTimeout(2500); }
          continue;
        }
        const voltar = page.locator('#idBtn_Back');
        if (backs < 4 && await voltar.count().catch(() => 0) && await voltar.isVisible().catch(() => false)) { backs++; ultimaAcao = Date.now(); L('Authenticator: tela de chave de acesso — clicando em Voltar para escolher o Authenticator (' + backs + ').'); await voltar.click().catch(() => {}); await page.waitForTimeout(3000); continue; }
        const alt = page.locator('#signInAnotherWay, #idA_PWD_SwitchToCredPicker, #moreOptions, a, button, [role=button], [role=link]').filter({ hasText: /^\s*(Entrar|Fazer login|Fazer logon|Iniciar sess[aã]o)?\s*(de )?(outra|outras) (forma|maneira|op[cç][aã]o)|Sign in another way|Other ways to sign in|Use (a )?different (method|option)|Cancelar|Cancel\s*$/i }).first();
        if (await alt.count().catch(() => 0) && await alt.isVisible().catch(() => false)) { ultimaAcao = Date.now(); L('Authenticator: tela de chave de acesso — escolhendo outra forma de entrar.'); await alt.click().catch(() => {}); await page.waitForTimeout(2500); continue; }
      }
      /* 4) lista de métodos > Authenticator */
      const tile = page.locator('[data-bind*="$parent.tile"], [role=button], [data-test-id]').filter({ hasText: /(Aprovar|Approve).{0,40}Microsoft Authenticator|Microsoft Authenticator/i }).first();
      if (await tile.count() && await tile.isVisible().catch(() => false)) { envios++; L('Authenticator: escolhendo "Aprovar uma solicitação em meu aplicativo Microsoft Authenticator".'); numeroPublicado = null; await tile.click().catch(() => {}); await page.waitForTimeout(2500); continue; }
      /* 5) tela de senha > "Entrar de outra forma" */
      const outra = page.locator('#idA_PWD_SwitchToCredPicker');
      if (await outra.count() && await outra.isVisible().catch(() => false)) { L('Authenticator: tela de senha — escolhendo outra forma de entrar.'); await outra.click().catch(() => {}); await page.waitForTimeout(2500); continue; }
      /* 6) escolha de conta já conhecida (nunca digita nada) */
      const conta = page.locator('[data-test-id*="@"], #tilesHolder [role=button]').filter({ hasText: /@/ }).first();
      if (await conta.count() && Date.now() - ultimaAcao > 5000) { ultimaAcao = Date.now(); await conta.click().catch(() => {}); await page.waitForTimeout(2500); continue; }
      /* 7) a Microsoft pede o e-mail (não reconhece a conta): o agente não digita nada */
      const email = page.locator('input[name="loginfmt"]:not(.moveOffScreen)').first();
      if (await email.count() && await email.isVisible().catch(() => false)) {
        if (!semContaDesde) semContaDesde = Date.now();
        if (Date.now() - semContaDesde > 10000) { L('Authenticator: a Microsoft não reconhece a conta nesta sessão.'); return 'sem_conta'; }
      } else semContaDesde = 0;
      await page.waitForTimeout(1500);
    }
    L('Authenticator: tempo esgotado na tela de login.');
    return false;
  } catch (e) { L('Authenticator: não foi possível usar (' + e.message + ').'); return false; }
}

/* 2026-12-23: sem suporte a chave de acesso (passkey/Windows Hello) a Microsoft não abre a tela "Detecção facial, impressão
   digital, PIN ou chave de segurança" — que o servidor não consegue usar e que travava o login até esgotar o tempo — e
   segue para a lista de métodos, onde o agente escolhe o Authenticator. Vale para todos os contextos do navegador do agente. */
const SEM_PASSKEY = `(() => { try {
  const rej = () => Promise.reject(new DOMException('Not allowed', 'NotAllowedError'));
  if (navigator.credentials) { navigator.credentials.get = rej; navigator.credentials.create = rej; }
  try { delete window.PublicKeyCredential; } catch (_) {}
  try { Object.defineProperty(window, 'PublicKeyCredential', { value: undefined, configurable: true }); } catch (_) {}
} catch (_) {} })();`;
/* EXPERIMENTO 2026-12-23: desligado por padrão (PBI_SEM_PASSKEY=1 liga) para comparar a falha 'A solicitação não foi enviada' com e sem o bloqueio. */
async function semPasskey(ctx) { if (process.env.PBI_SEM_PASSKEY !== '1') return ctx; try { await ctx.addInitScript(SEM_PASSKEY); } catch (_) {} return ctx; }

module.exports = { SEM_PASSKEY, semPasskey, chaveSessao, guardarSessaoCifrada, abrirSessaoCifrada, carregarSessao, salvarSessao, resolverLogin, lerTicketRecente, saidaFallback, vigiaVivo, pedirLoginNoPC, autenticarPeloAuthenticator, autenticarComReenvio, comPrazo, fechar, vigiarRodada, aguardarRelatorio, mascarar, minutosNaFila, PEDIDO_VELHO_MIN, AUTH_ESPERA_MS };
