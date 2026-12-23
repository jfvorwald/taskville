import * as T from 'three'
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js'

// Screen anchors select ground coordinates on one orthographic plane.
// Buildings stay in world space. Only the little figures walk.
export const names=['Dispatch','Archives','Workshop','Test Lab','Review','Security']
export const ink=['#82e2ff','#bfadff','#91e4cc']
export function miniature(canvas,street,night) {
 const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true,powerPreference:'low-power',preserveDrawingBuffer:true})
 renderer.setPixelRatio(Math.min(devicePixelRatio,1.65))
 renderer.shadowMap.enabled=true
 renderer.shadowMap.type=T.PCFShadowMap
 const world=new T.Scene(), camera=new T.OrthographicCamera(-720,720,450,-450,1,6000)
 const yaw=street?0:Math.PI/4, sin=street?.431:.536, cos=Math.sqrt(1-sin*sin)
 const ox=720, oy=street?420:484
 const dx=Math.sin(yaw),dz=Math.cos(yaw)
 const ground=(x,y,h=0)=>new T.Vector3((x-ox)*dz+(y-oy)*dx/sin,h,-(x-ox)*dx+(y-oy)*dz/sin)
 camera.position.set(2300*dx*cos,2300*sin,2300*dz*cos)
 camera.lookAt(0,0,0)
 function resize(width,height,s) {
   renderer.setSize(width,height,false)
   camera.left=-width/s/2;camera.right=width/s/2
   camera.top=oy;camera.bottom=oy-height/s;camera.updateProjectionMatrix()
 }
 const root=new T.Group();world.add(root)
 const group=(parent,x=0,y=0,z=0)=>{const g=new T.Group();g.position.set(x,y,z);parent.add(g);return g}
 const at=(x,y,angle=0)=>{let g=group(root);g.position.copy(ground(x,y));g.rotation.y=angle;return g}
 const mats=new Map(),geos=new Map()
 function mat(c,lit=true) {
   const key=c+'-'+lit
   if(!mats.has(key))mats.set(key,lit?new T.MeshStandardMaterial({color:c,roughness:.76,metalness:.15}):new T.MeshBasicMaterial({color:c}))
   return mats.get(key)
 }
 function mesh(g,geo,c,x,y,z,lit=true){
   const m=new T.Mesh(geo,typeof c==='string'?mat(c,lit):c)
   m.castShadow=lit;m.receiveShadow=lit
   m.position.set(x,y,z);g.add(m);return m
 }
 const unit=new T.BoxGeometry(1,1,1)
 function box(g,x,y,z,w,h,d,c,r=0,lit=true){
   let shape=unit
   if(r>0){
     const k=[w,h,d,r].join('_')
     if(!geos.has(k))geos.set(k,new RoundedBoxGeometry(w,h,d,1,r))
     shape=geos.get(k)
   }
   const m=mesh(g,shape,c,x,y,z,lit)
   if(!r)m.scale.set(w,h,d)
   return m
 }
 const bulb=(g,x,y,z,w,h,d,c=ice)=>box(g,x,y,z,w,h,d,c,0,false)
 function cyl(g,x,y,z,rt,rb,h,c,segments=12,lit=true){
   return mesh(g,new T.CylinderGeometry(rt,rb,h,segments),c,x,y,z,lit)
 }
 function lampTex(){
   const b=document.createElement('canvas');b.width=b.height=128
   const q=b.getContext('2d'),l=q.createRadialGradient(64,64,0,64,64,64)
   ;[1,.72,.34,.13,.032,0].forEach((a,i)=>l.addColorStop([0,.19,.39,.6,.8,1][i],'rgba(255,255,255,'+a+')'))
   q.fillStyle=l;q.fillRect(0,0,128,128)
   return new T.CanvasTexture(b)
 }
 const spot=lampTex(),plane=new T.PlaneGeometry(1,1)
 function pool(g,x,y,z,w,d,color='#061023',a=.85){
   const m=mesh(g,plane,new T.MeshBasicMaterial({map:spot,color,transparent:true,opacity:a,depthWrite:false,
    blending:color==='#061023'?T.NormalBlending:T.AdditiveBlending}),x,y,z,false)
   m.scale.set(w,d,1);m.rotation.x=-Math.PI/2;m.renderOrder=1;return m
 }
 function halo(g,x,y,z,size,c,a=.2){
   const m=new T.Sprite(new T.SpriteMaterial({map:spot,color:c,opacity:a,transparent:true,depthWrite:false,blending:T.AdditiveBlending}))
   m.position.set(x,y,z);m.scale.set(size,size,1);g.add(m);return m
 }
 const wall='#495a79',wall2='#30405d',side='#19263e',rim='#687997',dark='#192b47',black='#0e2038',glass='#214665'
 const ice='#92edff',blue='#43c9fa',milk='#d5f6ff',warm='#ffe4af',curb='#647995',slab='#526887'
 const sky=new T.HemisphereLight('#d3e2ff','#7186b6',1.54);world.add(sky)
 function sun(x,y,z,col,v){
   const a=new T.DirectionalLight(col,v);a.position.set(x,y,z);world.add(a);return a
 }
 const key=sun(-330,720,360,'#fff2e8',2.13),edge=sun(140,230,-630,'#98beff',1.76)
 key.castShadow=true
 Object.assign(key.shadow.camera,{left:-935,right:935,top:890,bottom:-890,near:1,far:1950})
 key.shadow.mapSize.set(2048,2048);key.shadow.bias=-.00018;key.shadow.normalBias=1.2;key.shadow.radius=3
 function setNight(value){
   sky.intensity=value?.6:1.19;key.intensity=value?.56:1.8;edge.intensity=value?.98:1.71
   key.color.set(value?'#90adff':'#fff2e5')
 }
 setNight(night)
 function lamp(g,x,z,rot=0){
   const a=group(g,x,0,z);a.rotation.y=rot
   cyl(a,0,3,0,4.5,6,6,dark,8)
   box(a,0,23,0,3.8,42,4,side,.6)
   box(a,0,45,1,7,4,12,dark,1)
   bulb(a,0,41,4,6,4,6,milk);halo(a,0,41,5,35,blue,.43)
   pool(a,0,1,13,66,82,blue,.16)
 }
 function tree(g,x,z,h=1){
   const a=group(g,x,0,z);a.scale.setScalar(h)
   box(a,0,2,0,28,5,28,rim,2)
   box(a,0,15,0,6,26,6,black,1)
   box(a,0,34,0,24,25,24,'#216268',3)
   box(a,1,50,-1,20,16,20,'#39857f',3)
   pool(a,0,.6,0,65,62)
 }
 function stripe(g,x,z,l,dir){
   const a=group(g,x,.12,z);a.rotation.y=dir?Math.PI/2:0
   box(a,0,0,0,l,.3,1.2,'#8494ae')
 }
 function crossing(g,x,z,dir){
   const a=group(g,x,.3,z);a.rotation.y=dir?Math.PI/2:0
   for(let j=-3;j<=3;j++)box(a,j*8,0,0,4.5,.4,25,'#7989a0')
 }
 function base(g,w,d,l=0){
   box(g,0,-19+l,0,w,36,d,side,5)
   box(g,0,-6+l,0,w+.8,10,d+.8,'#415677',2)
   box(g,0,-1.5+l,0,w-2,3,d-2,'#394b68',1)
   for(let s of [-1,1]){
     box(g,0,l,s*(d/2-4),w-6,1,1.5,curb)
     box(g,s*(w/2-4),l,0,1.5,1,d-6,curb)
     for(let j=-1;j<=1;j++)
       bulb(g,j*w*.34,-14,s*d/2,30,1.5,1,'#569cbc')
   }
 }
 if(!street){
   // Local soft contact on the supporting plane, no screen-space pass.
   const tex=document.createElement('canvas');tex.width=tex.height=512
   const ctx=tex.getContext('2d')
   ctx.filter='blur(17px)';ctx.fillStyle='#010819';ctx.fillRect(47,47,418,418)
   const sh=mesh(root,plane,new T.MeshBasicMaterial({map:new T.CanvasTexture(tex),transparent:true,opacity:.83,depthWrite:false}),-4,-52,5,false)
   sh.scale.set(1080,1080,1);sh.rotation.x=-Math.PI/2
   base(root,856,856)
   for(let a=-350;a<420;a+=70){
     for(const turn of [0,1]){
       const r=group(root);r.rotation.y=turn*Math.PI/2
       box(r,a,.08,0,.85,.14,842,'#344862')
     }
   }
   for(let side of [-1,1]){
     for(const rot of [0,1]){
       const b=group(root);b.rotation.y=rot*Math.PI/2
       box(b,side*147,.18,0,86,.25,840,'#2a3a57')
       for(const lane of [108,186]) stripe(b,side*lane,0,840,true)
       for(let k=-390;k<=395;k+=34) if(Math.abs(Math.abs(k)-145)>45)box(b,side*147,.35,k,2,.18,15,'#71829d')
       for(let k of [-210,85])crossing(b,side*147,k,false)
     }
   }
   for(let i of [-1,1])for(let j of [-1,1])box(root,i*147,.37,j*147,80,.21,80,'#2a3a57')
   box(root,0,3,0,143,6,143,curb,3)
   box(root,0,6,0,131,4,131,wall2,2)
   box(root,0,19,0,47,28,47,side,2)
   box(root,0,35,0,40,6,40,glass,1)
   bulb(root,0,39,0,29,2,29,ice);bulb(root,0,24,24,2,16,1,blue);bulb(root,24,24,0,1,16,2,blue);pool(root,0,8.4,0,150,145,blue,.25)
   halo(root,0,41,0,92,blue,.41)
   for(const [x,z] of [[-388,192],[401,-198],[102,96],[-89,-91],[-401,-153],[183,392],[394,127],[-112,-380]])lamp(root,x,z)
   for(const [x,z] of [[362,156],[374,-146],[-372,152],[156,356],[-96,-378],[-365,-98]])tree(root,x,z,.92)
 }else{
   const shore=at(720,259);base(shore,1376,331)
   const water=at(720,453)
   box(water,0,-98,0,1376,21,987,'#173453',5)
   for(let i=0;i<65;i++){
     const u=Math.sin(i*223)*641, v=Math.cos(i*63)*455
     box(water,u,-87,v,12+i%7*5,.4,2,i%6?'#2d5c75':'#396986')
   }
   for(let i=-2;i<3;i++){
     box(shore,i*224,2,10,202,5,204,'#455777',3)
     box(shore,i*224,-55,126,150,57,68,side)
   }
   for(let i=-2;i<=2;i++)stripe(shore,0,i*58,1360)
   for(const [streetNo,level] of [403,604].entries()){
     const row=at(720,level)
     base(row,1384,361)
     const c=streetNo===0?'#69c8e4':'#a494f0'
     box(row,0,.19,0,1371,.23,245,'#273b58')
     for(let x=-640;x<=640;x+=78){
       box(row,x,.5,0,29,.3,1.8,'#526889')
       box(row,x,-45,159,31,51,26,side)
     }
     for(let j=-3;j<=3;j++){
       box(row,j*192,-39,169,102,40,20,black,3)
       for(let k of [-1,1])bulb(row,j*192+k*20,-39,180,9,2,1,'#598499')
       box(row,j*192,-60,170,124,3,24,side)
       pool(row,j*192,-78,194,185,112,c,.24)
     }
     for(const x of [-594,585]){
       const bay=group(row,x,0,163)
       box(bay,0,-14,0,127,30,64,side,3)
       box(bay,0,1,0,129,4,65,wall,2)
       for(const i of [-1,1])tree(bay,i*28,0,.82)
       lamp(bay,0,12)
     }
     for(const lane of [-155,155]) {
       box(row,0,.4,lane,1360,1,10,side)
       bulb(row,0,1,lane,1360,.5,2,c)
     }
     for(let i=-14;i<=14;i++){
       box(row,45*i,.2,0,1,.4,301,'#354561')
       box(row,45*i,.5,110,18,.5,2,'#7b90a7')
     }
     for(let x=-470;x<=620;x+=215) {
       stripe(row,x,0,300,true);stripe(row,x+30,0,300,true)
       for(const z of [-127,133])crossing(row,x+15,z,true)
     }
     for(const x of [-656,654])for(const z of [-132,134]) lamp(row,x,z)
     for(let i=-2;i<=2;i++)bulb(row,i*275,-19,180.5,80,2,1,c)
   }
   for(let i=-2;i<=2;i++){
     const g=at(715+i*226,303)
     box(g,0,-6,0,66,13,140,slab,2)
     for(const x of [-32,32]){box(g,x,6,0,3,10,140,side);bulb(g,x,12,0,2,1,120,ice)}
     const fg=at(715+i*226,503)
     box(fg,0,-5,0,52,12,126,wall2,2)
     for(const x of [-23,23])bulb(fg,x,2,0,1,1,120,ice)
   }
   for(let x of [42,242,463,716,935,1180,1375]){tree(shore,x-720,42+35*Math.cos(x),.92+.2*Math.sin(x));if(x%2===0)lamp(shore,x-690,99)}
 }
 function footing(a,w,d){
   pool(a,0,1,0,w*2,d*2)
   box(a,0,2,0,w+25,4,d+24,curb,2)
   box(a,0,5,0,w+20,4,d+20,slab,2)
   pool(a,0,7.3,0,w*1.85,d*1.85,'#061023',.99)
   box(a,0,10,0,w+4,8,d+4,side,2)
 }
 function windows(g,x,y,z,cols,rows,step=17,mode=0){
   const a=group(g,x,y,z);a.rotation.y=mode*Math.PI/2
   for(let i=0;i<cols;i++)for(let j=0;j<rows;j++){
     const u=(i-(cols-1)*.5)*step, v=j*23
     box(a,u,v,0,9,15,2,dark)
     const n=(5*i+3*j+cols+mode)%8
     if(n<=3)bulb(a,u,v,1.4,6,11,1,n===0?warm:n===1?blue:milk)
     else box(a,u,v,1.4,7,12,1,glass)
   }
 }
 function door(g,x,z,scale=1){
   const a=group(g,x,7,z);a.scale.setScalar(scale)
   box(a,0,18,0,28,36,4,dark)
   box(a,0,16,2,21,31,2,glass)
   bulb(a,0,16,3,1.5,29,1,ice)
   box(a,0,36,4,34,3,13,rim)
   bulb(a,0,34,8,31,2,1,ice)
   pool(a,0,.7,14,91,102,blue,.42)
   halo(a,0,24,8,63,blue,.27)
   const light=new T.PointLight('#74d9ff',1800,95,2)
   light.position.set(0,20,17);a.add(light)
 }
 function roof(g,y,w,d){
   box(g,0,y,0,w+5,7,d+5,wall,1.5)
   box(g,0,y+3,0,w-5,2,d-5,side)
   box(g,0,y+4,0,w-14,1,d-14,wall2)
 }
 function tower(g) {
   footing(g,100,94)
   box(g,0,89,0,94,160,88,wall2,3)
   box(g,8,99,3,72,180,76,wall,2)
   box(g,-28,97,44,24,164,3,side)
   bulb(g,-31,100,46,4,154,1,blue)
   windows(g,13,68,44,2,5,19);windows(g,47,76,0,3,4,18,1)
   box(g,49,93,30,4,154,8,dark)
   halo(g,-31,117,51,88,blue,.21);roof(g,186,87,86)
   box(g,4,194,0,54,8,52,side,2)
   bulb(g,4,199,0,36,2,36,ice)
   box(g,4,204,0,27,10,27,glass,2)
   cyl(g,4,226,0,1,2,38,rim)
   bulb(g,4,247,0,4,5,4,ice);halo(g,4,247,0,30,blue,.43)
   door(g,8,44,1.15)
   box(g,55,28,-9,30,48,54,wall2,1)
   windows(g,70,31,-9,2,1,20,1)
 }
 function library(g) {
   footing(g,134,100)
   box(g,0,58,0,126,100,96,wall2,2)
   for(let i=0;i<3;i++){
     let y=31+i*33
     box(g,0,y,0,129,22,98,glass)
     windows(g,-5,y,49,6,1,17)
     windows(g,65,y,0,4,1,19,1)
     box(g,0,y+15,0,140,7,107,rim,1.5)
   }
   for(let x of [-58,-24,26,57])box(g,x,62,54,6,103,6,wall)
   roof(g,117,139,107)
   for(let i=0;i<3;i++)box(g,0,123+i*4,0,105-i*12,5,80-i*14,i%2?side:wall,1)
   door(g,1,57)
 }
 function factory(g) {
   footing(g,157,112)
   box(g,0,42,0,154,72,103,wall,3)
   box(g,0,79,0,159,7,109,side,1)
   for(let i=-1;i<=1;i++){
     const a=group(g,i*50,84,0)
     box(a,-2,6,0,42,17,96,wall2)
     box(a,17,12,0,4,25,99,glass)
     for(let j=-2;j<=2;j++)bulb(a,19,14,j*17,1,13,12,j%2?blue:ice)
     box(a,-3,14,0,56,6,107,rim,1).rotation.z=.42
   }
   for(let i of [-44,4]){
     box(g,i,32,52,42,48,4,dark)
     for(let j=0;j<6;j++)box(g,i,13+j*7,55,35,6,2,j===4?glass:wall2)
     bulb(g,i,53,55,33,2,2,ice)
     box(g,i,57,57,46,4,14,side)
   }
   windows(g,77,33,-3,5,2,16,1);door(g,48,51)
   box(g,-60,85,-39,22,145,22,side,2)
   box(g,-60,158,-39,26,6,26,rim,1)
   bulb(g,-60,145,-39,23,3,23,ice)
 }
 function lab(g){
   footing(g,110,100)
   box(g,0,30,0,110,50,96,wall2,3)
   roof(g,56,110,98)
   windows(g,55,32,0,4,1,18,1)
   door(g,-14,48)
   cyl(g,0,62,0,45,48,9,side,16)
   cyl(g,0,68,0,43,44,3,ice,16,false)
   mesh(g,new T.SphereGeometry(42,16,7,0,Math.PI*2,0,Math.PI/2),new T.MeshStandardMaterial({color:'#36759d',flatShading:true,metalness:.45,roughness:.47}),0,69,0)
   for(let i=0;i<3;i++){
     const a=group(g,0,69,0);a.rotation.y=i*Math.PI/3
     mesh(a,new T.TorusGeometry(42,1.6,5,20,Math.PI),rim,0,0,0)
   }
   cyl(g,0,111,0,8,12,4,side)
   bulb(g,0,114,0,6,2,6,ice)
 }
 function review(g){
   footing(g,113,98)
   box(g,0,45,0,107,73,92,wall,3)
   box(g,0,62,0,110,28,94,glass)
   windows(g,0,62,48,5,1,20);windows(g,55,62,0,4,1,19,1)
   roof(g,82,115,98);door(g,19,47)
   box(g,-8,97,-3,17,25,15,side,1)
   const lens=group(g,-8,110,-3);lens.rotation.z=-.28;lens.rotation.x=.24
   cyl(lens,0,0,0,40,17,20,wall2,12)
   cyl(lens,0,11,0,41,40,3,ice,12,false)
   cyl(lens,0,13,0,39,39,3,glass,12)
   cyl(lens,0,24,0,2,3,23,rim)
   cyl(lens,0,37,0,5,5,4,milk,8,false)
 }
 function gate(g){
   footing(g,122,82)
   for(let x of [-45,45]){
     box(g,x,40,0,38,65,73,wall2,2)
     box(g,x,69,0,43,14,77,glass,2)
     box(g,x,80,0,47,9,81,rim,2)
     bulb(g,x,69,39,28,3,1,ice)
     bulb(g,x+22,69,0,1,3,57,blue)
     box(g,x,37,37,16,44,3,side)
   }
   box(g,0,59,0,57,17,54,wall,2);bulb(g,0,52,28,52,2,1,ice)
   for(let i=-2;i<=2;i++)box(g,i*10,29,7,4,45,4,side)
   box(g,0,49,30,22,22,5,dark,3);bulb(g,0,48,33,9,7,1,milk)
   mesh(g,new T.TorusGeometry(3,1.2,4,10,Math.PI),ice,0,52,33,false)
 }
 const coords=street?[[573,259],[337,259],[1037,259],[801,259],[1270,259],[116,259]]:[[720,268],[480,363],[958,359],[287,482],[1156,482],[720,688]]
 const shapes=[tower,library,factory,lab,review,gate]
 coords.forEach(([x,y],i)=>{
   const a=at(x,y,street?-.37:0)
   if(street)a.scale.setScalar(i===0?.76:1.02)
   shapes[i](a)
 })
 // Batch the repeated stone, pavement, mullion and window pieces.
 root.updateMatrixWorld(true)
 const buckets=new Map()
 root.traverse(m=>{if(m.geometry!==unit)return
   if(!buckets.has(m.material))buckets.set(m.material,[])
   buckets.get(m.material).push(m)})
 for(let [material,parts] of buckets){
   const batch=new T.InstancedMesh(unit,material,parts.length)
   parts.forEach((m,i)=>{batch.setMatrixAt(i,m.matrixWorld);m.removeFromParent()})
   batch.castShadow=parts[0].castShadow;batch.receiveShadow=batch.castShadow;root.add(batch)
 }

 const actors=new Map()
 const ringGeo=new T.RingGeometry(28,30,40)
 function actor(k,team,small){
   const p=group(world),suit=group(p)
   const c=ink[team],s=team===0?'#469fc3':team===1?'#927bce':'#58b395'
   const shell=small?'#b7f6e0':team===0?'#bbebff':'#e1d2ff'
   const white=mat(shell,false),satin=new T.MeshStandardMaterial({color:shell,emissive:shell,emissiveIntensity:.48,roughness:.45})
   const visor=mat('#102039',false)
   const limb=(g,x,y,z,w,h,d,m,r=1.5)=>box(g,x,y,z,w,h,d,m,r)
   const plate=(g,x,y,z,w,h,d)=>limb(g,x,y,z,w,h,d,white)
   const legs=[],arms=[]
   for(let i of [-1,1]){
     const leg=group(suit,i*6.4,21,0);legs.push(leg)
     limb(leg,0,-9,0,9,18,10,s,1)
     plate(leg,0,-9,0,10,11,11)
     limb(leg,0,-17,1.1,11,8,15,satin,1.8)
     limb(leg,0,-19,1,11,3.5,15,white,1)
     const arm=group(suit,i*15,39,0);arms.push(arm)
     limb(arm,0,-8,0,7,18,11,satin)
     limb(arm,0,-12,0,7.6,4,11.5,s)
     plate(arm,0,-17,0,8,6.5,10)
   }
   limb(suit,0,30,0,23,24,16,satin,3)
   limb(suit,0,20,0,23,5,17,s)
   limb(suit,0,33,8,14,9,2,visor,1)
   bulb(suit,0,34,9.2,8,2,1,c)
   limb(suit,0,42,0,17,7,13,side)
   const head=group(suit,0,56,0)
   limb(head,0,0,0,34,28,28,satin,4)
   limb(head,0,-1,10,31,19,10,visor,3)
   for(let i of [-1,1]){
     limb(head,i*16,0,0,5,14,13,s,1.8)
     plate(head,i*18.5,.5,1,2,9,7)
     limb(head,i*6,-.9,15.2,3,7,1,white,1)
   }
   plate(head,0,13,0,14,3,17)
   if(small){limb(head,7,18,0,2,10,2,c);plate(head,7,24,0,5,5,5)}
   // Inverted hulls are attached to the actual parts and follow the joints.
   const edgeInk=new T.MeshBasicMaterial({color:'#061328',side:T.BackSide})
   const lightInk=new T.MeshBasicMaterial({color:'#e8faff',side:T.BackSide})
   const parts=[]
   suit.traverse(m=>{if(m.isMesh&&m.geometry!==unit&&m.material!==visor)parts.push(m)})
   for(const m of parts){
     const extent=m.geometry.parameters
     if(extent.width<6||extent.height<5)continue
     for(const [material,thickness] of [[edgeInk,2.35],[lightInk,1.18]]){
       const o=new T.Mesh(m.geometry,material)
       o.scale.set(1+2*thickness/extent.width,1+2*thickness/extent.height,1+2*thickness/extent.depth)
       m.add(o)
     }
   }
   const ring=mesh(p,ringGeo,mat(c,false),0,2,0,false);ring.rotation.x=-Math.PI/2
   pool(p,0,1.5,0,96,86,'#061023',1);pool(p,0,1.65,0,62,56,'#061023',.9)
   const glow=pool(p,0,1.9,0,112,114,'#ff9b37',.55)
   const flag=group(p,25,72,0)
   limb(flag,0,0,0,22,24,6,mat('#ffb350',false),4)
   limb(flag,0,2.7,3.1,3.3,9,1,visor,.7)
   limb(flag,0,-5.2,3.1,3.6,3.6,1,visor,.7)
   p.scale.setScalar(small?.77:1)
   suit.rotation.y=team===0?-.2:.27
   p.rotation.y=yaw
   const obj={p,suit,legs,arms,ring,glow,flag,head,c}
   actors.set(k,obj);return obj
 }
 // A route is a representation of the recorded call, never predicted progress.
 const dots=[]
 for(let i=0;i<16;i++){
   const a=cyl(world,0,0,0,2.5,2.5,1,ice,8,false)
   a.visible=false;dots.push(a)
 }
 const marks=[]
 for(const i of [-1,1]){
   const a=bulb(world,0,0,0,17,1,3,ice);a.visible=false;marks.push(a)
 }
 function draw(people,t,reduce,focus){
   actors.forEach(a=>a.p.visible=false)
   for(const d of [...dots,...marks])d.visible=false
   for(let {a,x,y,moving,to,team,scale} of people){
     const m=actors.get(a.key)||actor(a.key,team,a.parent)
     m.p.visible=true
     m.p.position.copy(ground(x,y,1.5))
     m.p.scale.setScalar(scale*(a.parent?.77:1))
     m.flag.visible=m.glow.visible=!!a.need
     m.ring.material=mat(a.need?'#ffb654':focus===a.key?'#ffffff':m.c,false)
     m.ring.scale.setScalar(focus===a.key?1.3:1)
     const v=moving&&!reduce?Math.sin(t*11):0
     m.suit.position.y=Math.abs(v)*2.2
     m.suit.rotation.y=moving?Math.sign(to[0]-x)*.94:(x>720?-.34:.34)
     m.head.rotation.y=reduce||moving||a.need?0:Math.sin((t+parseInt(a.key.slice(-2)))*.7)*.11
     m.legs.forEach((limb,i)=>limb.rotation.x=(i?1:-1)*v*.52)
     m.arms.forEach((limb,i)=>limb.rotation.x=(i?-1:1)*v*.53-(!reduce&&a.details?.phase==='running'&&!a.need&&i?.19+.13*Math.sin(t*3):0))
     if(moving){
       const end=ground(...to,8), start=m.p.position.clone();start.y=8
       const d=end.clone().sub(start), len=d.length(), n=Math.min(dots.length,Math.floor(len/16))
       if(len>50){
         for(let i=2;i<n;i++){dots[i].visible=true;dots[i].position.copy(start).lerp(end,i/n)}
         marks.forEach((o,i)=>{o.position.copy(end);o.rotation.y=Math.atan2(-d.z,d.x)+(i?.56:-.56);o.translateX(-6);o.visible=true})
       }
     }
   }
   renderer.render(world,camera)
 }
 return {draw,resize,setNight}
}
