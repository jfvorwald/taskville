// Native screenshot cross-sections through both helmet edges. Do not
// interpret these six samples per person as a test of every animated pixel.
import { chromium } from '../../../../apps/web/node_modules/playwright/index.mjs'
import { resolve,dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFileSync,writeFileSync } from 'node:fs'
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
const b=await chromium.launch()
try{
 const p=await b.newPage({offline:true})
 for(const id of process.argv.slice(2)){
   const record=JSON.parse(readFileSync(resolve(root,'checks',id,'capture.json')))
   const output={}
   for(const name of ['everyday','night']){
     const src='data:image/png;base64,'+readFileSync(resolve(root,'captures',id,name+'.png')).toString('base64')
     const people=record.cases[name].people
     if(!people)throw Error('Missing coordinates')
     output[name]=await p.evaluate(async ({src,people})=>{
       const img=new Image();img.src=src;await img.decode()
       const c=document.createElement('canvas');c.width=img.naturalWidth;c.height=img.naturalHeight
       const ctx=c.getContext('2d');ctx.drawImage(img,0,0)
       const data=ctx.getImageData(0,0,c.width,c.height).data
       function pixel(x,y){
         let off=4*(y*c.width+x)
         const rgb=[data[off],data[off+1],data[off+2]]
         const lin=rgb.map(v=>v/255<=.04045?v/3294.6:Math.pow((v/255+.055)/1.055,2.4))
         return {x,y,hex:rgb.map(z=>z.toString(16).padStart(2,'0')).join(''),L:.2126*lin[0]+.7152*lin[1]+.0722*lin[2]}
       }
       return people.map(a=>{
         const unit=a.height/70,rows=[]
         for(const side of [-1,1]){
           for(const dy of [48,52,56]){
             const y=Math.round(a.y-dy*unit)
             // Find the light shell at the outside of the head, then compare
             // it with actual background several pixels beyond the silhouette.
             const scan=Array.from({length:Math.ceil(14*unit)},(_,i)=>pixel(Math.round(a.x)+side*(Math.round(26*unit)-i),y))
             const inside=scan.find(v=>v.L>.52)||scan.reduce((a,b)=>a.L>b.L?a:b)
             const beyond=pixel(Math.round(a.x)+Math.round(27*unit)*side,y)
             rows.push({inside:inside.hex,outside:beyond.hex,x:inside.x,beyond:beyond.x,y,contrast:+((inside.L+.05)/(beyond.L+.05)).toFixed(2)})
           }
         }
         return {agent:a.id,minimum:Math.min(...rows.map(r=>r.contrast)),rows}
       })
     },{src,people})
     console.log(id,name,output[name].map(o=>[o.agent,o.minimum]))
   }
   writeFileSync(resolve(root,'checks',id,'outline.json'),JSON.stringify(output,null,2)+'\n')
 }
}finally{await b.close()}
