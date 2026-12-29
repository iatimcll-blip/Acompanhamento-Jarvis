/* ═══ Jarvis MCLL — novo layout ═══
   Camada sobre o painel atual: usa os mesmos botões, permissões, dados e funções.
   Não grava bases, não sincroniza e não envia nada.
   Para abrir no layout antigo: acrescente ?layout=antigo ao endereço. */
(function(){
  'use strict';
  if(window.__novoLayout||new URLSearchParams(location.search).get('layout')==='antigo')return;
  const $=id=>document.getElementById(id);
  const menuAntigo=$('jmenu'),shell=document.querySelector('.atrix-shell'),barra=document.querySelector('.navbar');
  if(!menuAntigo||!shell||!barra)return;
  window.__novoLayout=true;

  const cria=(tag,cls,html)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(html!=null)e.innerHTML=html;return e;};
  const esc=v=>String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const int=v=>Math.round(Number(v)||0).toLocaleString('pt-BR');
  const pct=v=>(Number(v)||0).toLocaleString('pt-BR',{minimumFractionDigits:1,maximumFractionDigits:1})+'%';
  const horas=h=>int(h)+' h';
  const guarda=(k,v)=>{try{localStorage.setItem(k,v);}catch(_){/* armazenamento cheio: só não lembra a preferência */}};
  const le=k=>{try{return localStorage.getItem(k);}catch(_){return null;}};
  const tenta=(fn,padrao)=>{try{return fn();}catch(e){console.warn('[novo layout]',e);return padrao;}};

  document.body.classList.add('nl','e-exec');
  /* o visual holográfico é o modo escuro e abre por padrão; o botão de tema troca para o claro */
  if(document.body.dataset.theme!=='dark'){document.body.dataset.theme='dark';const ic=$('ti-icon');if(ic)ic.className='ti ti-sun';}
  if(le('jarvis:nl:mini')==='1')document.body.classList.add('nl-mini');

  /* ── 1. Menu lateral: espelha os botões .ntab (contador, permissão e aviso) ── */
  const GRUPOS=[
    ['Visão geral',['dash','exec']],
    ['Atendimento agora',['air','airc','abertos-ofs','wpp']],
    ['Histórico B2B',['ab','enc','si','pref','rep','ativacoes','swap','eve']],
    ['Rede',['rede','ftth','pop','warmap','pon']],
    ['Qualidade',['fca','redir-sem','max','b2c']],
    ['Equipe e frota',['ofs','consumo-colab','aportes']],
    ['Outros',['academico','ampli']]
  ];
  const NOMES={'dash':'Dashboard','enc':'Encerrados','si':'Sem intervenção','pref':'Prefeitura','rep':'Repetidos','ofs':'Produtividade OFS','redir-sem':'Redir semanal','air':'B2B Open (AIR)','airc':'B2C Open (AIR)'};
  const lado=cria('aside','nl-lado');lado.id='nl-lado';
  lado.appendChild(cria('div','nl-marca','<img src="JAVIS_transparente.png" alt=""><span>Jarvis MCLL</span>'));
  const lista=cria('nav','nl-lista');lista.setAttribute('aria-label','Painéis');lado.appendChild(lista);
  const itens=[];
  const usados=new Set();
  const monta=(nome,ids)=>{
    const g=cria('div','nl-grupo');g.appendChild(cria('div','nl-grupo-nome',esc(nome)));
    ids.forEach(id=>{
      const origem=$('ntab-'+id);if(!origem)return;
      usados.add(origem);
      const rotulo=NOMES[id]||(origem.querySelector('.ntab-label')||origem).textContent.trim();
      const icone=origem.querySelector('i');
      const b=cria('button','nl-item','<i class="'+esc(icone?icone.className:'ti ti-point')+'" aria-hidden="true"></i><span class="nl-item-nome">'+esc(rotulo)+'</span><span class="nl-num"></span>');
      b.type='button';b.title=rotulo;
      b.addEventListener('click',()=>{fechaGaveta();origem.click();});
      g.appendChild(b);itens.push({b,origem,rotulo,g});
    });
    lista.appendChild(g);
  };
  GRUPOS.forEach(([n,ids])=>monta(n,ids));
  /* aba criada no futuro e ainda não listada acima não some do menu */
  const novas=[...menuAntigo.querySelectorAll('.ntab')].filter(b=>!usados.has(b)&&b.id).map(b=>b.id.replace(/^ntab-/,''));
  if(novas.length)monta('Mais painéis',novas);

  const recolher=cria('div','nl-recolher');
  const btRec=cria('button','nl-item','<i class="ti ti-layout-sidebar-left-collapse" aria-hidden="true"></i><span class="nl-item-nome">Recolher menu</span>');
  btRec.type='button';btRec.title='Recolher ou abrir o menu';btRec.setAttribute('aria-label','Recolher ou abrir o menu');
  btRec.addEventListener('click',()=>{const m=document.body.classList.toggle('nl-mini');guarda('jarvis:nl:mini',m?'1':'0');setTimeout(()=>window.dispatchEvent(new Event('resize')),30);});
  recolher.appendChild(btRec);lado.appendChild(recolher);
  shell.insertBefore(lado,shell.firstChild);
  const sombra=cria('div','nl-sombra');document.body.appendChild(sombra);
  function fechaGaveta(){document.body.classList.remove('nl-aberto');abre.setAttribute('aria-expanded','false');}
  sombra.addEventListener('click',()=>fechaGaveta());

  /* ── 2. Barra superior ── */
  const abre=cria('button','nl-abre','<i class="ti ti-menu-2" aria-hidden="true"></i>');abre.type='button';
  abre.setAttribute('aria-label','Abrir menu');abre.setAttribute('aria-controls','nl-lado');abre.setAttribute('aria-expanded','false');
  abre.addEventListener('click',()=>{document.body.classList.add('nl-aberto');abre.setAttribute('aria-expanded','true');const a=lista.querySelector('[aria-current=page]')||lista.querySelector('.nl-item:not([hidden])');if(a)a.focus();});
  const titulo=cria('div','nl-titulo');
  const busca=cria('button','nl-busca','<i class="ti ti-search" aria-hidden="true"></i><span>Buscar painel, ticket ou cliente</span><kbd>Ctrl K</kbd>');
  busca.type='button';busca.setAttribute('aria-label','Buscar painel, ticket ou cliente');
  barra.insertBefore(titulo,barra.firstChild);barra.insertBefore(abre,titulo);
  const direita=barra.querySelector('.nav-right');
  barra.insertBefore(busca,direita);

  /* ações pouco usadas vão para um menu com nome escrito (os botões são os originais) */
  const caixa=cria('div','nl-mais-cx');
  const btMais=cria('button','nav-btn','<i class="ti ti-dots" aria-hidden="true"></i>');btMais.type='button';btMais.title='Mais ações';
  btMais.setAttribute('aria-label','Mais ações');btMais.setAttribute('aria-expanded','false');
  const mais=cria('div','nl-mais');mais.id='nl-mais';btMais.setAttribute('aria-controls','nl-mais');
  caixa.append(btMais,mais);
  const curto=[[/^Gerar Relat/i,'Gerar relatório'],[/^Usu/i,'Usuários'],[/^Configurar sincr/i,'Configurar sincronização'],[/^Instalar agente/i,'Instalar agente AIR neste PC'],[/^Sincronizar bases/i,'Sincronizar bases agora'],[/^Sair/i,'Sair']];
  const mover=[...direita.children].filter(e=>(e.classList.contains('nav-btn')&&!/toggleTheme|openCentral/.test(e.getAttribute('onclick')||''))||e.classList.contains('nav-zoom'));
  const ordem=e=>/^clear-/.test(e.id)?1:e.classList.contains('nav-zoom')?2:/logout/.test(e.getAttribute('onclick')||'')?3:0;
  mover.sort((a,b)=>ordem(a)-ordem(b)).forEach(e=>{
    if(e.classList.contains('nav-btn')){const t=e.title||'';const c=curto.find(x=>x[0].test(t));e.appendChild(cria('span','',esc(c?c[1]:t)));}
    mais.appendChild(e);
  });
  direita.insertBefore(caixa,$('avatar-label'));
  const fechaMais=()=>{mais.classList.remove('aberto');btMais.setAttribute('aria-expanded','false');};
  btMais.addEventListener('click',()=>{const a=mais.classList.toggle('aberto');btMais.setAttribute('aria-expanded',String(a));});
  mais.addEventListener('click',e=>{if(!e.target.closest('.nav-zoom'))fechaMais();});
  document.addEventListener('pointerdown',e=>{if(!caixa.contains(e.target))fechaMais();},true);
  /* botões que eram <div>: passam a funcionar com teclado e leitor de tela */
  barra.querySelectorAll('.nav-btn').forEach(e=>{
    if(!e.getAttribute('aria-label')&&e.title)e.setAttribute('aria-label',e.title);
    if(e.tagName==='DIV'){e.tabIndex=0;e.setAttribute('role','button');e.addEventListener('keydown',k=>{if(k.key==='Enter'||k.key===' '){k.preventDefault();e.click();}});}
  });

  function sincronizaMenu(){
    let atual='';
    itens.forEach(({b,origem,rotulo})=>{
      const some=getComputedStyle(origem).display==='none';
      if(b.hidden!==some)b.hidden=some;
      const ativo=origem.classList.contains('active');
      if(ativo){b.setAttribute('aria-current','page');atual=rotulo;}else b.removeAttribute('aria-current');
      const c=origem.querySelector('.ntab-badge,.nbadge');
      const n=c&&c.style.display!=='none'?c.textContent.trim():'';
      const alvo=b.querySelector('.nl-num'),txt=n&&n!=='0'?n:'';
      if(alvo.textContent!==txt)alvo.textContent=txt;
      b.classList.toggle('nl-vm',origem.classList.contains('wpp-nav-vm'));
      b.classList.toggle('nl-am',origem.classList.contains('wpp-nav-am'));
    });
    lista.querySelectorAll('.nl-grupo').forEach(g=>{g.hidden=!g.querySelector('.nl-item:not([hidden])');});
    if(atual)titulo.textContent=atual;
  }
  let agendado=0;
  const agenda=()=>{if(!agendado)agendado=requestAnimationFrame(()=>{agendado=0;sincronizaMenu();});};
  new MutationObserver(agenda).observe(menuAntigo,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','style']});
  new MutationObserver(agenda).observe(document.body,{attributes:true,attributeFilter:['class']});
  sincronizaMenu();

  /* ── 3. Dados (somente leitura, com as mesmas funções e permissões do painel) ── */
  const pode=tab=>tenta(()=>canSeePanel(tab),false);
  const airAtivos=ctx=>tenta(()=>{
    const dup=airSoDup;airSoDup=false; /* mesma contagem do número do menu */
    try{return airCtxComo(ctx,()=>abComContexto('air',()=>slnAbTodos().filter(c=>!abIsInactiveForCount(c))));}
    finally{airSoDup=dup;}
  },[]);
  const encerrados=()=>tenta(()=>slnEnc(),[]);
  function abrirChamado(tab,campo,texto){
    switchTab(tab);
    setTimeout(()=>{const el=$(campo);if(el){el.value=texto;el.dispatchEvent(new Event('input',{bubbles:true}));const s=el.closest('.tsec');if(s)s.scrollIntoView({block:'start'});}},120);
  }

  /* ── 4. Dashboard ── */
  let janela=Number(le('jarvis:nl:janela'));if(![4,12,0].includes(janela)||le('jarvis:nl:janela')===null)janela=12;
  const semNum=s=>{const m=String(s||'').match(/(\d{4})\D+(\d{1,2})/);return m?Number(m[1])*100+Number(m[2]):0;};
  const dash=cria('div');dash.id='nl-dash';
  const painel=$('panel-dashboard');if(painel)painel.insertBefore(dash,painel.firstChild);

  function grafico(sem,tipo,meta){
    const L=720,A=tipo==='barra'?190:150,e=34,d=8,t=20,b=24,w=(L-e-d)/sem.length;
    const max=tipo==='barra'?Math.max(1,...sem.map(s=>s.n)):100;
    const passo=tipo==='barra'?Math.max(1,Math.ceil(max/3/10)*10):50,topo=tipo==='barra'?Math.max(passo,Math.ceil(max/passo)*passo):100;
    const y=v=>t+(A-t-b)*(1-v/topo);
    let s='';
    for(let v=0;v<=topo;v+=passo)s+='<line class="nl-grade" x1="'+e+'" x2="'+(L-d)+'" y1="'+y(v)+'" y2="'+y(v)+'"/><text x="'+(e-6)+'" y="'+(y(v)+4)+'" text-anchor="end">'+v+(tipo==='linha'?'%':'')+'</text>';
    if(tipo==='linha')s+='<line class="nl-meta" x1="'+e+'" x2="'+(L-d)+'" y1="'+y(meta)+'" y2="'+y(meta)+'"/><text x="'+(L-d)+'" y="'+(y(meta)-6)+'" text-anchor="end">meta '+esc(String(meta).replace('.',','))+'%</text>';
    const x=i=>e+w*i+w/2,pula=Math.ceil(sem.length/12);
    if(tipo==='linha')s+='<path class="nl-linha" d="'+sem.map((p,i)=>(i?'L':'M')+x(i).toFixed(1)+' '+y(p.p).toFixed(1)).join('')+'"/>';
    const imax=sem.reduce((m,p,i)=>p.n>sem[m].n?i:m,0),ult=sem.length-1;
    sem.forEach((p,i)=>{
      const v=tipo==='barra'?p.n:p.p,larg=Math.min(28,Math.max(2,w-(w>8?4:1)));
      const dica=p.s+(p.parcial?' (em andamento)':'')+'|'+int(p.n)+' encerrados|'+pct(p.p)+' no prazo';
      s+='<g tabindex="0" role="img" aria-label="'+esc(dica.replace(/\|/g,', '))+'" data-dica="'+esc(dica)+'" data-x="'+(x(i)/L*100)+'" data-y="'+(y(v)/A*100)+'"><rect class="nl-alvo" x="'+(e+w*i)+'" y="'+t+'" width="'+w+'" height="'+(A-t-b)+'"/>';
      if(tipo==='barra'){const h=Math.max(0,y(0)-y(v)),r=Math.min(4,h,larg/2),x0=x(i)-larg/2,y0=y(v);
        s+='<path class="nl-barra'+(p.parcial?' parcial':'')+'" d="M'+x0+' '+y(0)+'V'+(y0+r)+'q0 '+(-r)+' '+r+' '+(-r)+'h'+(larg-2*r)+'q'+r+' 0 '+r+' '+r+'V'+y(0)+'z"/>';
      }else if(sem.length<=16||i===ult)s+='<circle class="nl-ponto" cx="'+x(i)+'" cy="'+y(v)+'" r="4.5"/>';
      if((tipo==='barra'&&(i===imax||i===ult))||(tipo==='linha'&&i===ult))s+='<text class="nl-v" x="'+x(i)+'" y="'+(y(v)-8)+'" text-anchor="middle">'+(tipo==='barra'?int(v):pct(v))+'</text>';
      s+='</g>';
      if((ult-i)%pula===0)s+='<text x="'+x(i)+'" y="'+(A-6)+'" text-anchor="middle">'+esc(p.s.replace(/^\d{4}\D*/,'S'))+'</text>';
    });
    return'<div class="nl-graf"><svg viewBox="0 0 '+L+' '+A+'">'+s+'</svg><div class="nl-dica" hidden></div></div>';
  }

  function desenhaDash(){
    if(!painel||!painel.classList.contains('active'))return;
    const metaP=tenta(()=>ENC_META_PRAZO,85),metaO=tenta(()=>ENC_META_OUTLIER,4.9);
    const todos=encerrados(),mapa=new Map();
    todos.forEach(d=>{if(semNum(d.semana)){if(!mapa.has(d.semana))mapa.set(d.semana,[]);mapa.get(d.semana).push(d);}});
    let chaves=[...mapa.keys()].sort((a,b)=>semNum(a)-semNum(b));if(janela)chaves=chaves.slice(-janela);
    const dentro=new Set(chaves),enc=janela?todos.filter(d=>dentro.has(d.semana)):todos;
    const hojeSem=tenta(()=>calcSemana(new Date()),'');
    const sem=chaves.map(s=>{const l=mapa.get(s),k=l.filter(d=>d.dentro8h).length;return{s,n:l.length,p:k/l.length*100,parcial:s===hojeSem};});
    const st=tenta(()=>encRuleStats(enc),{total:0,pPrazo:0,pOut:0});
    const tempos=enc.map(d=>d.tempoTotal).filter(v=>v>0),media=tempos.length?tempos.reduce((a,b)=>a+b,0)/tempos.length:0;
    const b2b=pode('air')?airAtivos('b2b'):[],b2c=pode('airc')?airAtivos('b2c'):[];
    const fora=l=>l.filter(c=>c.statusSla==='FORA DO PRAZO');
    const rep=pode('repetidos')?tenta(()=>buildRepMap(repScope()).length,0):0;
    const kpi=(tab,nome,valor,sub,cls)=>pode(tab)?'<button type="button" class="nl-kpi" data-tab="'+tab+'"><span>'+nome+'</span><strong'+(cls?' class="'+cls+'"':'')+'>'+valor+'</strong><span>'+sub+'</span></button>':'';
    const subFora=l=>l.length?int(fora(l).length)+' fora do prazo':'nenhum em aberto';
    const criticos=[...fora(b2b).map(c=>[c,'air','B2B']),...fora(b2c).map(c=>[c,'airc','B2C'])].sort((a,b)=>(b[0].slaH||0)-(a[0].slaH||0)).slice(0,6);
    const clusters=tenta(()=>CLUSTER_ORDER,[]).map(c=>{const l=enc.filter(d=>d.cluster===c);return{c,l,s:l.length?encRuleStats(l):null,t:l.length?l.reduce((a,d)=>a+(d.tempoTotal||0),0)/l.length:0};}).filter(x=>x.s).sort((a,b)=>a.s.pPrazo-b.s.pPrazo);
    const periodo=janela?'últimas '+janela+' semanas com dados':'todo o histórico';
    dash.innerHTML=
      '<div class="nl-topo"><div class="nl-seg" role="group" aria-label="Período dos encerrados">'+[[4,'4 semanas'],[12,'12 semanas'],[0,'Tudo']].map(([v,n])=>'<button type="button" data-janela="'+v+'" aria-pressed="'+(v===janela)+'">'+n+'</button>').join('')+'</div><button type="button" class="nl-bt" data-central><i class="ti ti-database" aria-hidden="true"></i>Central de Dados</button></div>'
      +'<div class="nl-kpis">'
      +kpi('air','B2B em aberto',int(b2b.length),subFora(b2b))
      +kpi('airc','B2C em aberto',int(b2c.length),subFora(b2c))
      +kpi('encerrados','B2B encerrados',int(enc.length),periodo)
      +kpi('encerrados','No prazo (até 8 h)',st.total?pct(st.pPrazo):'—','meta '+String(metaP).replace('.',',')+'%',st.total?(st.pPrazo>=metaP?'nl-bom':'nl-ruim'):'')
      +kpi('encerrados','Tempo médio',media?horas(media):'—','por chamado encerrado')
      +kpi('repetidos','Clientes repetidos',int(rep),'filtro do painel Repetidos')
      +'</div>'
      +'<div class="nl-2"><section class="nl-bloco"><h2>Encerrados por semana</h2><p>B2B, '+periodo+'. A semana em andamento aparece mais clara.</p>'
      +(sem.length?grafico(sem,'barra')+'<div class="nl-sub">Percentual no prazo</div>'+grafico(sem,'linha',metaP):'<div class="nl-vazio">Carregue a base de encerrados na Central de Dados.</div>')
      +'</section><section class="nl-bloco"><h2>Chamados que passaram do prazo</h2><p>Os mais antigos em aberto no AIR. Clique para abrir.</p><div class="nl-fila">'
      +(criticos.length?criticos.map(([c,tab,tp])=>'<button type="button" class="nl-ch" data-ch="'+esc(c.id)+'" data-tab="'+tab+'"><b>'+esc(c.cliente||c.id)+'</b><strong>'+horas(c.slaH)+'</strong><small>'+esc([tp,c.id,c.mop,c.cidade].filter(Boolean).join(' · '))+'</small></button>').join(''):'<div class="nl-vazio">Nenhum chamado fora do prazo.</div>')
      +'</div></section></div>'
      +(clusters.length?'<section class="nl-bloco"><h2>Desempenho por cluster</h2><p>Do pior para o melhor. O traço vertical marca a meta de '+esc(String(metaP).replace('.',','))+'%.</p><div class="nl-rol"><table class="nl-tab"><thead><tr><th>Cluster</th><th style="width:38%">No prazo</th><th class="n"></th><th class="n">Acima de 12 h (máx. '+esc(String(metaO).replace('.',','))+'%)</th><th class="n">Tempo médio</th><th class="n">Chamados</th></tr></thead><tbody>'
        +clusters.map(x=>'<tr><td><b>'+esc(x.c)+'</b></td><td><div class="nl-trilho"><i style="width:'+Math.min(100,x.s.pPrazo)+'%"></i><b style="left:'+Math.min(100,metaP)+'%"></b></div></td><td class="n">'+pct(x.s.pPrazo)+'</td><td class="n">'+pct(x.s.pOut)+'</td><td class="n">'+horas(x.t)+'</td><td class="n">'+int(x.l.length)+'</td></tr>').join('')
        +'</tbody></table></div></section>':'');
    const re=[...dash.querySelectorAll('.nl-kpi')].find(b=>/^No prazo/.test(b.textContent));
    if(re){re.classList.add('nl-reator');re.style.setProperty('--p',Math.min(100,st.pPrazo||0));re.style.setProperty('--m',metaP);}
  }
  dash.addEventListener('click',e=>{
    const j=e.target.closest('[data-janela]'),c=e.target.closest('[data-ch]'),t=e.target.closest('[data-tab]');
    if(j){janela=Number(j.dataset.janela);guarda('jarvis:nl:janela',String(janela));desenhaDash();const n=dash.querySelector('[data-janela="'+janela+'"]');if(n)n.focus();}
    else if(c)abrirChamado(c.dataset.tab,'f-srch-air',c.dataset.ch);
    else if(t)switchTab(t.dataset.tab);
    else if(e.target.closest('[data-central]'))openCentral();
  });
  const mostraDica=e=>{
    const g=e.target.closest&&e.target.closest('g[data-dica]');
    dash.querySelectorAll('.nl-dica').forEach(d=>{d.hidden=true;});
    if(!g)return;
    const d=g.closest('.nl-graf').querySelector('.nl-dica');
    d.innerHTML=g.dataset.dica.split('|').map(esc).join('<br>');
    d.style.left=Math.max(10,Math.min(90,g.dataset.x))+'%';d.style.top='calc('+g.dataset.y+'% - 22px)';d.hidden=false;
  };
  dash.addEventListener('pointerover',mostraDica);dash.addEventListener('focusin',mostraDica);
  dash.addEventListener('pointerleave',()=>dash.querySelectorAll('.nl-dica').forEach(d=>{d.hidden=true;}));

  if(typeof window.renderExecutiveDashboard==='function'){
    const original=window.renderExecutiveDashboard;
    window.renderExecutiveDashboard=function(){const r=original.apply(this,arguments);tenta(desenhaDash);return r;};
  }

  /* ── 5. Encerrados: a tabela entra por partes (filtros, totais e exportação usam a lista inteira) ── */
  if(typeof window.renderTEnc==='function'&&typeof window.gFEnc==='function'){
    const LOTE=100,desenha=window.renderTEnc;let limite=LOTE,totalAntes=-1;
    window.renderTEnc=function(){
      const filtra=window.gFEnc,tudo=filtra();
      if(tudo.length!==totalAntes){limite=LOTE;totalAntes=tudo.length;}
      window.gFEnc=()=>tudo.slice(0,limite);
      try{desenha.apply(this,arguments);}finally{window.gFEnc=filtra;}
      tenta(()=>encContContador()); /* recoloca a contagem completa */
      const corpo=$('tb-enc'),cx=corpo&&(corpo.closest('.tw')||corpo.closest('table'));if(!cx)return;
      let pe=$('nl-enc-mais');
      if(!pe){pe=cria('div','nl-tabmais');pe.id='nl-enc-mais';cx.after(pe);pe.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;limite=b.dataset.tudo?Infinity:limite+LOTE;window.renderTEnc();});}
      const vis=Math.min(limite,tudo.length);
      pe.style.display=vis<tudo.length?'':'none';
      pe.innerHTML='Mostrando '+int(vis)+' de '+int(tudo.length)+'<button type="button" class="nl-bt">Mostrar mais '+int(Math.min(LOTE,tudo.length-vis))+'</button><button type="button" class="nl-bt" data-tudo="1">Mostrar todos</button>';
    };
  }


  /* ── 6. FTTH: mesmo cálculo de ligação, comparando só elementos vizinhos ──
     O original compara cada ponto com cada trecho de cada cabo e trava a página com muitos KMZ. */
  if(typeof window.ftthCalcLig==='function'){
    const cel=(a,b)=>a+'|'+b;
    window.ftthCalcLig=function(vis){
      const ligados=new Set();ftthLigSet=ligados;ftthLigRaizes=0;
      const adj=new Map();
      const add=(a,b,w)=>{if(a===b)return;if(!adj.has(a))adj.set(a,new Map());if(!adj.has(b))adj.set(b,new Map());adj.get(a).set(b,w);adj.get(b).set(a,w);};
      const pts=[],lines=[];
      (vis||[]).forEach((x,ci)=>x.feats.forEach((f,fi)=>{
        if(f.tipo==='Ponto')pts.push({id:ci+':P'+fi,nome:f.nome,c:f.coords,cidade:x.cidade});
        else if(f.tipo==='Linha'&&f.coords.length>1)lines.push({id:ci+':L'+fi,c:f.coords});
      }));
      const G=0.002,grade=new Map();
      pts.forEach((P,i)=>{const k=cel(Math.floor(P.c[0]/G),Math.floor(P.c[1]/G));if(!grade.has(k))grade.set(k,[]);grade.get(k).push(i);});
      const ext=[];
      lines.forEach(L=>{
        const V=L.c,o=V[0],cs=Math.cos(o[0]*Math.PI/180)*111320;
        const X=V.map(q=>(q[1]-o[1])*cs),Y=V.map(q=>(q[0]-o[0])*110574);
        const cum=[0];for(let i=1;i<V.length;i++)cum.push(cum[i-1]+ftthDistM(V[i-1],V[i]));
        const fa=FTTH_TOL_LIG/110574*1.001+1e-9,fo=FTTH_TOL_LIG/cs*1.001+1e-9,cand=new Set();
        for(let i=0;i<V.length-1;i++){
          const a0=Math.floor((Math.min(V[i][0],V[i+1][0])-fa)/G),a1=Math.floor((Math.max(V[i][0],V[i+1][0])+fa)/G);
          const b0=Math.floor((Math.min(V[i][1],V[i+1][1])-fo)/G),b1=Math.floor((Math.max(V[i][1],V[i+1][1])+fo)/G);
          if((a1-a0+1)*(b1-b0+1)>grade.size){pts.forEach((_,n)=>cand.add(n));break;}
          for(let a=a0;a<=a1;a++)for(let b=b0;b<=b1;b++){const l=grade.get(cel(a,b));if(l)l.forEach(n=>cand.add(n));}
        }
        const att=[];
        [...cand].sort((a,b)=>a-b).forEach(n=>{
          const P=pts[n],px=(P.c[1]-o[1])*cs,py=(P.c[0]-o[0])*110574;let best=Infinity,pos=0;
          for(let i=0;i<V.length-1;i++){
            const dx=X[i+1]-X[i],dy=Y[i+1]-Y[i],L2=dx*dx+dy*dy;
            let t=L2?((px-X[i])*dx+(py-Y[i])*dy)/L2:0;t=Math.max(0,Math.min(1,t));
            const d=Math.hypot(X[i]+t*dx-px,Y[i]+t*dy-py);
            if(d<best){best=d;pos=cum[i]+t*(cum[i+1]-cum[i]);}
          }
          if(best<=FTTH_TOL_LIG)att.push({id:P.id,pos});
        });
        att.sort((u,v)=>u.pos-v.pos);
        const total=cum[cum.length-1],A=L.id+':A',B=L.id+':B';
        let prev=A,pp=0;att.forEach(u=>{add(prev,u.id,Math.max(0,u.pos-pp));prev=u.id;pp=u.pos;});add(prev,B,Math.max(0,total-pp));
        ext.push({id:A,c:V[0]},{id:B,c:V[V.length-1]});
      });
      const cosMin=ext.reduce((m,e)=>Math.min(m,Math.cos(e.c[0]*Math.PI/180)),1);
      const ga=FTTH_TOL_NO/110000+1e-9,go=ga/Math.max(.05,cosMin),pontas=new Map();
      ext.forEach((e,i)=>{e.a=Math.floor(e.c[0]/ga);e.b=Math.floor(e.c[1]/go);const k=cel(e.a,e.b);if(!pontas.has(k))pontas.set(k,[]);pontas.get(k).push(i);});
      ext.forEach((e,i)=>{
        const viz=[];for(let a=-1;a<=1;a++)for(let b=-1;b<=1;b++){const l=pontas.get(cel(e.a+a,e.b+b));if(l)l.forEach(j=>{if(j>i)viz.push(j);});}
        viz.sort((a,b)=>a-b).forEach(j=>{const d=ftthDistM(e.c,ext[j].c);if(d<=FTTH_TOL_NO)add(e.id,ext[j].id,d);});
      });
      const raizes=pts.filter(P=>/^POP/i.test(P.nome)&&!ftthEhCto(P.nome)&&!ftthEhCeo(P.nome)).map(P=>P.id);
      ftthLigRaizes=raizes.length;
      ftthGrafo={adj,pts,raizes};
      if(!raizes.length)return ligados;
      const alcance=ban=>{
        const seen=new Set(raizes.filter(r=>!ban.has(r))),fila=[...seen];
        for(let i=0;i<fila.length;i++)(adj.get(fila[i])||new Map()).forEach((w,m)=>{if(!ban.has(m)&&!seen.has(m)){seen.add(m);fila.push(m);}});
        return seen;
      };
      const base=alcance(new Set()),testes=ftthTestes();
      const cortes=new Set(pts.filter(P=>ftthEhCto(P.nome)&&(testes[P.nome]||{}).res==='LOSS').map(P=>P.id));
      const ok=alcance(cortes);
      pts.forEach(P=>{if(ftthEhCto(P.nome)&&base.has(P.id)&&!cortes.has(P.id)&&!ok.has(P.id))ligados.add(P.nome);});
      return ligados;
    };
  }
  /* ── 7. Busca geral (Ctrl+K): painéis e chamados ── */
  const pal=cria('div','nl-pal','<div class="nl-pal-cx" role="dialog" aria-modal="true" aria-label="Busca geral"><input type="text" id="nl-q" autocomplete="off" role="combobox" aria-expanded="true" aria-controls="nl-res" aria-label="Buscar painel, ticket ou cliente" placeholder="Painel, ticket ou cliente"><div class="nl-res" id="nl-res" role="listbox"></div></div>');
  pal.hidden=true;document.body.appendChild(pal);
  const q=pal.querySelector('input'),res=pal.querySelector('.nl-res');
  let opcoes=[],sel=0,voltar=null,espera=0;
  const norm=s=>String(s==null?'':s).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
  function procura(){
    const v=norm(q.value.trim());
    opcoes=itens.filter(i=>!i.b.hidden&&(!v||norm(i.rotulo).includes(v))).slice(0,v?5:30).map(i=>({icone:i.b.querySelector('i').className,t:i.rotulo,s:'Painel',f:()=>i.b.click()}));
    if(v.length>=3){
      const acha=(l,campos)=>{const r=[];for(const c of l){if(campos.some(k=>norm(c[k]).includes(v))){r.push(c);if(r.length===6)break;}}return r;};
      [['air','b2b','B2B em aberto'],['airc','b2c','B2C em aberto']].forEach(([tab,ctx,n])=>{if(pode(tab))acha(airAtivos(ctx),['id','cliente','cidade']).forEach(c=>opcoes.push({icone:'ti ti-ticket',t:(c.id||'')+' · '+(c.cliente||''),s:n,f:()=>abrirChamado(tab,'f-srch-air',c.id)}));});
      if(pode('encerrados'))acha(encerrados(),['protocolo','cliente','titulo']).forEach(c=>opcoes.push({icone:'ti ti-circle-check',t:c.protocolo+' · '+c.cliente,s:'Encerrado',f:()=>abrirChamado('encerrados','f-srch-enc',c.protocolo)}));
    }
    sel=0;mostra();
  }
  function mostra(){
    res.innerHTML=opcoes.length?opcoes.map((o,i)=>'<div class="nl-op" role="option" id="nl-op-'+i+'" data-i="'+i+'" aria-selected="'+(i===sel)+'"><i class="'+esc(o.icone)+'" aria-hidden="true"></i><div>'+esc(o.t)+'</div><small>'+esc(o.s)+'</small></div>').join(''):'<div class="nl-op"><div>Nada encontrado para “'+esc(q.value)+'”.</div></div>';
    q.setAttribute('aria-activedescendant',opcoes.length?'nl-op-'+sel:'');
    const a=$('nl-op-'+sel);if(a)a.scrollIntoView({block:'nearest'});
  }
  /* não abre por cima da tela de login */
  const logado=()=>{const l=$('login-screen');return !l||getComputedStyle(l).display==='none';};
  function abrePal(){if(!logado())return;voltar=document.activeElement;pal.hidden=false;q.value='';procura();q.focus();}
  function fechaPal(){pal.hidden=true;if(voltar&&voltar.focus)voltar.focus();}
  function escolhe(i){const o=opcoes[i];if(!o)return;pal.hidden=true;o.f();}
  busca.addEventListener('click',abrePal);
  q.addEventListener('input',()=>{clearTimeout(espera);espera=setTimeout(procura,140);});
  q.addEventListener('keydown',e=>{
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();if(opcoes.length){sel=(sel+(e.key==='ArrowDown'?1:-1)+opcoes.length)%opcoes.length;mostra();}}
    else if(e.key==='Enter'){e.preventDefault();clearTimeout(espera);const antes=sel;procura();escolhe(Math.min(antes,opcoes.length-1));}
    else if(e.key==='Tab')e.preventDefault();
  });
  res.addEventListener('click',e=>{const o=e.target.closest('[data-i]');if(o)escolhe(Number(o.dataset.i));});
  pal.addEventListener('pointerdown',e=>{if(e.target===pal)fechaPal();});
  document.addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='k'){e.preventDefault();pal.hidden?abrePal():fechaPal();}
    else if(e.key==='Escape'){if(!pal.hidden){e.stopPropagation();fechaPal();}fechaMais();fechaGaveta();}
  },true);

  /* gráficos antigos pedem cor como "var(--tx2)", que a tela de desenho não entende e pinta de preto */
  tenta(()=>{
    ['fillStyle','strokeStyle'].forEach(k=>{
      const o=Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype,k);
      Object.defineProperty(CanvasRenderingContext2D.prototype,k,{configurable:true,enumerable:o.enumerable,get:o.get,set(v){
        const m=typeof v==='string'&&/^var\((--[\w-]+)/.exec(v);
        o.set.call(this,m?getComputedStyle(document.body).getPropertyValue(m[1]).trim()||'#888':v);
      }});
    });
    new MutationObserver(()=>setTimeout(()=>Object.values(window.Chart&&Chart.instances||{}).forEach(c=>tenta(()=>c.draw())),80)).observe(document.body,{attributes:true,attributeFilter:['data-theme']});
  });

  tenta(desenhaDash);
  setTimeout(()=>window.dispatchEvent(new Event('resize')),50);
})();
