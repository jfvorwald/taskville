// Both silhouettes face +Z. Positions are in units of one Logbook figure.
import * as T from '../../../../apps/web/node_modules/three/build/three.module.js'
import {RoundedBoxGeometry} from '../../../../apps/web/node_modules/three/examples/jsm/geometries/RoundedBoxGeometry.js'

const PI = Math.PI
const vec = (x,y,z) => new T.Vector3(x,y,z)
const up = vec(0,1,0)
const shared = new Map()
function cached(key, create){
  if(!shared.has(key)) shared.set(key,create())
  return shared.get(key)
}
function paint(color,roughness=.4,metalness=.05,emission=.02){
  return cached(['paint',color,roughness,metalness,emission].join(),()=>
    new T.MeshStandardMaterial({color,roughness,metalness,emissive:color,emissiveIntensity:emission}))
}
function light(color){
  return cached('light'+color,()=>new T.MeshBasicMaterial({color,toneMapped:false}))
}
const enamel = paint('#e1effe',.34,.10,.12)
const pearl = paint('#fff3dc',.39,.06,.10)
const edge = paint('#95a8c2',.41,.28,.04)
const ink = paint('#19273b',.48,.20)
const sole = paint('#223651',.75)
const rubber = paint('#101c30',.72)
const nickel = paint('#7393ae',.29,.6)
const steel = paint('#647b9c',.35,.32,.15)
const screen = paint('#07182e',.19,.4,.25)
const optic = light('#bcfaff')
const amber = light('#ffbe50')
const warm = paint('#ff9b26',.32,.06,.38)
const leaf = paint('#eaf6ff',.7,.02,.18)

function group(parent,name='',x=0,y=0,z=0){
  const g=new T.Group()
  g.name=name
  g.position.set(x,y,z)
  parent.add(g)
  return g
}
function part(p,geo,mat,x=0,y=0,z=0,name=''){
  const m=new T.Mesh(geo,mat)
  m.name=name
  m.position.set(x,y,z)
  m.castShadow=m.receiveShadow=!mat.isMeshBasicMaterial
  p.add(m)
  return m
}
function block(p,mat,x,y,z,w,h,d,r,rotation=0){
  const geo=cached(['block',w,h,d,r].join(),()=>new RoundedBoxGeometry(w,h,d,r>.022?3:2,r))
  const b=part(p,geo,mat,x,y,z)
  b.rotation.z=rotation
  return b
}
function axis(p,mat,x,y,z,r,h,side=false){
  const geo=cached(['axis',r,h].join(),()=>new T.CylinderGeometry(r,r,h,24))
  const m=part(p,geo,mat,x,y,z)
  if(side)m.rotation.z=PI/2
  return m
}
function button(p,mat,x,y,z,r,h){
  const m=axis(p,mat,x,y,z,r,h)
  m.rotation.x=PI/2
  return m
}
function ball(p,mat,x,y,z,r){
  return part(p,cached('ball'+r,()=>new T.SphereGeometry(r,18,12)),mat,x,y,z)
}

// Successive superellipse sections give the helmet a rolled lip, the lens a crown
// and the chest a genuine taper. Width and height are full spans of each section.
function shell(p,mat,rings,n=3.5,segments=40){
  const geom=cached(['shell',rings,n,segments].join(),()=>{
    const positions=[],indices=[]
    const power=a=>Math.sign(a)*Math.abs(a)**(2/n)
    for(const [z,w,h,y=0] of rings){
      const off=positions.length/3
      for(let i=0;i<segments;i++){
        const angle=2*PI*i/segments
        positions.push(w*.5*power(Math.cos(angle)),y+h*.5*power(Math.sin(angle)),z)
        if(off){
          const a=off+i,b=off+(i+1)%segments
          indices.push(a-segments,b-segments,b,a-segments,b,a)
        }
      }
    }
    const last=positions.length/3-segments
    for(let i=1;i<segments-1;i++)indices.push(0,i+1,i,last,last+i,last+i+1)
    const g=new T.BufferGeometry()
    g.setAttribute('position',new T.Float32BufferAttribute(positions,3))
    g.setIndex(indices)
    g.computeVertexNormals()
    return g
  })
  return part(p,geom,mat)
}
function standing(p,mat,rings,n=3.2){
  const m=shell(p,mat,rings,n,28)
  m.rotation.x=-PI/2
  return m
}
function teamKit(look){
  const mint=look.mark==='lantern'
  return {
    mark:look.mark, ink:paint(mint?'#239e91':'#6256cc',.42,.1,.11),
    fabric:paint(mint?'#35b79c':'#7667e1',.65,.0,.08),
    color:paint(mint?'#6addbe':'#a59aff',.33,.05,.16),
    bright:light(mint?'#8affda':'#c6bfff')
  }
}
function insignia(p,team,x,y,z,mat){
  const g=group(p,'project mark',x,y,z)
  if(team.mark==='kite'){
    block(g,mat,0,0,0,.055,.055,.012,.005,PI/4)
  }else{
    button(g,mat,0,0,0,.03,.012).scale.z=.78
    for(let s of [-1,1])block(g,mat,0,s*.032,0,.035,.008,.01,.003)
  }
  return g
}

function helmet(head,team,pip){
  if(pip){
    shell(head,pearl,[[-.177,.22,.13],[-.169,.327,.222],[-.142,.418,.307],[-.091,.485,.358],[-.025,.51,.379],[.074,.504,.374],[.117,.488,.359],[.15,.454,.336],[.167,.412,.301],[.169,.35,.257]],3.2,52)
    shell(head,team.ink,[[.135,.411,.297],[.165,.433,.317],[.177,.421,.302],[.178,.38,.267]],3.1)
    shell(head,screen,[[.164,.403,.281],[.175,.416,.296],[.195,.389,.27],[.209,.331,.233],[.219,.223,.155],[.223,.092,.073]],3.25,52)
    for(const s of [-1,1]){
      axis(head,ink,s*.242,-.006,-.029,.092,.039,true)
      axis(head,team.color,s*.261,-.006,-.029,.079,.031,true)
      axis(head,team.ink,s*.277,-.006,-.029,.048,.009,true)
      axis(head,team.bright,s*.283,-.006,-.029,.024,.006,true)
    }
    const pin=group(head,'receiver',.114,.164,-.058)
    pin.rotation.z=-.31
    pin.rotation.x=-.2
    axis(pin,team.ink,0,.014,0,.034,.045)
    axis(pin,nickel,0,.07,0,.011,.092)
    ball(pin,team.color,0,.124,0,.036)
    ball(pin,team.bright,.011,.138,.018,.013)
  }else{
    shell(head,enamel,[[-.18,.20,.13,.012],[-.161,.298,.208,.014],[-.103,.379,.27,.015],[-.05,.40,.287,.01],[.067,.402,.291],[.128,.383,.269],[.163,.325,.232],[.169,.27,.174]],4.2,48)
    shell(head,ink,[[.075,.38,.18],[.103,.411,.197],[.126,.405,.195],[.15,.368,.182],[.164,.324,.165]],4.5)
    shell(head,screen,[[.112,.4,.165],[.133,.404,.173],[.162,.37,.16],[.181,.308,.139],[.189,.2,.111],[.192,.06,.06]],4.3)
    // The short swept vane is on one side only, like the tail of a dispatch envelope.
    for(const s of [-1,1]){
      axis(head,ink,s*.197,-.004,-.022,.077,.031,true)
      axis(head,team.ink,s*.211,-.004,-.022,.066,.025,true)
      axis(head,team.color,s*.225,-.004,-.022,.05,.012,true)
      axis(head,team.bright,s*.232,-.004,-.022,.02,.004,true)
    }
    const fin=group(head,'ear vane',.205,.015,-.055)
    fin.rotation.x=-.79
    const b=standing(fin,team.color,[[0,.032,.05],[.07,.046,.075],[.208,.029,.033],[.22,.016,.012]],3.4)
    b.rotation.y=.11
    const band=group(head,'crown',0,.004,-.02)
    block(band,team.color,0,.144,-.013,.053,.01,.168,.004)
    for(let i=-1;i<=1;i++)block(head,ink,i*.028,-.018,-.178,.012,.062,.011,.005)
  }
  const eyes=group(head,'eyes',0,pip?.001:-.001,pip?.219:.1885)
  for(const s of [-1,1]){
    const w=pip?.047:.035,h=pip?.097:.067
    const eye=shell(eyes,optic,[[-.006,w,h],[.008,w,h],[.009,w*.92,h*.94]],pip?2.42:3.6,24)
    eye.position.x=s*(pip?.077:.068)
    eye.rotation.y=s*.102
  }
  return eyes
}

function torso(g,team,pip){
  const shellMat=pip?team.color:enamel
  const w=pip?.292:.272
  standing(g,rubber,[[-.06,.14,.12],[-.038,.192,.142],[.028,.189,.142],[.082,.156,.127]])
  standing(g,team.ink,[[-.008,.176,.13],[.012,.217,.168],[.035,.237,.18],[.048,.202,.146]])
  standing(g,shellMat,pip
    ? [[.012,.16,.135],[.023,.208,.176],[.063,.274,.218],[.14,.292,.222],[.193,.274,.201],[.222,.206,.18],[.228,.157,.144]]
    : [[.027,.158,.132],[.038,.187,.145],[.082,.224,.169],[.168,w,.19],[.203,.267,.18],[.239,.201,.142],[.247,.137,.12]],pip?2.9:3.55)
  const y=pip?.215:.24
  axis(g,ink,0,y+.027,0,.072,.108)
  if(pip){
    axis(g,team.ink,0,y-.003,0,.109,.035)
    axis(g,pearl,0,y+.015,0,.106,.031)
  }else{
    block(g,team.ink,0,y+.001,0,.22,.045,.178,.022)
    block(g,team.color,0,y+.019,0,.231,.042,.184,.021)
  }
  if(!pip){
    // A diagonal courier strap disappears behind the clasp.
    block(g,team.fabric,0,.135,.094,.035,.274,.014,.007,-.767)
    const clasp=block(g,ink,.006,.138,.103,.082,.082,.018,.012,PI/4)
    clasp.scale.x=.9
    insignia(g,team,.006,.138,.113,team.bright).scale.setScalar(.83)
    block(g,team.fabric,-.097,.02,.043,.081,.079,.105,.015)
    block(g,team.color,-.097,.04,.097,.086,.033,.019,.009)
  } else {
    insignia(g,team,0,.13,.113,ink)
  }
  const pack=group(g,'backpack',0,.135,pip?-.119:-.10)
  block(pack,ink,0,0,0,w*.74,.169,.079,.034)
  block(pack,pip?pearl:team.color,0,.005,-.039,w*.65,.145,.066,.032)
  block(pack,team.ink,0,.01,-.071,.094,.023,.012,.006)
}

function makeBook(parent,team){
  const book=group(parent,'book')
  for(const s of [-1,1]){
    const side=group(book)
    side.rotation.z=s*.24
    block(side,team.ink,s*.094,0,0,.19,.019,.20,.008)
    block(side,leaf,s*.091,.018,0,.175,.021,.181,.008)
    for(let k=0;k<3;k++)block(side,edge,s*.092,.029,-.042+k*.031,.099,.002,.007,.001)
  }
  block(book,ink,0,.005,0,.024,.032,.205,.009)
  return book
}

export function footPath(f){
  const phase=f-Math.floor(f)
  if(phase<=.5)return {y:0,z:.15-.6*phase}
  const q=2*phase-1
  return {y:.078*Math.sin(PI*q)**2,z:-.15+.30*q-.60*Math.sin(2*PI*q)/(2*PI)}
}


function makeLeg(p,s,team,pip){
  const side=s===1?'left':'right'
  const upper=group(p,side+' thigh')
  block(upper,steel,0,.48,0,.074,1,.078,.029)
  const shin=group(p,side+' shin')
  block(shin,rubber,0,.5,0,.062,1,.069,.029)
  const shield=standing(shin,pip?team.color:enamel,
    [[.11,.062,.066],[.22,.083,.09],[.64,.095,.099],[.79,.085,.097],[.84,.067,.084]],3.2)
  shield.position.z=.006
  const knee=ball(p,sole,0,0,0,.043)
  const foot=group(p,side+' boot')
  const w=pip?.127:.114
  block(foot,sole,0,.019,.026,w,.038,.186,.018)
  block(foot,pip?pearl:enamel,0,.054,.027,w+.002,.063,.181,.031)
  block(foot,team.ink,0,.079,-.005,w*.86,.057,.111,.027)
  block(foot,team.color,0,.072,.046,w*.86,.031,.036,.014)
  return {s,upper,shin,foot,knee}
}

function makeArm(p,s,team,pip){
  const side=s===1?'left':'right'
  const upper=group(p,side+' upper arm')
  block(upper,rubber,0,.48,0,.059,1,.067,.029)
  const sleeve=standing(upper,pip?pearl:team.color,[[.18,.064,.072],[.24,.082,.087],[.68,.095,.10],[.94,.084,.089],[1.09,.051,.06],[1.13,.023,.022]])
  sleeve.position.x=s*.006
  const lower=group(p,side+' forearm')
  block(lower,ink,0,.47,0,.061,1,.065,.03)
  standing(lower,pip?team.color:enamel,[[.11,.058,.054],[.18,.078,.075],[.34,.089,.092],[.79,.083,.081],[.86,.065,.071]])
  const elbow=ball(p,sole,0,0,0,.037)
  const hand=group(p,side+' glove')
  block(hand,ink,0,.011,0,.073,.076,.072,.028)
  block(hand,team.ink,0,.052,0,.082,.024,.078,.012)
  const fingers=group(hand,'mitten')
  block(fingers,pip?pearl:edge,0,-.016,.002,.082,.085,.079,.033)
  block(fingers,pip?pearl:edge,-s*.032,.002,.03,.035,.054,.035,.017,-s*.32)
  // One open, illuminated palm, readable even if the project colour is hidden.
  const pad=group(hand,s===1?'palm-light':'palm-back')
  block(pad,warm,0,-.008,.006,.103,.11,.063,.029)
  for(const i of [-1,0,1]){
    block(pad,warm,i*.034,i===0?-.073:-.064,.005,.033,.082,.043,.016,-i*.11)
  }
  block(pad,warm,.058,-.011,.007,.042,.079,.052,.021,.54)
  button(pad,amber,0,-.01,.039,.046,.011)
  block(pad,ink,0,-.022,.046,.014,.036,.006,.003)
  button(pad,ink,0,.011,.046,.008,.006)
  return {s,upper,lower,hand,elbow,pad,fingers}
}

function link(segment,a,b){
  const span=b.clone().sub(a)
  segment.position.copy(a)
  segment.scale.y=span.length()
  segment.quaternion.setFromUnitVectors(up,span.normalize())
}

// The target is the centre of the glove. The pole picks which way the elbow
// folds so that a side view never looks like a telescoping sleeve.
function bendArm(shoulder,palm,pole){
  const upper=.205, reach=.238
  const direction=palm.clone().sub(shoulder)
  const distance=direction.length()
  direction.normalize()
  const along=(distance*distance+upper*upper-reach*reach)/(2*distance)
  const bend=Math.sqrt(Math.max(0,upper*upper-along*along))
  pole.addScaledVector(direction,-direction.dot(pole)).normalize()
  return shoulder.clone().addScaledVector(direction,along).addScaledVector(pole,bend)
}

export class Robot{
  constructor(name,look){
    const pip=name==='pip'
    this.pip=pip
    this.root=new T.Group()
    this.root.name=name
    const team=teamKit(look)
    this.hip=pip?.333:.414
    this.h= pip?.474:.453
    this.body=group(this.root,'spine')
    torso(this.body,team,pip)
    this.head=group(this.body,'helmet',0,this.h,0)
    this.eyes=helmet(this.head,team,pip)
    this.legs=[-1,1].map(s=>makeLeg(this.root,s,team,pip))
    this.arms=[-1,1].map(s=>makeArm(this.body,s,team,pip))
    this.book=makeBook(this.body,team)
    this.pose('stand',0)
  }

  pose(action,t){
    const {pip,hip,body,head,arms,legs}=this
    const asks=action==='ask', moving=action==='walk', reads=action==='read'||action==='helper'
    const cycle=t*2*PI
    const sway=moving?Math.sin(cycle):0
    const tilt=moving?Math.cos(cycle):0
    const rise=moving?-.018*Math.cos(cycle*2):0
    body.position.set(.012*sway,hip+rise,0)
    body.rotation.set(moving?.105:reads?.044:0,-.102*tilt,asks?.045:-sway*.038)
    head.rotation.set(asks?-.21:reads?.241:moving?-.148:-.16,asks?.07:tilt*.084,asks?.09:moving?sway*.024:pip?.039:-.046)
    head.position.z=reads?.043:0
    this.eyes.position.y=reads?-.022:asks?.012:0
    this.book.visible=reads
    this.book.position.set(0,.08,.278)
    this.book.rotation.x=.45
    for(const l of legs){
      const {s}=l
      const dx=pip?.071:.069
      const f=moving?footPath(t+(s===1?.5:0)):{y:0,z:.018*s}
      const x=s*(dx+.023)
      const ankle=vec(x,.089+f.y,f.z)
      const socket=vec(s*dx+.012*sway,body.position.y-.015,0)
      const knee=ankle.clone().add(socket).multiplyScalar(.5)
      const length=(hip-.101)/2+.011
      const bend=Math.sqrt(Math.max(0,length**2-socket.distanceToSquared(ankle)/4))
      knee.addScaledVector(vec(s*.08,(ankle.z-socket.z)/(socket.y-ankle.y),1).normalize(),bend)
      l.knee.position.copy(knee)
      link(l.upper,knee,socket)
      link(l.shin,ankle,knee)
      l.foot.position.set(x,f.y,f.z)
      l.foot.rotation.y=s*(moving?.047:.135)
      l.foot.rotation.x=moving?f.y*2.2:0
    }
    for(const a of arms){
      const {s,hand}=a
      const raised=s===1&&asks
      const shoulder=vec(s*(pip?.17:.161),pip?.167:.184,.003)
      const pole=vec(s*.33,0,-1)
      let palm=vec(s*.22,-.116,.079)
      hand.rotation.set(-.23,s*.55,s*.1)
      if(raised){
        pole.set(s*.9,-.47,-.24)
        palm.set(.424,pip?.499:.501,.082)
        hand.rotation.set(-.29,.26,PI-.13)
      }else if(reads){
        pole.set(s*.45,-1,0)
        palm.set(s*.168,.078,.234)
        hand.rotation.set(-1.68,-s*.4,0)
      }else if(moving){
        palm.set(s*.19,-.105+.061*tilt*s,.051+.218*tilt*s)
        hand.rotation.x=-.4-.57*tilt*s
      }
      hand.position.copy(palm)
      a.fingers.visible=!raised
      hand.scale.setScalar(raised?1.08:1)
      a.pad.visible=raised
      const elbow=bendArm(shoulder,palm,pole)
      a.elbow.position.copy(elbow)
      const wrist=palm.clone().lerp(elbow,.224)
      link(a.upper,elbow,shoulder)
      link(a.lower,wrist,elbow)
    }
  }
}
