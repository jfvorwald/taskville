import assert from 'node:assert/strict'
import {test} from 'node:test'
import {Robot, footPath} from './model.js'
const project = {mark:'kite', color:'#c3b4ff'}
test('the walk plants feet and holds an open hand clear of the face while waiting',()=>{
  for(const name of ['courier','pip']){
    const body = new Robot(name,project)
    for(let i=0;i<=100;i++){
      const f=i/100
      const {y,z}=footPath(f)
      assert.ok(y>=0 && Number.isFinite(z))
      if (f<=.5){assert.equal(y,0);assert.ok(Math.abs(z-(.15-.60*f))<1e-6)}
      body.pose('walk',f)
      body.root.updateMatrixWorld()
      assert.ok(body.root.getObjectByName('helmet').matrixWorld.elements.every(Number.isFinite))
    }
    body.pose('ask',0)
    body.root.updateMatrixWorld()
    const p=body.root.getObjectByName('palm-light')
    const face=body.root.getObjectByName('helmet')
    assert.ok(p.visible && p.matrixWorld.elements[12] > .32)
    assert.ok(p.matrixWorld.elements[13] > face.matrixWorld.elements[13])
    body.pose('stand',0)
    assert.equal(p.visible,false)
  }
})
