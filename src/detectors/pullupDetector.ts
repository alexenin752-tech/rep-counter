import { angle, average, reliable, screenY, type Detector, type Pose } from './types'

export type PullupPhase = 'IDLE'|'HANG'|'PULLING'|'TOP'|'LOWERING'|'COMPLETE'
type Point={x:number;y:number}
type State={
  phase:PullupPhase;count:number;hangSince:number|null;topSince:number|null;lowerSince:number|null
  wristAnchor:Point|null;baselineShoulderY:number|null;baselineHeadY:number|null;bodyScale:number
}
type Side={shoulder:number;elbow:number;wrist:number}
const SIDES:Side[]=[{shoulder:11,elbow:13,wrist:15},{shoulder:12,elbow:14,wrist:16}]
const VISIBILITY=.45
const HANG_HOLD_MS=400
const TOP_HOLD_MS=250
const LOWER_HOLD_MS=200

function initial(count=0):State{return{phase:'IDLE',count,hangSince:null,topSince:null,lowerSince:null,wristAnchor:null,baselineShoulderY:null,baselineHeadY:null,bodyScale:.15}}
function screenX(p:Pose[number]){return p.screenX??p.x}
function screenDistance(a:Point,b:Point){return Math.hypot(a.x-b.x,a.y-b.y)}

export function pullupDetector():Detector<State>{
  let state=initial()
  let fallbackClock=0
  const resetCycle=()=>{state=initial(state.count)}
  return{
    get state(){return state},
    reset(){state=initial();fallbackClock=0},
    resetCycle,
    update(pose:Pose){
      const now=pose.timestamp??(fallbackClock+=33)
      const head=pose[0]
      const sides=SIDES.filter(side=>reliable(pose,[side.shoulder,side.elbow,side.wrist],VISIBILITY))
      if(!head||!reliable(pose,[0],VISIBILITY)||!sides.length){resetCycle();return{count:state.count,message:'Не вижу голову и хотя бы одну руку достаточно чётко — верни их в кадр'}}

      const shoulders=sides.map(side=>pose[side.shoulder])
      const wrists=sides.map(side=>pose[side.wrist])
      const elbowAngles=sides.map(side=>angle(pose[side.shoulder],pose[side.elbow],pose[side.wrist])).filter(Number.isFinite)
      if(!elbowAngles.length){resetCycle();return{count:state.count,message:'Точки локтя нестабильны — остановись на мгновение'}}
      const elbow=average(elbowAngles)
      const shoulderY=average(shoulders.map(screenY))
      const headY=screenY(head)
      const wrist={x:average(wrists.map(screenX)),y:average(wrists.map(screenY))}
      const shoulder={x:average(shoulders.map(screenX)),y:shoulderY}
      const bodyScale=Math.max(.08,screenDistance({x:screenX(head),y:headY},shoulder))
      const armsAbove=sides.every(side=>screenY(pose[side.wrist])<screenY(pose[side.shoulder])-Math.max(.018,bodyScale*.1))
      const wristDrift=state.wristAnchor?screenDistance(wrist,state.wristAnchor):0
      const trackStable=!state.wristAnchor||wristDrift<=bodyScale*.8

      if(state.phase==='IDLE'){
        if(!armsAbove||elbow<145){state.hangSince=null;state.wristAnchor=null;return{count:state.count,message:'Для старта нужен устойчивый вис: запястья выше плеч, локти почти прямые'}}
        if(state.hangSince===null||!state.wristAnchor||screenDistance(wrist,state.wristAnchor)>bodyScale*.28){
          state.hangSince=now;state.wristAnchor=wrist;state.bodyScale=bodyScale
          return{count:state.count,message:'Удерживай неподвижный вис на перекладине'}
        }
        if(now-state.hangSince>=HANG_HOLD_MS){
          state.phase='HANG';state.wristAnchor=wrist;state.baselineShoulderY=shoulderY;state.baselineHeadY=headY;state.bodyScale=bodyScale
          return{count:state.count,message:'Вис подтверждён — начинай тягу корпусом'}
        }
        return null
      }

      if(state.phase==='COMPLETE'){
        if(armsAbove&&elbow>145){state.phase='HANG';state.wristAnchor=wrist;state.baselineShoulderY=shoulderY;state.baselineHeadY=headY;state.bodyScale=bodyScale}
        else resetCycle()
        return null
      }

      if(!armsAbove||!trackStable){resetCycle();return{count:state.count,message:'Вис потерян — незавершённое повторение сброшено'}}
      const scale=state.bodyScale||bodyScale
      const shoulderRise=(state.baselineShoulderY??shoulderY)-shoulderY
      const headRise=(state.baselineHeadY??headY)-headY
      const bodyRaised=shoulderRise>=scale*.42&&headRise>=scale*.22
      const reachedBar=headY-wrist.y<=scale*.85

      if(state.phase==='HANG'){
        if(elbow<132){state.phase='PULLING';state.topSince=null;return{count:state.count,message:'Тянись вверх, поднимая голову и плечи вместе с корпусом'}}
        if(elbow<145)return{count:state.count,message:'Начинай сгибать локти, сохраняя вис'}
        return null
      }

      if(state.phase==='PULLING'){
        if(bodyRaised&&elbow<105&&reachedBar){
          if(state.topSince===null)state.topSince=now
          if(now-state.topSince>=TOP_HOLD_MS){state.phase='TOP';state.topSince=null;return{count:state.count,message:'Верхняя фаза подтверждена — опускайся контролируемо'}}
          return{count:state.count,message:'Удержи верхнюю фазу'}
        }
        state.topSince=null
        if(elbow>145&&!bodyRaised){state.phase='HANG';return{count:state.count,message:'Возврат в вис — повторение не засчитано'}}
        if(elbow<135&&!bodyRaised)return{count:state.count,message:'Локти сгибаются, но корпус должен подняться вместе с ними'}
        return null
      }

      if(state.phase==='TOP'){
        if(elbow>112||shoulderY>(state.baselineShoulderY??shoulderY)-scale*.2){state.phase='LOWERING';state.lowerSince=null;return{count:state.count,message:'Опускайся до исходного виса'}}
        return null
      }

      if(state.phase==='LOWERING'){
        const returnedToHang=elbow>=145&&Math.abs(shoulderY-(state.baselineShoulderY??shoulderY))<=scale*.22&&Math.abs(headY-(state.baselineHeadY??headY))<=scale*.35&&wristDrift<=scale*.45
        if(returnedToHang){
          if(state.lowerSince===null)state.lowerSince=now
          if(now-state.lowerSince>=LOWER_HOLD_MS){state.count++;state.phase='COMPLETE';return{count:state.count,message:'Подтягивание засчитано'}}
          return{count:state.count,message:'Зафиксируй нижний вис'}}
        state.lowerSince=null
        if(elbow<115)return{count:state.count,message:'Продолжай опускаться до полного виса'}
        return null
      }
      return null
    },
  }
}
