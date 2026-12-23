import { chromium } from '../../../../apps/web/node_modules/playwright/index.mjs'
import { dirname,resolve } from 'node:path'
import { fileURLToPath,pathToFileURL } from 'node:url'
import { strict as assert } from 'node:assert'
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
const b=await chromium.launch()
try{
 const p=await b.newPage({viewport:{width:1440,height:900},offline:true})
 const failures=[]
 p.on('pageerror',e=>failures.push(e.message))
 p.on('requestfailed',r=>failures.push(r.url().split('/').at(-1)))
 await p.goto(pathToFileURL(resolve(root,'index.html')).href)
 const list=process.argv.length>2?process.argv.slice(2):['today','A','B','C']
 await p.keyboard.press('f')
 for(const tab of list){
   await p.keyboard.press(tab==='today'?'0':tab.toLowerCase())
   await p.locator('#frame').evaluate(i=>i.decode())
   assert.deepEqual(await p.locator('img').boundingBox(),{x:0,y:0,width:1440,height:900})
   assert.equal(await p.locator('img').getAttribute('src'),'captures/'+tab+'/everyday.png')
 }
 await p.keyboard.press('Escape')
 for(const tab of list){
   await p.locator('select').selectOption('everyday')
   await p.locator('[data-id="'+tab+'"]').click()
   const cases=await p.locator('option').evaluateAll(e=>e.map(v=>v.value))
   for(const name of cases){
     if(tab==='today'&&name==='studios')continue
     await p.locator('select').selectOption(name)
     const image=await p.locator('#frame').evaluate(async i=>{await i.decode();return [i.getAttribute('src'),i.clientWidth===i.naturalWidth&&i.clientHeight===i.naturalHeight]})
     assert.deepEqual(image,['captures/'+tab+'/'+name+'.png',true])
   }
   console.log(tab,'native switches, full frame and capture links passed')
 }
 await p.setViewportSize({width:390,height:844})
 await p.locator('#size').click()
 assert.ok((await p.locator('#frame').boundingBox()).width<=390)
 assert.deepEqual(failures,[])
}finally{await b.close()}
