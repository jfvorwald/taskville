import { chromium } from '../../../../apps/web/node_modules/playwright/index.mjs'
import { dirname,resolve } from 'node:path'
import { fileURLToPath,pathToFileURL } from 'node:url'
import { strict as assert } from 'node:assert'
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
const browser=await chromium.launch({args:['--enable-unsafe-swiftshader','--use-angle=swiftshader']})
try {
 for (const id of process.argv.slice(2)) {
   const here=pathToFileURL(resolve(root,id+'.html')).href
   const p=await browser.newPage({offline:true,viewport:{width:1440,height:900},reducedMotion:'reduce'})
   const errors=[]
   p.on('pageerror',e=>errors.push(e.message))
   p.on('request',r=>{if(!r.url().startsWith('file:'))errors.push('Unexpected request')})
   await p.goto(here+'?t=30&paused=1')
   assert.ok(await p.evaluate(()=>window.study.ready))
   const panel=p.getByRole('dialog')
   const command=async key=>p.keyboard.press(key)
   await command('l')
   assert.equal(await panel.locator('.row').count(),6)
   await command('1')
   const exact=JSON.parse(await panel.locator('pre').textContent())
   assert.equal(exact.command,'pnpm test -- canopy')
   assert.equal(exact.description,'Check the canopy samples')
   await panel.getByRole('button',{name:'Allow once'}).click()
   assert.match(await p.getByRole('status').innerText(),/Nothing was sent/)
   await command('2')
   assert.match(await panel.innerText(),/Only the session/)
   assert.equal(await panel.locator('.allow').count(),0)
   await command('h')
   assert.match(await panel.innerText(),/Add windward color samples/)
   await command('Escape')
   await p.locator('.tag[data-index="1"]').click()
   assert.match(await panel.innerText(),/\/synthetic\/kite-fen\/src\/.*canopy-layer\.ts/)
   await command('Escape')
   await p.getByRole('button',{name:'Settings'}).click()
   await panel.getByRole('button',{name:'Privacy'}).click()
   await command('1')
   assert.doesNotMatch(await p.locator('body').innerText(),/canopy|windward|ridge-notes|tidepool|Allow once\nDeny/)
   assert.equal(await panel.locator('.allow').count(),0)
   await command('Escape')
   await p.evaluate(()=>window.study.seek(50))
   assert.match(await p.locator('body').innerText(),/Turn failed/)
   await p.goto(here+'?t=30&studios=1&paused=1')
   for(const k of ['1','2','l','h']){
     await command(k)
     assert.doesNotMatch(await p.locator('body').innerText(),/pnpm|canopy|windward|ridge-notes|tidepool|\/synthetic|allow|deny|open session|claude code|codex/ig)
   }
   await command('l')
   assert.equal(await panel.locator('.row').count(),7)
   assert.deepEqual(errors,[])
   console.log(id,'passed offline selection, exact input, no-op action, unknown request, hotkeys, history, privacy, failure and restricted watch routes')
   await p.close()
 }
} finally {await browser.close()}
