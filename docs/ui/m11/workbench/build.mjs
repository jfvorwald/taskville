// Run with Node 26 from this checkout. The studies themselves need only a browser.
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadMoment, watchEverydayAt } from '../../../../fixtures/moments/index.ts'
const here=dirname(fileURLToPath(import.meta.url))
const root=resolve(here,'../../../..')
const web=resolve(root,'apps/web/node_modules')
const store=resolve(root,'node_modules/.pnpm')
const {build}=await import(resolve(store,readdirSync(store).find(d=>d==='esbuild@0.28.1') || readdirSync(store).find(d=>/^esbuild@\d/.test(d)),'node_modules/esbuild/lib/main.js'))
const read=name=>readFileSync(resolve(here,name),'utf8')
const data={}
const values=Object.values
const projectName=(m,id)=>m.projects.find(p=>p.id===id)?.name
for(const name of ['quiet','everyday','busy']){
 const m=loadMoment(name)
 const seconds=stamp=>(Date.parse(stamp)-Date.parse(m.startsAt))/1000
 const times=[...new Set([0,...m.events.filter(e=>e.atMs>0).map(e=>e.atMs/1000)])]
 const input=m.sources.find(e=>e.kind==='bridge')?.payload.tool_input
 const frames=times.map(t=>{
   const agents=[]
   for(const k of values(m.stateAt(t*1000))){
     for(const a of values(k.agents)){
       const start=a.firstSeenAt.slice(11,19)
       const sess=values(k.sessions).find(s=>s.agentId===a.id)
       const req=values(k.requests).find(r=>r.agentId===a.id && r.state==='open')
       const act=k.activity[a.id]
       const call=values(k.toolCalls).filter(o=>o.agentId===a.id).sort((a,b)=>b.startSeq-a.startSeq)[0]
       const parent=k.agents[a.parentAgentId]
       agents.push({key:start, name:a.displayName, kind:parent?'helper':'session',
        parent:parent?.firstSeenAt.slice(11,16),source:a.sourceId==='codex'?'Codex':'Claude Code',
        project:projectName(m,k.projectId),folder:sess?.workingDirectory,done:!!a.finishedAt,
        activity:act?.activity||'unknown',guess:!!act?.heuristic,
        turn:a.lastTurn, details:call && {tool:call.toolName,phase:call.phase,files:call.filePaths,summary:call.summary},
        need:req && {since:seconds(req.openedAt),answer:req.answerable,tool:req.toolName,
          input:req.answerable?input:undefined}})
     }
   }
   return {t,agents}
 })
 const events=[]
 for(const {atMs,stored:e} of m.events){
   const p=e.payload, t=atMs/1000
   const k=m.stateAt(Math.max(0,atMs))
   const who=k[e.projectId].agents[e.agentId]
   const a=who?.firstSeenAt.slice(11,19)
   const item={t,project:projectName(m,e.projectId),a,type:e.type}
   if (e.type==='git.commit') item.text=p.subject
   else if(e.type==='request.opened') item.text='Permission requested'
   else if(e.type==='agent.finished') item.text='Helper returned'
   else if(e.type==='session.turn_failed') item.text='Turn failed'
   else if(e.type==='session.turn_ended') item.text='Turn ended'
   else if(e.type==='tool_call.started'||e.type==='tool_call.finished'){
     const call=k[e.projectId].toolCalls[p.toolCallId]
     if(!call) continue
     let file=call.filePaths?.[0]?.split('/').pop()
     item.text=(e.type==='tool_call.started'?'Started ':'')+call.toolName+(e.type==='tool_call.finished'?(call.phase==='returned'?' returned':' finished'):'')
     if (file) item.file=file
     if(call.toolName==='Edit' && call.phase==='succeeded'&&e.type==='tool_call.finished'){
       const last=events.at(-1)
       if(last?.a===a && last.edits && t-last.t<=10){last.t=t;last.edits++;last.text='Edited '+last.edits+' files';continue}
       item.edits=1;item.text='Edited 1 file';delete item.file
     }
   }else continue
   events.push(item)
 }
 data[name]={frames,events}
 if(name==='everyday') data.watch={frames:times.map(t=>{
    const rigs=watchEverydayAt(t*1000)
    return {t,rigs:rigs.map(({name,status,lastSeenAt})=>({name,status,lastSeenAt})),
     agents:rigs.flatMap(r=>r.projects.flatMap(p=>p.agents.map(a=>({
      key:a.since.slice(11,19),name:a.name,kind:a.kind,project:p.name,rig:r.name,
      parent:a.parent?.since.slice(11,16),activity:a.activity,need:a.needsSince?{since:seconds(a.needsSince)}:undefined
     }))))}
   }),events:[]}
}
data.empty={frames:[{t:0,agents:[]}],events:[]}
const body=await build({entryPoints:[resolve(here,'main.js')],bundle:true,write:false,format:'iife',minify:true,legalComments:'inline',nodePaths:[web],target:'es2022'})
for(const [version,title] of [['A','The living miniature'],['C','Crossing time']]){
 const html=`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<title>Taskville · ${title}</title>
<!-- Procedural study ${version}. Bundled Three.js license
${read(resolve(web,'three/LICENSE'))} -->
<style>${read('scene.css')}</style></head>
<body class="${version}"><header></header><main><div id="world"><canvas aria-hidden="true"></canvas><svg id="leads" aria-hidden="true"></svg><div id="places"></div><div id="people"></div></div><div id="roster"></div></main><footer></footer><section role="dialog" aria-labelledby="headline" hidden></section><div id="notice" role="status"></div>
<script>const STORY=${JSON.stringify(data).replaceAll('<','\\u003c')};${body.outputFiles[0].text.replaceAll('</script','<\\/script')}</script></body></html>`
 writeFileSync(resolve(here,'../'+version+'.html'),html.replace(/[\t ]+$/gm,'').replace(/^ +\t/gm,'\t'))
}
