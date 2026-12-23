import {miniature, names, ink} from './city.js'
const $=s=>document.querySelector(s), html=s=>String(s??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const icons={
 town:'M2 8 12 2l10 6v9l-10 5-10-5ZM2 8l10 6 10-6M12 14v8M7 5l10 6v7',
 agents:'M3 20v-3c0-5 12-5 12 0v3M17 13q5 0 5 5v2M12 7a3.5 3.5 0 1 0-7 0 3.5 3.5 0 1 0 7 0Zm4-3a3.5 3.5 0 0 1 0 7',
 history:'M3 4v6h6M3 10a9 9 0 1 1 1 7M12 7v6l4 2',
 off:'M3 9h4l5-5v16l-5-5H3ZM16 9l6 6m0-6-6 6',
 on:'M3 9h4l5-5v16l-5-5H3ZM16 8q4 4 0 8M19 5q6 7 0 14',
 settings:'M3 7h6m4 0h8m-18 10h10m4 0h4M9 4v6m7 4v6',
 sun:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
 moon:'M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z',
 play:'M7 4v16l12-8Z',pause:'M8 4v16m8-16v16',back:'M5 5v14m14-14L8 12l11 7Z',
 close:'M5 5l14 14M5 19 19 5',next:'M9 5l7 7-7 7',down:'M6 9l6 6 6-6',
 git:'M2 12h5m10 0h5M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0',
 arrow:'M3 12h17m-7-7 7 7-7 7',bell:'M4 17h16l-2-4V9a6 6 0 0 0-12 0v4ZM10 20h4',
 list:'M3 5h18M3 12h18M3 19h18',eye:'M2 12Q12-4 22 12 12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
 lock:'M6 10h12v11H6ZM8 10V7a4 4 0 1 1 8 0v3m-4 4v3',
}
const icon=n=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[n]}"/></svg>`
const btn=(cmd,n,label,show='',cl='')=>`<button type="button" class="${cl}" data-cmd="${cmd}" title="${html(label)}" aria-label="${html(label)}">${n?icon(n):''}${show}</button>`
const url=new URL(location.href),q=url.searchParams,has=k=>q.get(k)==='1'
const street=document.body.classList.contains('C')
const watch=has('studios'), moment=watch?'watch':['busy','quiet','empty'].includes(q.get('moment'))?q.get('moment'):'everyday'
const busy=moment==='busy',{frames,events}=STORY[moment]
const prefers=matchMedia('(prefers-reduced-motion: reduce)')
let reduced=prefers.matches, paused=has('paused')||reduced, night=has('night'), privacy=has('privacy'),sound=false
let time=Math.max(0,Math.min(60,Number(q.get('t'))||0)),last=0,which, key, layout='', scene, age=0
let scale=1, small=false, narrow=false, focused='', panel='', prior, hover='', stamp='', tick=-1, audio
let people=[],active=[],needs=[],lastChange,alerts
const el=$('#world'), header=$('header'), foot=$('footer'), card=$('section')
const team=a=>a.project==='Kite Fen'?0:a.project==='Lantern Shoal'?1:2
const flag=a=>`<i style="--color:${ink[team(a)]}"></i>`
const clock=t=>Math.floor(Math.abs(t)/60).toString().padStart(2,'0')+':'+(Math.floor(Math.abs(t))%60).toString().padStart(2,'0')
const ageOf=a=>Math.max(0,Math.floor(time-a.need.since))+'s'
const short=a=>a.parent?'':busy&&(+a.key.slice(-2)>0||a.key.slice(0,5)==='11:55')?a.key:a.key.slice(0,5)
const name=a=>html(a.name)+(a.parent?'':` <time>${short(a)}</time>`)
const jump=(s,t)=>{let u=Math.min(1,Math.max(0,s/t));return u*u*(3-2*u)}
const lerp=(a,b,u)=>a.map((x,i)=>x+(b[i]-x)*u)
const clean=s=>html(s?.split(/\r?\n/)[0].replace(/\b(?:sk-|gh[pousr]_|AKIA|Bearer\s+)[a-z0-9._-]{6,}/ig,'[masked]').replace(/(password|secret|token|api[_-]?key)(\s*[=:]\s*)\S+/ig,'$1$2[masked]'))
const caps=s=>s[0].toUpperCase()+s.slice(1)
const input=a=>a.need?.input?.command
const titles=['11:52:00','11:53:00','11:55:00','11:59:25','11:51:00','11:54:00','11:55:11','11:55:29','11:55:47','11:56:15','11:56:49','11:59:44','11:48:00','11:58:15']
function action(a,detail=false){
 if(a.need) {
   if(watch)return 'Needs you'
   if(a.need.answer)return privacy?'Bash permission':`Run <code>${html(input(a))}</code>`
   return 'Permission · Input unknown'
 }
 if(watch)return caps(a.activity)
 if(a.done)return 'Helper returned'
 const d=a.details
 if(a.turn==='failed')return 'Turn failed'
 if(!d||d.phase!=='running'){
   if(a.turn==='ended')return moment==='quiet'?'Waiting · turn ended':'Turn ended'
   if(d?.phase==='returned')return d.tool==='spawn_agent'?'Helper started':'Command returned'
   if(d?.phase==='succeeded'){
     return ({Write:'Wrote',Read:'Read',Edit:'Edited',Grep:'Search ended',Agent:'Helper started'})[d.tool]+(privacy||!d.files?.length?'':' '+html(d.files[0].split('/').pop()))
   }
   return a.guess?'Possibly '+a.activity:caps(a.activity)
 }
 const verb={Edit:'Editing',Write:'Writing',Read:'Reading',Grep:'Searching'}
 if(verb[d.tool])return verb[d.tool]+(privacy?'':d.files?.length?' '+html(d.files[0].split('/').pop()):d.summary?' for “'+clean(d.summary)+'”':'')
 if(a.guess&&a.activity==='testing')return 'Possibly running tests'
 if(a.activity==='unknown')return 'Unknown'
 return (a.guess?'Possibly ':'')+caps(a.activity)
}
function detailLine(a){
 if(watch)return a.rig+(street&&team(a)===2?' · '+a.project:'')
 if(a.need)return a.need.answer?'Allow once · Deny · Open session':'Open session only'
 if(a.parent)return 'Helper for '+a.parent
 if(a.source==='Codex'&&a.details?.phase==='running'&&!privacy)return 'Codex · '+clean(a.details.summary)
 return ''
}
const shapeA=[
 // Foot, then left and top of a typeset label. Gaps reserve the figure's contour.
 [510,556,180,624],[847,395,751,413],[1053,450,1102,197],[403,429,81,228],
 [367,572,30,512],[932,586,960,624],[465,472,0,0],[650,570,0,0],
 [436,521,0,0],[846,644,0,0],[735,379,0,0],[823,493,0,0],[578,519,317,528],[557,405,338,88]]
const shapeC=[
 [486,440,538,357],[880,398,914,330],[1144,458,1176,392],[184,430,216,353],
 [865,629,904,552],[389,632,437,544],[215,458],[696,442],[299,646],[1074,639],[346,580],[1330,622],[442,436,482,371],[1196,613,1228,552]]
const denseA=[
 [494,555,25,543],[860,407,1113,177],[1001,459,1113,261],[406,418,25,108],
 [391,594,25,408],[938,577,1092,517],[492,430,25,203],[607,618,25,700],
 [384,497,25,299],[814,636,1092,661],[832,320,1113,90],[1036,527,1113,389]]
const denseC=[
 [587,467,635,382],[1049,466,1082,387],[1056,361,1086,300],[205,361,232,294],
 [615,657,650,588],[187,661,234,588],[207,465,238,397],[608,356,639,292],
 [195,559,229,502],[1035,663,1080,588],[606,557,638,503],[1045,558,1077,498]]
const siteA=[[827,145],[413,202],[1018,179],[234,354],[1235,323],[722,746]]
const siteC=[[574,268],[333,268],[1036,268],[804,268],[1274,268],[112,268]]
function locate(a,t){
 let i=titles.indexOf(a.key), [x,y,l,b]=(street?(busy?denseC:shapeC):(busy?denseA:shapeA))[i]
 let moving=false,to,way='',sz=busy?.91:1
 if(watch&&i===4){if(street){x=786;l=824}else{x=413;y=589}}
 if(watch&&i===0&&street){l=529;b=349}
 if(watch&&i===13&&street){x=1128;l=1166;b=544}

 if(i===0&&!watch){
    const dispatch=street?(busy?[586,455]:[572,400]):[649,336],archives=street?(busy?[538,453]:[464,442]):[548,430]
    const stop=[x,y],lab=street?[788,425]:[342,525]
    if(t<1)[x,y]=dispatch
    else if(t<21){
      moving=t<6&&!reduced;to=archives
      ;[x,y]=lerp(dispatch,archives,reduced?1:jump(t-1,5))
      if(moving)way='Dispatch → Archives'
      else if(t<20)way='At Archives'
    }else if(t<24){
      moving=!reduced;to=lab;way='Archives → Test Lab'
      ;[x,y]=lerp(archives,stop,reduced?1:jump(t-21,3))
    }
    if(a.need&&!busy&&!small)way='Toward Test Lab · possibly testing'
    if(!street&&!busy&&!a.need){l=324;b=81}
    if(street&&!busy){l=530;b=346}
 }
 if(i===4&&!watch&&t<16){
   const from=street?(busy?[569,653]:[794,632]):[540,604]
   to=[x,y];moving=t>=12&&!reduced
   ;[x,y]=lerp(from,to,t<12?0:reduced?1:jump(t-12,4))
   if(moving&&!busy)way='To Test Lab'
 }
 if(i===12&&t>=57){
   to=street?[315,431]:[528,420];moving=!reduced;way='To Archives'
   ;[x,y]=lerp([x,y],to,reduced?1:jump(t-57,3))
 }
 if(street&&i===0&&!busy){
   if(t>=21)[x,y]=lerp([464,442],[490,442],reduced?1:jump(t-21,3))
   if(t<6&&!reduced){l=610;b=341}
 }
 return {a,i,x,y,l,b,moving,to,way,scale:sz,team:team(a)}
}
function renderHeader(){
 const projects=[...new Set(active.map(a=>a.project))]
 const legend=projects.map(p=>{let a=active.find(a=>a.project===p);return `<span>${flag(a)}${p}</span>`}).join('')
 const rigs=which.rigs?.map(r=>`<span class="${r.status}">${r.name} · ${r.status}</span>`).join('')
 header.innerHTML=`<div class="brand">${icon('town')}${watch?'JAQ Studios':'Taskville'}</div>
  <div class="legend">${watch?rigs:legend}</div>
  <nav>${needs.length?btn('first','bell',needs.length+' need you',`<b>${needs.length}</b><span> need you</span>`,'needs'):''}
  ${btn('agents','agents','Agents (L)',`<span>Agents</span> ${active.length}`,'list')}
  ${btn('history','history','History (H)','<span>History</span>','history')}
  ${btn('sound',sound?'on':'off',sound?'Mute':'Sound','', 'sound')}
  ${btn('settings','settings','Settings','', 'settings')}</nav>`
}
function hotkey(a){return 1+['11:52:00','11:54:00','11:56:15'].indexOf(a.key)}
function label(p){
 const {a,way}=p,ask=a.need, n=hotkey(a)
 const sub=detailLine(a)
 return `<button data-agent="${a.key}" data-index="${p.i}" class="tag ${ask?'ask':''}" style="--team:${ink[team(a)]};left:${p.l}px;top:${p.b}px">
    <span class="who">${ask?`<kbd>${n}</kbd>`:flag(a)}<b>${name(a)}</b><span class="project">${a.project}</span>${ask?`<span class="age" data-age="${a.key}">${ageOf(a)}</span>`:''}</span>
    <span class="what">${action(a)}</span>${sub?`<span class="detail">${sub}</span>`:''}
    ${way?`<span class="way">${way}</span>`:''}</button>`
}
function renderWorld(){
 document.body.classList.toggle('busy',busy)
 document.body.classList.toggle('watch',watch)
 document.body.classList.toggle('night',night)
 let places=(street?siteC:siteA).map(([x,y],i)=>`<span class="place" style="left:${x}px;top:${y}px">${names[i]}</span>`).join('')
 if(street&&!busy&&active.length){
    places+=(moment==='quiet'?['Kite Fen']:['Kite Fen','Lantern Shoal']).map((n,i)=>`<div class="streetname" style="top:${i?571:379}px;color:${ink[i]}">${n}</div>`).join('')
 }
 $('#places').innerHTML=places
 $('#people').innerHTML=people.map(p=>`<button class="person" data-agent="${p.a.key}" aria-label="${html(p.a.name)} ${short(p.a)} · ${p.a.project}" tabindex="-1"></button>`).join('')+(small?'':people.map(label).join(''))
 $('#roster').innerHTML=small?([...people].sort((a,b)=>Number(!!b.a.need)-Number(!!a.a.need)).filter(p=>!narrow||p.a.need||!needs.length).map(label).join('')||'<p>No sessions</p>'):''
 const guides=$('#leads')
 guides.innerHTML=small?'':people.map(p=>`<path class="guide" style="stroke:${p.a.need?'#ffbb64':ink[p.team]}"/>`).join('')
 const buttons=[...document.querySelectorAll('.person')],tags=[...document.querySelectorAll('#people .tag')]
 const paths=[...guides.children]
 people.forEach((p,i)=>{
   const tag=tags[i]
   p.el=buttons[i];p.tag=tag;p.path=paths[i]
   if(tag){
     p.right=p.l+tag.offsetWidth;p.bottom=p.b+tag.offsetHeight
   }
 })
 if(focused)mark(focused)
}
function connect(){
 for(let p of people){
   const {x,y,l,b,path,tag,a}=p
   const h=(a.parent?52:70)*p.scale
   p.el.style.transform=`translate(${x-23}px,${y-h}px)`
   if(!tag)continue
   const cx=x,cy=y-h*.59
   const r=p.right,end=p.bottom
   let tx=Math.min(Math.max(cx,l+12),r-12),ty=Math.min(Math.max(cy,b+13),end-13)
   const vx=cx-tx,vy=cy-ty,len=Math.max(Math.hypot(vx,vy),.01)
   if(Math.abs(vx)>Math.abs(vy)){tx=vx<0?l:r}else{ty=vy<0?b:end}
   path.setAttribute('d',`M${cx-23*vx/len} ${cy-23*vy/len} L${tx} ${ty}`)
 }
}
function description(e){
 if(!e)return watch?'Watch only':''
 const a=which.agents.find(a=>a.key===e.a)
 const what=e.type==='git.commit'?'Commit'+(privacy?'':' · '+clean(e.text)):html(e.text)+(e.file&&!privacy?' '+html(e.file):'')
 return `${icon(e.type==='git.commit'?'git':'history')}<span>${e.project}${a?' · '+name(a):''}</span> <strong>${what}</strong>`
}
function renderFooter(){
 const past=events.filter(e=>e.t<=time), changes=past.filter(e=>e.t>=0)
 lastChange=past.at(-1)
 const now=lastChange?description(lastChange):watch?icon('eye')+' Watch only · 3 rigs':'No recent changes'
 let track=''
 if(street&&!watch){
   track=`<div class="ticks" aria-label="Jump to an event">${changes.map((e,i)=>`<button data-time="${e.t}" aria-label="${clock(e.t)} ${html(e.type==='git.commit'?'Commit':e.text)}" title="${clock(e.t)} ${html(e.type==='git.commit'?'Commit':e.text)}" style="left:${e.t/60*100}%" class="${e.type.split('.')[0]}"></button>`).join('')}</div>`
 }
 foot.innerHTML=`<div class="change">${now}<time id="ago"></time></div>
 <div class="playback">
 ${btn('moment',null,'Choose a moment',`<span>${watch?'Watch only':caps(moment)}</span>${icon('down')}`,'moment')}
 ${btn('restart','back','Restart','', 'restart')}
 ${btn('play',paused?'play':'pause',paused?'Play (Space)':'Pause (Space)','', 'play')}
 <time id="position"></time>
 <div class="scrub">${track}<input aria-label="Time in seconds" type="range" min="0" max="60" step=".5"></div>
 <time class="total">01:00</time>
 ${btn('light',night?'moon':'sun',night?'Switch to day':'Switch to night',night?'Night':'Day','light')}</div>`
}
function updateText(){
 const pos=$('#position'),bar=$('input[type="range"]')
 pos.textContent=clock(time);bar.value=time;bar.style.setProperty('--fill',time/60*100+'%')
 if(lastChange){const d=Math.floor(time-lastChange.t);$('#ago').textContent=(d>=60?Math.floor(d/60)+' min':d+'s')+' ago'}
 for(const elem of document.querySelectorAll('[data-age]')){
   const a=needs.find(a=>a.key===elem.dataset.age)
   if(a)elem.textContent=ageOf(a)
 }
}
function measure(){
 small=innerWidth<1190||innerHeight<705
 narrow=small&&innerHeight<540
 document.body.classList.toggle('small',small)
 document.body.classList.toggle('narrow',narrow)
 scale=small?Math.min(innerWidth/(street?1440:1280),(narrow?innerHeight-200:innerHeight*.44)/(street?760:844)):Math.min(innerWidth/1440,innerHeight/900)
 const w=innerWidth/scale
 el.style.cssText=`transform:translateX(-50%) scale(${scale});top:${small?(narrow?36:54)+(street?0:-24*scale):(innerHeight-900*scale)/2}px;--ox:${(w-1440)/2}px;--view:${w}px`
 document.body.style.setProperty('--unit',Math.min(1.7,Math.max(1,scale)))
 document.body.style.setProperty('--min',Math.max(14,14/scale)+'px')
 const height=street?779:850
 document.body.style.setProperty('--roster',(small?(narrow?44:58)+height*scale:0)+'px')
 scene?.resize(innerWidth,Math.ceil(900*scale),scale)
 layout='';stamp='';render(true)
}
function render(force=false,layoutOnly=false){
 const frame=frames.findLast(f=>f.t<=time)||frames[0]
 const old=people
 which=frame;active=frame.agents.filter(a=>!a.done)
 needs=active.filter(a=>a.need).sort((a,b)=>titles.indexOf(a.key)-titles.indexOf(b.key))
 const next=active.map(a=>locate(a,time))
 const id=[frame.t,small,narrow,privacy,night,paused,sound,reduced,next.map(p=>p.way).join('.')].join('/')
 if(id!==layout){
    const playFocused=document.activeElement?.dataset.cmd,was=document.activeElement?.dataset.agent,range=document.activeElement?.type==='range'
    if(sound&&alerts!=null&&needs.length>alerts&&time>age&&!paused)ding()
    alerts=needs.length;layout=id;people=next
    renderHeader();renderWorld()
    if(!range)renderFooter()
    else{lastChange=events.findLast(e=>e.t<=time);$('.change').innerHTML=(lastChange?description(lastChange):watch?'Watch only':'No recent changes')+'<time id="ago"></time>'}
    if(panel&&panel!=='settings')open(panel,focused,true)
    if(playFocused&&!panel)document.querySelector('[data-cmd="'+playFocused+'"]')?.focus({preventScroll:true})
    if(was&&!panel)document.querySelector('.tag[data-agent="'+was+'"]')?.focus({preventScroll:true})
    tick=-1;force=true
 }else next.forEach((p,i)=>Object.assign(old[i],p))
 if(tick!==Math.floor(time)){tick=Math.floor(time);updateText()}
 if(force||people.some(p=>p.moving)||!reduced&&stamp!==time){
   connect();if(!layoutOnly)scene?.draw(people,time,reduced,hover||focused); stamp=time
 }
 age=time
}

function mark(id){
   for(let node of document.querySelectorAll('[data-agent]'))node.classList.toggle('focus',node.dataset.agent===id)
   stamp=''
}
function show(msg){
 const note=$('#notice');note.textContent=msg;clearTimeout(show.timer);show.timer=setTimeout(()=>note.textContent='',3000)
}
function close(){
 card.hidden=true;panel='';focused='';mark('')
 if(prior?.isConnected)prior.focus({preventScroll:true})
 else if(prior?.dataset.agent)document.querySelector('.tag[data-agent="'+prior.dataset.agent+'"]')?.focus({preventScroll:true})
 else $('.list').focus({preventScroll:true})
}
function open(mode,id='',refresh=false){
 if(card.hidden)prior=document.activeElement
 panel=mode;focused=id||''
 let content='',title='',hint=''
 const a=which.agents.find(a=>a.key===id)
 if(mode==='agent'&&a){
   title=name(a);hint=a.project+' · '+(a.rig||a.source)+' · '+(a.parent?'Helper for '+a.parent:'Session')
   content=`<h3>${action(a,true)}</h3>`
   if(a.need){
     content+=`<p>Needs you for <span data-age="${a.key}">${ageOf(a)}</span></p>`
     if(!watch){
       const known=a.need.answer
       content+=known?(privacy?'<p>Turn off privacy mode to inspect the request.</p>':`<p>${html(a.need.tool)} · Exact input</p><pre>${html(JSON.stringify(a.need.input,null,2))}</pre>`):
         '<p>The notification did not include a tool or input. Only the session can handle this request.</p>'
       content+='<p class="muted">Preview only. No action leaves this page.</p><div class="options">'
       if(known&&!privacy)content+=btn('sample',null,'Allow once','Allow once','allow')+btn('sample',null,'Deny','Deny')
       content+=btn('sample',null,'Open session','Open session')+'</div>'
     }
   }else if(!watch&&a.details&&!privacy){
     const d=a.details
     content+=`<p>${html(d.tool)} · ${html(d.phase)}</p>`
     if(d.files?.length)content+=`<pre>${html(d.files.join('\n'))}</pre>`
     else if(d.summary)content+=`<pre>${a.source==='Codex'?clean(d.summary):'“'+clean(d.summary)+'”'}</pre>`
   }
   if(watch)content+=`<p>Watch only · ${caps(a.activity)}</p>`
   content+=`<dl><dt>Started</dt><dd>${a.key} UTC</dd>${a.folder&&!privacy?'<dt>Folder</dt><dd>'+html(a.folder)+'</dd>':''}</dl>`
 }else if(mode==='agents'||mode==='requests'){
    title=mode==='agents'?'Agents':'Needs you'
    const list=[...needs,...(mode==='agents'?active.filter(a=>!a.need):[])]
    content=list.map(a=>`<button class="row" data-agent="${a.key}"><span>${flag(a)}${name(a)} · ${a.project}</span><strong>${action(a)}</strong><span>${detailLine(a)}</span></button>`).join('')||'<p>No agents here.</p>'
 }else if(mode==='history'){
   title='History'
   if(watch)content=which.rigs.map(r=>`<h3>${r.name} · ${r.status}</h3><p>Last seen ${r.lastSeenAt.slice(11,19)} UTC</p>`).join('')
   else content=events.filter(e=>e.t<=time).reverse().map(e=>`<button class="row" data-time="${Math.max(e.t,0)}"><time>${e.t<0?'Before replay':clock(e.t)}</time>${description(e)}</button>`).join('')||'<p>No recent activity.</p>'
 }else if(mode==='moment'){
   title='Replay'
   content=['quiet','everyday','busy','empty','watch'].map(v=>btn('load-'+v,'next',v,v==='watch'?'JAQ Studios · Watch only':caps(v),'choice')).join('')
 }else if(mode==='settings'){
   title='Settings'
   content=`<p>Cyberpunk · ${watch?'Watch only':'Local study'}</p>`+[['light','Light',night?'Night':'Day'],['sound','Sound',sound?'On':'Off'],['reduce','Reduce motion',reduced?'On':'Off'],['privacy','Privacy',privacy?'On':'Off'],['moment','Moment',watch?'JAQ Studios':caps(moment)],['history','History','H']].map(([c,s,v])=>btn(c,null,s,s+'<b>'+v+'</b>','choice')).join('')+'<p>1 to 3 · Requests<br>L · Agent list<br>H · History<br>Space · Pause or play<br>Esc · Close</p>'
 }else{if(!card.hidden)close();return}
 const keep=refresh&&card.contains(document.activeElement)?document.activeElement?.dataset.cmd:null
 card.hidden=false;card.innerHTML=btn('close','close','Close','','close')+`<h2 id="headline">${title}</h2>${hint?'<p>'+hint+'</p>':''}${content}`
 if(!refresh){card.scrollTop=0;$('.close').focus({preventScroll:true})}
 else if(keep)card.querySelector('[data-cmd="'+keep+'"]')?.focus({preventScroll:true})
 mark(focused)
}
function ding(){
 try{audio??=new AudioContext()
 const o=audio.createOscillator(),g=audio.createGain(),t=audio.currentTime
 o.type='sine';o.frequency.value=622;o.connect(g);g.connect(audio.destination);g.gain.value=.032;g.gain.exponentialRampToValueAtTime(.0001,t+.4);o.start();o.stop(t+.43)}catch{sound=false;show('Sound unavailable')}
}
function command(c){
 if(c.startsWith('load-')){
   let m=c.slice(5);q.set('moment',m==='watch'?'everyday':m);q.set('studios',m==='watch'?'1':'0')
   q.set('paused',+paused);q.set('t',Math.floor(time));q.set('night',+night);q.set('privacy',+privacy);q.delete('selected')
   location.href=url.href;return
 }
 if(c==='first'){if(needs.length)open('agent',needs[0].key);return}
 if(c==='sample'){show('Preview only. Nothing was sent.');return}
 if(c==='close'){close();return}
 if(['agents','requests','settings','history','moment'].includes(c)){open(c);return}
 if(c==='play'){if(time>=60)time=0;paused=!paused}
 if(c==='restart')time=0
 if(c==='reduce')reduced=!reduced
 if(c==='sound'){sound=!sound;if(sound)ding()}
 if(c==='light'){night=!night;scene?.setNight(night)}
 if(c==='privacy')privacy=!privacy
 render(true);if(panel==='settings')open('settings','',true)
}
document.addEventListener('click',e=>{
 const b=e.target.closest('button')
 if(!b){if(!card.hidden&&!card.contains(e.target)&&e.target.type!=='range')close();return}
 if(b.dataset.agent)open('agent',b.dataset.agent)
 else if(b.dataset.time!==undefined){time=Number(b.dataset.time);paused=true;if(panel)close();render(true)}
 else if(b.dataset.cmd)command(b.dataset.cmd)
})
document.addEventListener('input',e=>{if(e.target.type==='range'){time=Number(e.target.value);paused=true;stamp='';render(true)}})
document.addEventListener('change',e=>{if(e.target.type==='range'){renderFooter();updateText();$('input').focus({preventScroll:true})}})
document.addEventListener('keydown',e=>{
 if(e.ctrlKey||e.metaKey||e.altKey)return
 const k=e.key.toLowerCase()
 if(['1','2','3'].includes(k)){e.preventDefault();const a=needs.find(a=>hotkey(a)===+k);if(a)open('agent',a.key);else show('No request on '+k);return}
 if(k==='escape'&&panel)close()
 if(k==='h')open('history')
 if(k==='l')open('agents')
 if(k===' '&&e.target.tagName!=='BUTTON'){e.preventDefault();command('play')}
})
document.addEventListener('pointerover',e=>{
 const v=e.target.closest('[data-agent]')?.dataset.agent||''
 if(v!==hover){hover=v;mark(hover||focused);render(true)}
})
prefers.addEventListener('change',e=>{reduced=e.matches;if(reduced)paused=true;render(true)})
try{scene=miniature($('canvas'),street,night)}catch(e){console.error(e);document.body.classList.add('unavailable')}
measure();window.addEventListener('resize',measure)
if(has('selected')&&active.length)open('agent',(needs[0]||active[0]).key)
function step(now){
 if(!document.hidden&&!paused&&now-last>(reduced?200:people.some(p=>p.moving)?14:48)){
   time+=Math.min(.25,(now-last)/1000)
   if(time>=60){time=60;paused=true}
   render();last=now
 }else if(hover&&stamp==='')render(true)
 if(paused||document.hidden)last=now
 requestAnimationFrame(step)
}
window.study={positionOnly(t){time=t;render(true,true)},seek(t){paused=true;time=t;layout='';stamp='';render(true)},sample(){return people.map(p=>({id:p.a.key,x:p.x,y:p.y,height:(p.a.parent?52:70)*p.scale,need:!!p.a.need,way:p.way}))},get time(){return time},get ready(){return !!scene}}
requestAnimationFrame(step)
