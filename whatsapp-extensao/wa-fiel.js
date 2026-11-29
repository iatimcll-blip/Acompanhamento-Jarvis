/* Jarvis · leitura FIEL ao WhatsApp Web (um arquivo só, usado pela extensão e pela ponte do PC).
   Roda dentro da página do WhatsApp Web e SÓ LÊ o que o próprio WhatsApp Web tem: lista de conversas (mesma ordem,
   fixadas, arquivadas, silenciadas, não lidas, prévia), contatos salvos, nomes de remetentes e menções. */
(function () {
  if (window.__jarvisFiel) return;
  const req = n => { try { return (typeof window.require === 'function' && window.require(n)) || null; } catch (_) { return null; } };
  /* o WhatsApp Web renomeou _serialized para $1 (julho/2026) */
  const sid = x => {
    if (x == null) return '';
    if (typeof x === 'string') return x;
    if (x._serialized) return x._serialized;
    if (typeof x.$1 === 'string') return x.$1;
    return x.toString && x.toString !== Object.prototype.toString ? x.toString() : '';
  };
  const colecoes = () => {
    const c = req('WAWebCollections');
    if (c && c.Chat) return c;
    const s = (window.WPP && window.WPP.whatsapp) || {};
    return { Chat: s.ChatStore, Contact: s.ContactStore, Msg: s.MsgStore };
  };
  const todos = col => { try { return col.getModelsArray(); } catch (_) { try { return col.models || []; } catch (_e) { return []; } } };
  const wid = id => { try { return req('WAWebWidFactory').createWid(id); } catch (_) { return id; } };
  const pega = (col, id) => {
    for (const f of [() => col.get(wid(id)), () => col.get(id)]) { try { const v = f(); if (v) return v; } catch (_) {} }
    return null;
  };
  const semAparelho = id => String(id || '').replace(/:\d+(?=@)/, '');
  const usuario = id => String(id || '').replace(/[:@].*$/, '');
  const comPrazo = (p, ms) => Promise.race([Promise.resolve(p), new Promise(r => setTimeout(() => r(null), ms))]);

  let _eu = null, _euEm = 0;
  function meusIds() {
    if (_eu && _eu.size && Date.now() - _euEm < 60000) return _eu;
    const s = new Set(), m = req('WAWebUserPrefsMeUser') || {};
    for (const f of [() => m.getMaybeMePnUser(), () => m.getMaybeMeLidUser(), () => m.getMaybeMeUser(), () => window.WPP.conn.getMyUserId()]) {
      try { const v = semAparelho(sid(f())); if (v) s.add(v); } catch (_) {}
    }
    _eu = s; _euEm = Date.now();
    return s;
  }
  const ehEu = id => meusIds().has(semAparelho(id));

  /* número do WhatsApp (@c.us) e identificador novo (@lid) são a mesma pessoa */
  function outrosIds(id, contato) {
    const l = [];
    try { if (contato && contato.phoneNumber) l.push(sid(contato.phoneNumber)); } catch (_) {}
    try { l.push(sid(req('WAWebApiContact').getAlternateUserWid(wid(id)))); } catch (_) {}
    if (/@lid$/.test(id)) { try { l.push(sid(req('WAWebApiContact').getPhoneNumber(wid(id)))); } catch (_) {} }
    return [...new Set(l.map(semAparelho).filter(x => x && x !== id))];
  }
  function formatarTelefone(d) {
    const n = String(d || '').replace(/\D/g, '');
    if (!n) return '';
    const br = n.match(/^55(\d{2})(\d{4,5})(\d{4})$/);
    return br ? '+55 ' + br[1] + ' ' + br[2] + '-' + br[3] : '+' + n;
  }
  const getter = (nome, c) => { try { const g = req('WAWebContactGetters'); return (g && g[nome] && g[nome](c)) || ''; } catch (_) { return ''; } };
  /* nome como o WhatsApp Web mostra: salvo na agenda; senão nome comercial verificado; senão ~nome do perfil;
     senão o telefone. O código interno (@lid) nunca aparece como se fosse número. */
  function pessoa(id) {
    id = semAparelho(sid(id));
    if (!id) return { id: '', name: '', number: '', saved: false, me: false };
    const col = colecoes();
    const c = pega(col.Contact, id);
    const alts = outrosIds(id, c);
    const modelos = [c].concat(alts.map(a => pega(col.Contact, a))).filter(Boolean);
    const campo = (prop, g) => { for (const x of modelos) { const v = x[prop] || (g ? getter(g, x) : ''); if (v) return String(v); } return ''; };
    const salvo = campo('name', 'getName');
    const verificado = campo('verifiedName', 'getVerifiedName');
    const perfil = campo('pushname', 'getPushname') || campo('notifyName');
    const pn = [id].concat(alts).find(x => /@c\.us$/.test(x));
    const numero = pn ? formatarTelefone(usuario(pn)) : '';
    const me = ehEu(id) || alts.some(ehEu);
    const nome = salvo || verificado || (perfil ? '~' + perfil : '') || numero || campo('formattedName') || 'Contato sem nome';
    return { id, name: nome, number: numero, saved: !!salvo, me };
  }

  /* ── texto das mensagens ── */
  const ICONE = { image: ['📷', 'Foto'], video: ['🎥', 'Vídeo'], ptt: ['🎤', 'Mensagem de voz'], audio: ['🎵', 'Áudio'], document: ['📄', 'Documento'], sticker: ['💟', 'Figurinha'], location: ['📍', 'Localização'], vcard: ['👤', 'Contato'], multi_vcard: ['👥', 'Contatos'], poll_creation: ['📊', 'Enquete'], revoked: ['🚫', 'Mensagem apagada'], call_log: ['📞', 'Chamada'] };
  const MIDIA = ['image', 'video', 'ptt', 'audio', 'document', 'sticker'];
  const SISTEMA = ['e2e_notification', 'notification_template', 'gp2', 'notification', 'protocol', 'ciphertext'];
  const pareceMiniatura = t => t.length > 200 && /^[A-Za-z0-9+/=]+$/.test(t);
  function comMencoes(m, texto) {
    let t = String(texto || '');
    let l = [];
    try { l = Array.from(m.mentionedJidList || []); } catch (_) {}
    for (const j of l) {
      const id = semAparelho(sid(j)); if (!id) continue;
      const p = pessoa(id);
      /* o nome fica entre marcas invisíveis: quem lê o texto (Massivos / Bdesk) sabe que é nome, não conteúdo */
      t = t.split('@' + usuario(id)).join('@\u2068' + (p.me ? 'Você' : p.name.replace(/^~/, '')) + '\u2069');
    }
    return t;
  }
  function textoDe(m) {
    const t = m.type || 'chat';
    const legenda = typeof m.caption === 'string' ? m.caption : '';
    if (t === 'revoked') return '';
    if (t === 'location') return String(m.loc || legenda || '');
    if (t === 'vcard') return String(m.vcardFormattedName || ((String(m.body || '').match(/^FN:(.*)$/m) || [])[1]) || '').trim();
    if (t === 'multi_vcard') { try { return Array.from(m.vcardList || []).map(v => v.displayName || '').filter(Boolean).join(', '); } catch (_) { return ''; } }
    if (t === 'poll_creation') {
      let op = []; try { op = Array.from(m.pollOptions || []).map(o => '○ ' + (o.name || '')); } catch (_) {}
      return [String(m.pollName || '')].concat(op).filter(Boolean).join('\n');
    }
    if (MIDIA.includes(t)) return comMencoes(m, legenda);
    const corpo = typeof m.body === 'string' ? m.body : '';
    return pareceMiniatura(corpo) ? '' : comMencoes(m, corpo);
  }
  function previa(m) {
    const i = ICONE[m.type];
    const txt = textoDe(m).split('\n')[0];
    if (!i) return txt;
    return i[0] + ' ' + (txt || (m.type === 'document' && m.filename) || i[1]);
  }

  /* ── lista de conversas ── */
  function ultimaNaMemoria(c) {
    const l = todos(c.msgs || {});
    for (let i = l.length - 1; i >= 0; i--) if (l[i] && !l[i].isNotification && !SISTEMA.includes(l[i].type)) return l[i];
    return null;
  }
  const silenciada = c => { const e = c.mute && c.mute.expiration; return e === -1 || e > Date.now() / 1000; };
  async function buscarMensagens(ids) {
    const achadas = new Map(), col = colecoes(), faltam = [];
    for (const id of ids) { let m = null; try { m = col.Msg.get(id); } catch (_) {} if (m) achadas.set(id, m); else faltam.push(id); }
    const fim = Date.now() + 10000;
    for (let i = 0; i < faltam.length && Date.now() < fim; i += 200) {
      try {
        const r = await comPrazo(col.Msg.getMessagesById(faltam.slice(i, i + 200)), 8000);
        for (const m of (r && r.messages) || []) if (m) achadas.set(sid(m.id), m);
      } catch (_) {}
    }
    return achadas;
  }
  /* ordem do WhatsApp Web: fixadas primeiro (a fixada por último em cima), depois a atividade mais recente */
  const ordem = (a, b) => (b.pinnedAt - a.pinnedAt) || (b.timestamp - a.timestamp);
  async function conversas() {
    const col = colecoes(), linhas = [];
    for (const c of todos(col.Chat)) {
      try {
        const id = sid(c.id);
        if (!/@(c|g)\.us$|@lid$/.test(id)) continue;                 // fora: status e canais
        if (c.isLocked) continue;                                     // trancadas não aparecem na lista
        if (c.groupMetadata && c.groupMetadata.isParentGroup) continue; // comunidade: aparecem só os grupos dela
        linhas.push({ c, id, m: ultimaNaMemoria(c), chave: sid(c.lastReceivedKey) });
      } catch (_) {}
    }
    const semPrevia = linhas.filter(x => !x.m && x.chave);
    if (semPrevia.length) { const r = await buscarMensagens(semPrevia.map(x => x.chave)); semPrevia.forEach(x => { x.m = r.get(x.chave) || null; }); }
    const saida = [];
    for (const { c, id, m, chave } of linhas) {
      try {
        let ult = m;
        if (chave) { let r = null; try { r = col.Msg.get(chave); } catch (_) {} if (r && !SISTEMA.includes(r.type) && (!ult || (r.t || 0) > (ult.t || 0))) ult = r; }
        if (!c.t && !ult && !c.unreadCount) continue;                 // conversa vazia: o WhatsApp Web não lista
        const grupo = /@g\.us$/.test(id);
        const p = grupo ? null : pessoa(id);
        let participantes = 0;
        try { const x = c.groupMetadata && c.groupMetadata.participants; participantes = (x && (x.length || x.getModelsArray().length)) || 0; } catch (_) {}
        let ultima = null;
        if (ult) {
          const fromMe = !!(ult.id && ult.id.fromMe);
          let remetente = '';
          if (grupo && !fromMe) { const r = pessoa(sid(ult.author) || sid(ult.id && ult.id.participant)); remetente = r.name; }
          ultima = { body: previa(ult), fromMe, timestamp: ult.t || 0, ack: typeof ult.ack === 'number' ? ult.ack : null, sender: remetente, type: ult.type || 'chat' };
        }
        saida.push({
          id, name: String(c.formattedTitle || c.name || (p && p.name) || 'Sem nome'), number: p ? p.number : '', isGroup: grupo,
          unreadCount: c.unreadCount || (c.markedUnread ? -1 : 0), timestamp: c.t || (ultima && ultima.timestamp) || 0,
          archived: !!c.archive, pinned: !!c.pin, pinnedAt: c.pin ? (Number(c.pin) || 1) : 0, muted: silenciada(c),
          participantes, lastMessage: ultima
        });
      } catch (_) {} // uma conversa com defeito não derruba a lista
    }
    return saida.sort(ordem);
  }

  /* ── contatos salvos (os mesmos de "Nova conversa") ── */
  function contatos() {
    const col = colecoes();
    const comNome = todos(col.Contact).filter(c => c && c.name && /@(c\.us|lid)$/.test(sid(c.id)));
    const frente = req('WAWebFrontendContactGetters');
    const daAgenda = c => {
      try { if (frente && frente.getIsMyContact) return !!frente.getIsMyContact(c); } catch (_) {}
      return c.isAddressBookContact === undefined ? true : !!c.isAddressBookContact;
    };
    let base = comNome.filter(daAgenda);
    if (!base.length) base = comNome;
    const porPessoa = new Map();
    for (const c of base) {
      try {
        if (c.isWAContact === false) continue;
        const id = sid(c.id), p = pessoa(id);
        if (p.me) continue;
        const ids = [id].concat(outrosIds(id, c)), chatId = ids.find(x => pega(col.Chat, x)) || '';
        const chave = p.number || id;
        const antes = porPessoa.get(chave);
        if (antes && (antes.chatId || (!chatId && !/@c\.us$/.test(id)))) continue;
        porPessoa.set(chave, { id: chatId || ids.find(x => /@c.us$/.test(x)) || id, chatId, name: p.name, number: p.number });
      } catch (_) {}
    }
    return [...porPessoa.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  }

  /* ── acerta as mensagens abertas: texto, remetente, menções e a conversa a que pertencem ── */
  async function complementar(ids) {
    const achadas = await buscarMensagens((ids || []).filter(Boolean));
    const saida = {};
    for (const [id, m] of achadas) {
      try {
        const fromMe = !!(m.id && m.id.fromMe);
        const chatId = sid(m.id && m.id.remote) || sid(fromMe ? m.to : m.from);
        const autor = sid(m.author) || sid(m.id && m.id.participant) || sid(fromMe ? '' : m.from);
        const p = fromMe ? null : pessoa(autor);
        const item = { chatId, body: textoDe(m), senderName: fromMe ? 'Você' : p.name, senderNumber: p ? p.number : '', senderSaved: fromMe || p.saved };
        if (m.quotedMsg) {
          const q = pessoa(sid(m.quotedParticipant) || sid(m.quotedMsg.author) || sid(m.quotedMsg.from));
          item.quotedSenderName = q.me ? 'Você' : q.name;
          item.quotedBody = textoDe(m.quotedMsg).slice(0, 300);
        }
        saida[id] = item;
      } catch (_) {}
    }
    return saida;
  }
  function aplicar(mensagens, extras) {
    for (const m of mensagens || []) {
      const x = m && extras && extras[m.id];
      if (!x) continue;
      m.chatId = x.chatId; m.body = x.body; m.senderName = x.senderName; m.senderNumber = x.senderNumber; m.senderSaved = x.senderSaved;
      if (m.quoted) { if (x.quotedSenderName) m.quoted.senderName = x.quotedSenderName; if (x.quotedBody) m.quoted.body = x.quotedBody; }
    }
    return mensagens;
  }

  window.__jarvisFiel = { conversas, contatos, complementar, aplicar, pessoa, ordem };
})();
