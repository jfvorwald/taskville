import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { deepStrictEqual, ok } from 'node:assert'

const root=process.argv[2]
const cases={ everyday:[1440,900], quiet:[1440,900], busy:[1440,900],
  night:[1440,900], selected:[1440,900], monitor:[2560,1440], phone:[390,844], compact:[480,360],
  empty:[1440,900], 'walk-1':[1440,900], 'walk-2':[1440,900], 'walk-3':[1440,900], blur:[1440,900] }
const errors=[]
for(const id of process.argv.slice(3)){
  const unique=new Map()
  for(const [name,size] of Object.entries(id==='today'?cases:{...cases,studios:[1440,900]})){
    const file=join(root,id,name+'.png')
    try {
      ok(existsSync(file),'missing')
      const buf=readFileSync(file)
      ok(buf.subarray(0,8).toString('hex')==='89504e470d0a1a0a' && buf.toString('ascii',12,16)==='IHDR','bad png')
      deepStrictEqual([buf.readUInt32BE(16),buf.readUInt32BE(20)],size)
      ok(buf.subarray(-8).toString('hex')==='49454e44ae426082','incomplete')
      const hash=createHash('sha256').update(buf).digest('hex')
      ok(!unique.has(hash),'duplicate of '+unique.get(hash))
      unique.set(hash,file)
    }catch(e){errors.push(file+' '+e.message)}
  }
  console.log(id,unique.size,'distinct captures')
}
if(errors.length){console.error(errors.join('\n'));process.exitCode=1}
