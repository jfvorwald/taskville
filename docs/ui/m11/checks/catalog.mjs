import {createHash} from 'node:crypto'
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname,resolve} from 'node:path'
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
const captures=[]
const sha=b=>createHash('sha256').update(b).digest('hex')
const evidence={version:1,runId:'M11.02-g9-frozen',scoreSeconds:30,day:'local daytime override',captures,artifacts:[]}
const read=name=>readFileSync(resolve(root,name))
for(const id of ['today','A','B','C']){
 if(id!=='today')evidence.artifacts.push({path:id+'.html',sha256:sha(read(id+'.html'))})
 for(const state of ['everyday','night','selected','quiet','busy','empty','walk-1','walk-2','walk-3','monitor','compact','phone','blur','studios']){
   if(id==='today'&&state==='studios')continue
   const file='captures/'+id+'/'+state+'.png',img=read(file)
   captures.push({version:id,state,seconds:({'walk-1':2,'walk-2':19,'walk-3':29.5})[state]??30,
     mode:state==='phone'?'mobile':'desktop',width:img.readUInt32BE(16),height:img.readUInt32BE(20),file,sha256:sha(img)})
 }
}
for(const path of ['captures/everyday.png','checks/today/RESULTS.md','artifacts/final-evidence.md']){
 if(existsSync(resolve(root,path)))evidence.artifacts.push({path,sha256:sha(read(path))})
}
writeFileSync(resolve(root,'artifacts/evidence.json'),JSON.stringify(evidence,null,2)+'\n')
console.log(captures.length,'native-size PNGs across four versions')
