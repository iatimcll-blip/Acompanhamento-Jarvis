/* ═══ Jarvis MCLL — comandos de voz ═══
   Só escuta depois do clique no microfone (ou Alt+J) e para sozinho ao fim da frase.
   Usa os mesmos botões e permissões do painel. Não apaga, não envia e não publica nada. */
(function(){
  'use strict';
  if(!window.__novoLayout||window.__vozJarvis)return;
  const barra=document.querySelector('.navbar'),antes=barra&&barra.querySelector('.nav-right');if(!antes)return;
  const Rec=window.SpeechRecognition||window.webkitSpeechRecognition;
  const guarda=(k,v)=>{try{localStorage.setItem(k,v);}catch(_){}},le=k=>{try{return localStorage.getItem(k);}catch(_){return null;}};
  const espera=ms=>new Promise(r=>setTimeout(r,ms));
  /* true só depois de publicar o servidor com a rota 'voz' e gravar o segredo ELEVENLABS_API_KEY */
  const VOZ_XI=false;
  const NOME={air:'B2B Open',airc:'B2C Open'};

  /* ── 1. Entender a frase ── */
  function limpa(t){
    return ' '+String(t||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9 ]+/g,' ').replace(/\s+/g,' ').trim()+' ';
  }
  function normal(t){
    let s=limpa(t).replace(/ (jarvis|jarves|jarvi|jervis|javis|chaves) /,' ')
      /* o reconhecedor escreve B2B e B2C de várias formas */
      .replace(/ (b|be|bi) ?(2|dois|to|tu|two) ?(b|be|bi) /g,' b2b ').replace(/ (b|be|bi) ?(2|dois|to|tu|two) ?(c|ce|se|si|ci) /g,' b2c ')
      .replace(/ (warm|uorm|worm) up /g,' warmup ').replace(/ (whats app|uatizap|zap|zap zap) /g,' whatsapp ');
    while(/\d \d/.test(s))s=s.replace(/(\d) (\d)/g,'$1$2');
    return s;
  }
  const OUTROS={'painel executivo':'executivo','b2b open (air)':'b2b open air aberto abertos','b2c open (air)':'b2c open air aberto abertos','aportes combustivel':'aporte aportes combustivel gasolina frota','consumo colaborador':'consumo colaborador colaboradores','produtividade ofs':'produtividade ofs','calculadora pon':'calculadora pon','encerrados':'encerrado encerrados','repetidos':'repetido repetidos','sem intervencao':'sem intervencao'};
  const VAZIAS=new Set('o a os as um uma de do da dos das no na em para pra pro por favor painel tela aba abrir abre abra ir va vai ver mostrar mostra mostre entrar entra acessar quero me e com'.split(' '));
  const paineis=()=>[...document.querySelectorAll('.nl-lista .nl-item:not([hidden])')].map(b=>({b,nome:b.title,pal:new Set((limpa(b.title)+(OUTROS[b.title.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase()]||'')).trim().split(' '))}));
  function achaPainel(s){
    const p=s.trim().split(' ').filter(x=>x&&!VAZIAS.has(x));if(!p.length)return{};
    const l=paineis().map(x=>({...x,n:p.filter(w=>x.pal.has(w)).length})).filter(x=>x.n/p.length>=.5).sort((a,b)=>b.n-a.n);
    if(!l.length)return{};
    const iguais=l.filter(x=>x.n===l[0].n);
    if(iguais.length>1){const exato=iguais.filter(x=>limpa(x.nome).trim()===p.join(' '));if(exato.length===1)return{painel:exato[0]};return{duvida:iguais.slice(0,3).map(x=>x.nome)};}
    return{painel:l[0]};
  }
  /* cumprimentos: se vierem junto de um pedido ("bom dia, abrir Rede"), vale o pedido */
  const CUMPR=[['tchau',/ (tchau|ate logo|ate mais|ate amanha|ate breve|boa noite ate amanha|bom descanso) /],['obrigado',/ (muito obrigad[oa]|obrigad[oa]|valeu|agradecid[oa]|agradeco) /],['quem',/ (quem e voce|qual (e )?o seu nome|qual seu nome|se apresent[ae]|apresente se) /],['tudo-bem',/ (tudo bem|tudo bom|como vai( voce)?|como voce esta) /],['ola',/ (bom dia|boa tarde|boa noite|ola|oi|e ai|alo|hey|hei) /]];
  function separaCumprimento(s){
    let tipo='';for(const[k,re]of CUMPR)while(re.test(s)){tipo=tipo||k;s=s.replace(re,' ');}
    if(tipo&&/^( (e|com|voce|ai|entao|por hoje|pela ajuda|por tudo))* $/.test(s.replace(/ (?=\S)/g,' ').replace(/\s+/g,' ')))s=' ';
    return{tipo,s};
  }
  function entende(frase){
    const{tipo:cumpr,s}=separaCumprimento(normal(frase)),tem=r=>r.test(s),alvo=tem(/ b2c /)&&!tem(/ b2b /)?'airc':tem(/ b2b /)&&!tem(/ b2c /)?'air':'';
    if(!s.trim())return cumpr?{a:'cumprimento',tipo:cumpr}:{a:limpa(frase).trim()?'chamou':'nada'};
    if(tem(/ (cancela\w*|para|parar|pare|esquece|deixa) /)&&s.trim().split(' ').length<=3)return{a:'cancelar'};
    if(tem(/ (nao|nunca) /))return{a:'negado'};
    if(tem(/ (busca\w*|busque|procur\w+|pesquis\w+|localiz\w+|encontr\w+|ach[ae]r?) /)){
      const v=s.replace(/^.*? (busca\w*|busque|procur\w+|pesquis\w+|localiz\w+|encontr\w+|ach[ae]r?) /,' ').replace(/^( (o|a|os|as|pelo|pela|por|numero|chamados?|tickets?|protocolos?|clientes?))+ /,' ').trim();
      return v?{a:'buscar',v}:{a:'buscar-vazio'};
    }
    if(tem(/ (apag|exclu|delet|limp|remov|envi|mand|public|zer|desinstal)[a-z]* /))return{a:'proibido'};
    if(tem(/ (ajuda|comandos|o que voce faz|o que posso falar) /))return{a:'ajuda'};
    if(tem(/ (quantos|quantas|quantidade|total) /)){
      if(tem(/ (encerrad\w+|repetid\w+) /))return{a:'quantos-outro'};
      return{a:'quantos',alvo,fora:tem(/ (fora|estourad\w+|vencid\w+|atrasad\w+) /)};
    }
    if(tem(/ (atualiz\w+|atualis\w+) /)){
      const resto=achaPainel(s.replace(/ (atualiz\w+|atualis\w+|realiz\w+|faz\w*|faca|execut\w+|inici\w+|base) /g,' ').replace(/ (atualiz\w+|base) /g,' '));
      if(alvo)return{a:'atualizar',alvo};
      if(resto.painel&&!/^B2[BC] Open/.test(resto.painel.nome))return{a:'atualizar-outro',nome:resto.painel.nome};
      return{a:'atualizar',alvo:''};
    }
    const r=achaPainel(s);
    if(r.painel)return{a:'abrir',nome:r.painel.nome,b:r.painel.b};
    if(r.duvida)return{a:'duvida',nomes:r.duvida};
    return{a:'nao-entendi'};
  }

  const FALAS={
    ola:['Como posso ajudar?','Às ordens. O que deseja consultar?','Sistemas prontos. O que faremos primeiro?'],
    'tudo-bem':['Tudo em ordem por aqui. Em que posso ajudar?','Funcionando perfeitamente, obrigado por perguntar.'],
    obrigado:['Disponha.','É sempre um prazer ajudar.','Às ordens.'],
    tchau:['Até logo. Estarei por aqui.','Até a próxima. Bom descanso.'],
    quem:['Eu sou o Jarvis, assistente do painel de operações. Abro painéis, busco chamados e atualizo o B2B Open e o B2C Open.'],
    chamou:['Às ordens.','Pois não?','Estou ouvindo.']
  };
  const umaDe=k=>FALAS[k][Math.floor(Math.random()*FALAS[k].length)];
  const saudacao=()=>{const h=new Date().getHours();return h>=5&&h<12?'Bom dia.':h>=12&&h<18?'Boa tarde.':'Boa noite.';};

  /* ── 2. Executar ── */
  const ativo=()=>{const i=document.querySelector('.nl-lista .nl-item[aria-current=page]');return i&&/^B2B Open/.test(i.title)?'air':i&&/^B2C Open/.test(i.title)?'airc':'';};
  const botaoMenu=t=>paineis().find(x=>x.nome.startsWith(NOME[t]));
  async function atualizar(t){
    if(!botaoMenu(t))return diz('Você não tem acesso ao painel '+NOME[t]+'.','erro');
    if(!canAirAtualizar(t))return diz('Seu usuário não tem permissão para atualizar o '+NOME[t]+'.','erro');
    if(_airRodando)return diz('Já existe uma atualização do AIR em andamento. Aguarde terminar.','erro');
    resp.textContent='Certo. Chamando a atualização do '+NOME[t]+'…';resp.dataset.t='';await espera(30);
    if(ativo()!==t){botaoMenu(t).b.click();await espera(500);}
    if(airCtx!==(t==='airc'?'b2c':'b2b'))return diz('Não consegui abrir o painel '+NOME[t]+'. Nada foi atualizado.','erro');
    const b=[...document.querySelectorAll('#panel-air .air-atualizar-run')].find(x=>x.offsetWidth&&!x.disabled);
    if(!b)return diz('O botão Atualizar AIR não está disponível agora.','erro');
    if(!airFilasEscolhidas().length){b.click();return diz('Escolha primeiro as filas do '+NOME[t]+' na janela que abriu.','erro');}
    b.click();await espera(400);
    if(_airRodando)diz('Atualizando o '+NOME[t]+'. Aviso quando terminar.','ok');
    while(_airRodando)await espera(1000);
    const f=document.querySelector('#panel-air .air-atualizar-run');
    if(f&&f.classList.contains('air-atualizar-ok'))diz('Atualização do '+NOME[t]+' concluída.','ok',true);
    else diz('A atualização do '+NOME[t]+' terminou com problema. '+((f&&f.title)||'').replace(' Clique para tentar de novo.',''),'erro',true,'A atualização do '+NOME[t]+' terminou com problema. Veja o motivo na tela.');
  }
  function quantos(t,fora){
    const um=k=>{
      if(!canSeePanel(k))return null;
      const dup=airSoDup;airSoDup=false;
      try{const l=airCtxComo(k==='airc'?'b2c':'b2b',()=>abComContexto('air',()=>slnAbTodos().filter(c=>!abIsInactiveForCount(c))));return fora?l.filter(c=>c.statusSla==='FORA DO PRAZO').length:l.length;}
      finally{airSoDup=dup;}
    };
    const l=(t?[t]:['air','airc']).map(k=>[k,um(k)]).filter(x=>x[1]!==null);
    if(!l.length)return diz('Você não tem acesso a esses números.','erro');
    const tx=fora?'fora do prazo':'em aberto';
    diz(l.map(([k,n])=>NOME[k]+': '+(n?n+(n===1?' chamado ':' chamados ')+tx:'nenhum chamado '+tx)).join('. ')+'.','ok');
  }
  function buscar(v){
    const b=document.querySelector('.nl-busca');b.click();
    const q=document.getElementById('nl-q');if(!q||!q.offsetParent)return diz('A busca não está disponível agora.','erro');
    q.value=v;q.dispatchEvent(new Event('input',{bubbles:true}));
    fecha();fala('Mostrando os resultados.');
  }
  const EXEMPLOS=['Atualizar painel B2B Open','Abrir Encerrados','Buscar chamado 66103844','Quantos chamados fora do prazo?'];
  function executa(frase){
    if(!logado())return;
    let r;try{r=entende(frase);}catch(e){console.warn('[voz]',e);r={a:'nao-entendi'};}
    ouvi.textContent=frase?'“'+frase+'”':'';
    switch(r.a){
      case'nada':return diz('Não ouvi nada. Clique no microfone e fale de novo.','erro');
      case'cancelar':fecha();return;
      case'chamou':return diz(umaDe('chamou'),'');
      case'cumprimento':return diz((r.tipo==='ola'?saudacao()+' ':'')+umaDe(r.tipo),'');
      case'negado':return diz('Entendi um “não” na frase, então não fiz nada.','erro');
      case'proibido':return diz('Por segurança, apagar, limpar, enviar e publicar não funcionam por voz. Use o botão na tela.','erro');
      case'ajuda':return diz('Você pode dizer: '+EXEMPLOS.join('; ')+'.','ok');
      case'quantos':return quantos(r.alvo,r.fora);
      case'quantos-outro':return diz('Por voz, só informo os chamados do B2B Open e do B2C Open.','erro');
      case'buscar':return buscar(r.v);
      case'buscar-vazio':return diz('Diga o que devo buscar. Por exemplo: buscar chamado e o número.','erro');
      case'atualizar-outro':return diz('Por voz, só atualizo o B2B Open e o B2C Open. Para '+r.nome+', use o botão do painel.','erro');
      case'atualizar':{const t=r.alvo||ativo();return t?atualizar(t).catch(e=>{console.warn('[voz]',e);diz('Não consegui atualizar. Use o botão do painel.','erro');}):diz('Qual painel devo atualizar: B2B Open ou B2C Open?','erro');}
      case'abrir':r.b.click();return diz('Abrindo '+r.nome+'.','ok');
      case'duvida':return diz('Qual deles: '+r.nomes.join(' ou ')+'?','erro');
      default:return diz('Não entendi. Tente, por exemplo: '+EXEMPLOS[0]+'.','erro');
    }
  }

  /* ── 3. Tela ── */
  const logado=()=>{const l=document.getElementById('login-screen');return!!currentUser&&(!l||getComputedStyle(l).display==='none');};
  const mic=document.createElement('button');mic.type='button';mic.className='nl-mic';mic.title='Falar com o Jarvis (Alt+J)';
  mic.setAttribute('aria-label','Falar com o Jarvis');mic.setAttribute('aria-expanded','false');mic.setAttribute('aria-controls','nl-voz');
  mic.innerHTML='<i class="ti ti-microphone" aria-hidden="true"></i>';barra.insertBefore(mic,antes);
  const cx=document.createElement('div');cx.className='nl-voz';cx.id='nl-voz';cx.hidden=true;cx.setAttribute('role','dialog');cx.setAttribute('aria-label','Comandos de voz');
  cx.innerHTML='<div class="nl-voz-topo"><b>Jarvis</b><button type="button" class="nl-voz-b" data-som></button><button type="button" class="nl-voz-b" data-fecha aria-label="Fechar"><i class="ti ti-x" aria-hidden="true"></i></button></div>'
    +'<button type="button" class="nl-voz-orbe" data-mic aria-label="Falar ou parar"><i class="ti ti-microphone" aria-hidden="true"></i></button>'
    +'<div class="nl-voz-ouvi"></div><div class="nl-voz-diz" role="status" aria-live="polite"></div>'
    +'<form><input type="text" autocomplete="off" aria-label="Escrever o comando" placeholder="Ou escreva o comando"><button type="submit" class="nl-bt">Executar</button></form>'
    +'<label class="nl-voz-qual">Voz da resposta <select aria-label="Voz da resposta"></select></label>'
    +'<p class="nl-voz-nota">O navegador pode enviar a sua fala ao Google ou à Microsoft para virar texto. Não dite dados de clientes.'+(VOZ_XI?' Com uma voz ElevenLabs, o texto da resposta vai para esse serviço.':'')+'</p>';
  document.body.appendChild(cx);
  const ouvi=cx.querySelector('.nl-voz-ouvi'),resp=cx.querySelector('.nl-voz-diz'),campo=cx.querySelector('input'),som=cx.querySelector('[data-som]');
  let comSom=le('jarvis:nl:voz-som')!=='0',rec=null,ouvindo=false,vez=0;
  const mostraSom=()=>{som.innerHTML='<i class="ti ti-volume'+(comSom?'':'-off')+'" aria-hidden="true"></i>';som.title=comSom?'Desligar a resposta falada':'Ligar a resposta falada';som.setAttribute('aria-label',som.title);};mostraSom();
  let espFala=0,vezFala=0,tocando=null;
  function cala(){clearTimeout(espFala);vezFala++;if(tocando){tocando.pause();tocando=null;}try{speechSynthesis.cancel();}catch(_){}}
  /* Voz no estilo Jarvis: masculina, grave e calma. Usa só as vozes instaladas no aparelho ou no navegador. */
  const HOMEM=/antonio|daniel|donato|fabio|humberto|julio|nicolau|valerio|felipe|\bmale\b|masculin/i,escolha=cx.querySelector('.nl-voz-qual select');
  const semAcento=x=>x.normalize('NFD').replace(/[\u0300-\u036f]/g,'');
  const peso=v=>{const n=semAcento(v.name);return(HOMEM.test(n)?10:0)+(/natural/i.test(n)?5:0)+(/antonio/i.test(n)?2:0)+(v.localService?1:0);};
  const vozes=()=>(window.speechSynthesis?speechSynthesis.getVoices():[]).filter(v=>/^pt[-_]BR/i.test(v.lang)).sort((a,b)=>peso(b)-peso(a));
  /* vozes do ElevenLabs: o áudio vem do servidor do painel, que guarda a chave */
  const XI=VOZ_XI?{'xi:sergio':'Sérgio (ElevenLabs)','xi:adam':'Adam (ElevenLabs)'}:{};
  const escolhida=()=>{const n=le('jarvis:nl:voz-nome');return n&&(XI[n]||vozes().some(v=>v.name===n))?n:VOZ_XI?'xi:sergio':(vozes()[0]||{name:''}).name;};
  const vozAtual=()=>{const l=vozes(),n=escolhida();return l.find(v=>v.name===n)||l[0]||null;};
  const nomeVoz=v=>v.name.replace(/^Microsoft /,'').replace(/ (Online )?(\(Natural\) )?- .*$/,(m,on)=>on?' (natural)':'');
  function listaVozes(){
    const n=escolhida();escolha.replaceChildren(...Object.entries(XI).concat(vozes().map(v=>[v.name,nomeVoz(v)])).map(([id,tx])=>{const o=new Option(tx,id);o.selected=id===n;return o;}));
    escolha.closest('label').hidden=escolha.options.length<2;
  }
  listaVozes();try{speechSynthesis.addEventListener('voiceschanged',listaVozes);}catch(_){}
  escolha.addEventListener('change',()=>{guarda('jarvis:nl:voz-nome',escolha.value);xiPausa=0;fala('Às ordens. Esta será a minha voz.');});
  /* toque curto antes da resposta: som pronto em <audio>, porque abrir um AudioContext congela a página */
  let bip=null;
  function toque(){
    try{
      if(!bip){
        const hz=16000,n=hz*.34|0,b=new Uint8Array(44+n*2),d=new DataView(b.buffer),s=(p,x)=>[...x].forEach((c,k)=>b[p+k]=c.charCodeAt(0));
        s(0,'RIFF');d.setUint32(4,36+n*2,true);s(8,'WAVEfmt ');d.setUint32(16,16,true);d.setUint16(20,1,true);d.setUint16(22,1,true);d.setUint32(24,hz,true);d.setUint32(28,hz*2,true);d.setUint16(32,2,true);d.setUint16(34,16,true);s(36,'data');d.setUint32(40,n*2,true);
        const nota=(x,q,f)=>x<q?0:Math.sin(2*Math.PI*f*(x-q))*Math.min(1,(x-q)/.012)*Math.exp(-(x-q)*16);
        for(let k=0;k<n;k++)d.setInt16(44+k*2,(nota(k/hz,0,660)+nota(k/hz,.09,990))*1900,true);
        bip=new Audio(URL.createObjectURL(new Blob([b],{type:'audio/wav'})));
      }
      bip.currentTime=0;const p=bip.play();if(p)p.catch(()=>{});
    }catch(_){}
  }
  const paraFalar=t=>t.replace(/B2B/g,'bê dois bê').replace(/B2C/g,'bê dois cê').replace(/\bAIR\b/g,'ér');
  function falaNavegador(t){
    if(!window.speechSynthesis)return;
    const u=new SpeechSynthesisUtterance(t);u.lang='pt-BR';
    const v=vozAtual();if(v)u.voice=v;
    /* a voz natural já é calma; as outras ficam um pouco mais graves e lentas */
    const nat=!!v&&/natural/i.test(v.name),homem=!!v&&HOMEM.test(semAcento(v.name));
    u.pitch=nat?.9:homem?.8:.65;u.rate=nat?.97:.95;speechSynthesis.speak(u);
  }
  /* frases repetidas ficam guardadas no navegador e não gastam créditos de novo */
  const GUARDA='jarvis-voz-v1',MAX_GUARDA=120;let xiPausa=0;
  async function audioXi(id,t){
    const chave=location.origin+'/__voz/'+encodeURIComponent(id)+'/'+encodeURIComponent(t);
    let c=null;try{c=await caches.open(GUARDA);const r=await c.match(chave);if(r)return await r.blob();}catch(_){}
    const cab=_wTokenHeader();if(!cab||Date.now()<xiPausa)return null;
    const ab=new AbortController(),tm=setTimeout(()=>ab.abort(),6000);
    try{
      const r=await fetch(ATRIX_WORKER_URL,{method:'POST',headers:{'Content-Type':'application/json','Authorization':cab},body:JSON.stringify({action:'voz',voz:id.slice(3),texto:t}),signal:ab.signal});
      if(!r.ok||!/^audio\//.test(r.headers.get('Content-Type')||'')){xiPausa=Date.now()+(r.status===429?60e3:600e3);return null;}
      const b=await r.blob();if(!b.size)return null;
      if(c)try{await c.put(chave,new Response(b,{headers:{'Content-Type':'audio/mpeg'}}));const ks=await c.keys();for(const x of ks.slice(0,Math.max(0,ks.length-MAX_GUARDA)))await c.delete(x);}catch(_){}
      return b;
    }catch(_){xiPausa=Date.now()+60e3;return null;}finally{clearTimeout(tm);}
  }
  function fala(t,tipo){
    if(!comSom)return;cala();toque();
    const minha=++vezFala,id=escolhida(),tx=(tipo==='ok'?'Pois não. ':'')+paraFalar(t);
    if(!XI[id]){espFala=setTimeout(()=>falaNavegador(tx),260);return;}
    Promise.all([audioXi(id,tx),espera(260)]).then(async([b])=>{
      if(minha!==vezFala)return;if(!b)return falaNavegador(tx);
      const url=URL.createObjectURL(b),a=new Audio(url);tocando=a;a.onended=()=>URL.revokeObjectURL(url);
      try{await a.play();}catch(e){URL.revokeObjectURL(url);if(minha===vezFala)falaNavegador(tx);}
    });
  }
  function diz(t,tipo,aviso,falado){
    if(aviso&&cx.hidden){if(typeof _ghToast==='function')_ghToast('Jarvis: '+t,tipo==='erro'?'#ea580c':'var(--green-dk)',8000);}
    resp.textContent=t;resp.dataset.t=tipo||'';if(!ouvindo)fala(falado||t,aviso?'':tipo);
  }
  function abre(){cx.hidden=false;mic.setAttribute('aria-expanded','true');}
  function fecha(){para();cx.hidden=true;mic.setAttribute('aria-expanded','false');}
  function para(){vez++;if(rec){try{rec.abort();}catch(_){}rec=null;}estado(false);}
  function estado(o){ouvindo=o;cx.classList.toggle('ouvindo',o);mic.classList.toggle('ouvindo',o);}
  const FALHAS={'not-allowed':'O microfone está bloqueado. Libere no cadeado ao lado do endereço do site.','service-not-allowed':'Este navegador bloqueou o reconhecimento de fala. Escreva o comando abaixo.','audio-capture':'Nenhum microfone encontrado neste aparelho.','no-speech':'Não ouvi nada. Clique no microfone e fale de novo.','network':'O serviço de voz do navegador não respondeu. Pode ser a rede da empresa. Escreva o comando abaixo.','language-not-supported':'Este navegador não reconhece português. Escreva o comando abaixo.'};
  function escuta(){
    if(!logado())return;
    abre();cala();para();ouvi.textContent='';
    if(!Rec){resp.textContent='Este navegador não reconhece fala. Use o Chrome ou o Edge, ou escreva o comando.';resp.dataset.t='erro';campo.focus();return;}
    const minha=++vez;let texto='',falhou=false;
    rec=new Rec();rec.lang='pt-BR';rec.interimResults=true;rec.continuous=false;rec.maxAlternatives=1;
    rec.onresult=e=>{if(minha!==vez)return;texto=[...e.results].map(r=>r[0].transcript).join(' ').trim();ouvi.textContent='“'+texto+'”';};
    rec.onerror=e=>{if(minha!==vez||e.error==='aborted')return;falhou=true;estado(false);diz(FALHAS[e.error]||'Não consegui ouvir agora. Escreva o comando abaixo.','erro');};
    rec.onend=()=>{if(minha!==vez)return;rec=null;estado(false);if(!falhou)executa(texto);};
    estado(true);resp.textContent='Ouvindo… fale o comando.';resp.dataset.t='';
    try{rec.start();}catch(_){rec=null;estado(false);diz(FALHAS.network,'erro');}
  }
  const alterna=()=>{if(ouvindo&&rec){try{rec.stop();}catch(_){}}else escuta();};
  mic.addEventListener('click',alterna);
  cx.querySelector('[data-mic]').addEventListener('click',alterna);
  cx.querySelector('[data-fecha]').addEventListener('click',()=>{cala();fecha();mic.focus();});
  som.addEventListener('click',()=>{comSom=!comSom;guarda('jarvis:nl:voz-som',comSom?'1':'0');if(!comSom)cala();mostraSom();});
  cx.querySelector('form').addEventListener('submit',e=>{e.preventDefault();const v=campo.value.trim();if(!v)return;para();campo.value='';executa(v);});
  document.addEventListener('keydown',e=>{
    if(e.altKey&&!e.ctrlKey&&!e.metaKey&&!e.shiftKey&&e.key.toLowerCase()==='j'){e.preventDefault();alterna();}
    else if(e.key==='Escape'&&!cx.hidden){cala();fecha();}
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&ouvindo)para();});
  const entrar=window.hideLogin;
  if(typeof entrar==='function')window.hideLogin=function(){
    const x=entrar.apply(this,arguments);
    try{const hoje=new Date().toDateString();if(navigator.userActivation&&navigator.userActivation.isActive&&le('jarvis:nl:voz-dia')!==hoje){guarda('jarvis:nl:voz-dia',hoje);setTimeout(()=>{if(logado())fala(saudacao()+' Painel Jarvis à disposição.');},900);}}catch(_){}
    return x;
  };
  window.__vozJarvis={entende,executa};
})();
