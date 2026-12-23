// Spot-check actual playback, input and a discontinuity. No timing measurements.
import { chromium } from '../../../../apps/web/node_modules/playwright/index.mjs'
import { strict as assert } from 'node:assert'
import { dirname,resolve } from 'node:path'
import { fileURLToPath,pathToFileURL } from 'node:url'
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
const b=await chromium.launch({args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']})
try{
 for(const id of process.argv.slice(2)){
   const p=await b.newPage({offline:true,viewport:{width:1440,height:900}})
   const url=pathToFileURL(resolve(root,id+'.html')).href
   const errors=[]
   p.on('pageerror',e=>errors.push(e.message))
   await p.goto(url+'?t=1.3&paused=1')
   const where=()=>p.evaluate(()=>window.study.sample().find(a=>a.id==='11:52:00').x)
   const start=await where()
   await p.keyboard.press('Space')
   await p.waitForFunction(()=>window.study.time>2.45)
   assert.notEqual(await where(),start)
   assert.match(await p.locator('.tag[data-index="0"]').innerText(),/canopy-index/)
   await p.evaluate(()=>window.study.seek(23.6))
   await p.locator('.play').click()
   await p.waitForFunction(()=>window.study.time>24.3)
   const stop=await where()
   await p.waitForFunction(()=>window.study.time>25)
   assert.equal(await where(),stop)
   assert.match(await p.locator('.tag[data-index="0"]').innerText(),/pnpm test -- canopy/)
   await p.evaluate(()=>window.study.seek(30))
   if(id==='C'){
     await p.locator('[data-time="12"]').click()
     assert.equal(await p.evaluate(()=>window.study.time),12)
     assert.equal(await p.locator('.tag.ask').count(),0)
   }
   await p.emulateMedia({reducedMotion:'reduce'})
   await p.evaluate(()=>window.study.seek(2))
   await p.waitForFunction(()=>window.study.sample().find(a=>a.id==='11:52:00').way==='At Archives')
   const early=await where()
   await p.evaluate(()=>window.study.seek(19))
   assert.equal(await where(),early)
   assert.deepEqual(errors,[])
   console.log(id,'observed live travel, a held stop, reduced travel and no page errors')
   await p.close()
 }
}finally{await b.close()}
