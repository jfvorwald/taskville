// Independent fixture-only captures. No engine, application endpoints or external assets.
import { chromium } from '../../../../apps/web/node_modules/playwright/index.mjs'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { dirname,resolve } from 'node:path'
import { fileURLToPath,pathToFileURL } from 'node:url'
const top=resolve(dirname(fileURLToPath(import.meta.url)),'..')
const launch=()=>chromium.launch({args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']})
let browser=await launch()
const size={width:1440,height:900}
const cases=[['everyday'],['night','night=1'],['selected','selected=1'],['quiet','moment=quiet'],['busy','moment=busy'],['empty','moment=empty'],['studios','studios=1'],['walk-1','',2],['walk-2','',19],['walk-3','',29.5],['monitor','',30,2560,1440],['phone','',30,390,844],['compact','',30,480,360]]
function probe(){
 const rect=el=>{let {x,y,width:w,height:h}=el.getBoundingClientRect();return {x,y,w,h}}
 const els=[...document.querySelectorAll('body *:not(script,style,svg)')].filter(el=>el.getBoundingClientRect().height&&el.checkVisibility()&&[...el.childNodes].some(c=>c.nodeType===3&&c.textContent.trim()))
 const text=els.map(el=>parseFloat(getComputedStyle(el).fontSize))
 const body=document.body.innerText
 const meet=(a,b)=>a.x+1<b.x+b.w&&a.x+a.w>b.x+1&&a.y+1<b.y+b.h&&a.y+a.h>b.y+1
 const labels=[...document.querySelectorAll('#people .tag, #roster .tag')].filter(el=>el.offsetHeight)
 const coverage=[],crowd=window.study?.sample()||[]
 for(const el of labels){
   const r=rect(el)
   if(el.scrollHeight>el.offsetHeight+2)coverage.push('text height '+el.dataset.index)
   if(el.closest('#roster')&&r.y+r.h>el.closest('#roster').getBoundingClientRect().bottom+1)coverage.push('scroll '+el.dataset.index)
   for (const other of labels)if(other!==el&&meet(r,rect(other)))coverage.push('paired '+el.dataset.index+','+other.dataset.index)
   if (el.closest('#people')){
     const stage=rect(document.querySelector('#world')),s=stage.w/1440
     for(let a of crowd){
       const obj={x:stage.x+(a.x-21)*s,y:stage.y+(a.y-a.height)*s,w:42*s,h:a.height*s}
       if(meet(r,obj))coverage.push('label '+el.dataset.index+' on '+a.id)
     }
   }
 }
 return {coverage,fontFloor:Math.min(...text),unresolved:/undefined|\bNaN\b|\[object Object\]/.test(body),
   textOverflows:els.filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+2).map(el=>el.innerText.slice(0,72)),
   clipped:labels.filter(el=>{const r=rect(el);return r.y<0||r.x<0||r.x+r.w>innerWidth+1||r.y+r.h>innerHeight+1}).map(el=>el.dataset.index),
   labels:labels.map(el=>[el.dataset.index,...Object.values(rect(el)).map(Math.round)]),people:window.study?.sample(),logbook:window.taskville?.boxes()}
}
function busyProbe(){
 const faults=new Map()
 const score=(name,t)=>{let v=faults.get(name)||[0,t];v[0]++;v[2]=t;faults.set(name,v)}
 const hit=(a,b)=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom
 for(let i=0;i<=240;i++){
  const t=i/4
  window.study.positionOnly(t)
  let tags=[...document.querySelectorAll('#people .tag')].map(el=>({id:el.dataset.index,...el.getBoundingClientRect().toJSON()}))
  for(let j=0;j<tags.length;j++){
    let a=tags[j]
    if(a.left<0||a.right>innerWidth||a.top<0||a.bottom>innerHeight)score('clipped '+a.id,t)
    for(let b of tags.slice(j+1))if(hit(a,b))score('labels '+a.id+' and '+b.id,t)
    for(let p of window.study.sample())if(p.need&&hit(a,{left:p.x-21,right:p.x+21,top:p.y-p.height,bottom:p.y}))score('label '+a.id+' on request '+p.id,t)
  }
  if(/undefined|\bNaN\b|\[object Object\]/.test(document.body.innerText))score('missing label',t)
 }
 window.study.seek(30)
 return {samples:241,faults:Object.fromEntries(faults)}
}
function logbookProbe(){
 const faults=new Map()
 const hit=(a,b)=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h
 for(let i=0;i<=240;i++){
   const t=i/4
   window.taskville.seek(t)
   const boxes=window.taskville.boxes(),tags=boxes.filter(b=>b.label)
   function mark(v){const a=faults.get(v)||[0,t];a[0]++;a[2]=t;faults.set(v,a)}
   for(const [j,a] of tags.entries()){
     const r=a.label
     if(r.x<0||r.y<0||r.x+r.w>innerWidth||r.y+r.h>innerHeight)mark('clipped '+a.id)
     for(const b of tags.slice(j+1))if(hit(r,b.label))mark('labels '+a.id+' and '+b.id)
     for(const b of boxes)if(b.mood==='needs'&&hit(r,b.body))mark('tag '+a.id+' on '+b.id)
   }
 }
 window.taskville.seek(30)
 return {samples:241,faults:Object.fromEntries(faults)}
}
async function shots(id){
 const dir=resolve(top,'captures',id)
 mkdirSync(dir,{recursive:true});mkdirSync(resolve(top,'checks',id),{recursive:true})
 const report={version:await browser.version(),cases:{},errors:[],external:[]}
 for(const [name,flags='',t=30,width=1440,height=900] of cases){
   const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:1,timezoneId:'UTC',offline:true})
   page.on('pageerror',e=>report.errors.push([name,e.message]))
   page.on('request',r=>{if(/^https?:/.test(r.url()))report.external.push(name)})
   const here=pathToFileURL(resolve(top,id+'.html')).href
   await page.goto(here+'?paused=1&t='+t+'&'+flags)
   if(id==='B')await page.waitForSelector('html[data-ready="1"]')
   await page.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))})
   await page.waitForTimeout(250)
   if(await page.evaluate(()=>window.study?.ready===false))throw Error('No WebGL')
   const info=await page.evaluate(probe)
   report.cases[name]=info
   await page.screenshot({path:resolve(dir,name+'.png')})
   if(name==='everyday'){
     const img=readFileSync(resolve(dir,name+'.png')).toString('base64')
     await page.setContent('<style>body{margin:0;overflow:hidden}img{filter:blur(14px)}</style><img src="data:image/png;base64,'+img+'">')
     await page.evaluate(()=>document.images[0].decode())
     await page.screenshot({path:resolve(dir,'blur.png')})
   }
   if(name==='busy')report.busy=await page.evaluate(id==='B'?logbookProbe:busyProbe)
   if(name==='studios'){
     const text=await page.locator('body').innerText()
     report.watchRedFlags=text.match(/pnpm|canopy|windward|ridge-notes|tidepool|\/synthetic|\.ts\b|allow|deny|open session|Add windward/ig)||[]
   }
   console.log(id,name,info.unresolved?'missing text':'',info.clipped,info.textOverflows,info.coverage)
   await page.close()
   // Restart after the logbook sweep, which otherwise stalled the next WebGL page twice.
   if(id==='B'&&name==='busy'){
     await browser.close()
     browser=await launch()
   }
 }
 writeFileSync(resolve(top,'checks',id,'capture.json'),JSON.stringify(report,null,2)+'\n')
 console.log(id,report.errors,report.external,report.watchRedFlags,report.busy)
}
async function plate(){
 const p=await browser.newPage({viewport:{width:4*size.width,height:size.height}})
 await p.setContent('<style>body{margin:0;display:flex}</style>'+['today','A','B','C'].map(id=>'<img src="data:image/png;base64,'+readFileSync(resolve(top,'captures',id,'everyday.png')).toString('base64')+'">').join(''))
 await p.evaluate(()=>Promise.all(Array.from(document.images,i=>i.decode())))
 await p.screenshot({path:resolve(top,'captures','everyday.png')})
 await p.close()
}
try{
 for(const id of process.argv.slice(2))if(id==='plate')await plate();else await shots(id)
}finally{await browser.close()}
