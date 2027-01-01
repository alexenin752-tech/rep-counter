import { angle, average, reliable, type Detector, type Pose } from './types'

export type PushupPhase='READY'|'DESCENDING'|'BOTTOM'|'ASCENDING'|'COMPLETE'
export type PushupArm='both'|'left'|'right'|'none'
export type PushupVisibility={leftShoulder:number|null;rightShoulder:number|null;leftElbow:number|null;rightElbow:number|null;leftWrist:number|null;rightWrist:number|null}
export type PushupState={phase:PushupPhase;count:number;leftAngle:number|null;rightAngle:number|null;usedArm:PushupArm;visibility:PushupVisibility;reason:string}
type Arm={name:'left'|'right';shoulder:number;elbow:number;wrist:number}
type TopAnchor={relativeX:number;relativeY:number;relativeZ:number;wristX:number;wristY:number;wristZ:number;limbLength:number;screenRelativeX:number;screenRelativeY:number;screenWristX:number;screenWristY:number;screenLimbLength:number}
const ARMS:Arm[]=[{name:'left',shoulder:11,elbow:13,wrist:15},{name:'right',shoulder:12,elbow:14,wrist:16}]
export const PUSHUP_LANDMARK_INDICES=[11,12,13,14,15,16] as const
export const PUSHUP_CONNECTIONS:Array<[number,number]>=[[11,12],[11,13],[13,15],[12,14],[14,16]]
const VISIBILITY_MIN=.45
const TOP_MIN=155
const TOP_RELEASE=150
const BOTTOM_MAX=115
const BOTTOM_RELEASE=125
const TOP_HOLD_MS=180
const BOTTOM_HOLD_MS=180
const COMPLETE_HOLD_MS=180
const MAX_TRACKING_PAUSE_MS=1200
const initialVisibility=():PushupVisibility=>({leftShoulder:null,rightShoulder:null,leftElbow:null,rightElbow:null,leftWrist:null,rightWrist:null})
const initial=(count=0):PushupState=>({phase:'READY',count,leftAngle:null,rightAngle:null,usedArm:'none',visibility:initialVisibility(),reason:'Удерживай верхнее положение планки'})
function median(values:number[]){const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.floor(sorted.length/2)]}

export function pushupDetector():Detector<PushupState>{
  let state=initial()
  let nowFallback=0,bottomSince:number|null=null,completeSince:number|null=null,topReadySince:number|null=null,pauseStartedAt:number|null=null
  let topAnchors:Partial<Record<'left'|'right',TopAnchor>>={}
  let topReadyFrames=0,completeFrames=0
  const history:{left:number[];right:number[]}={left:[],right:[]}
  const clearCycle=()=>{state={...initial(state.count),visibility:state.visibility};bottomSince=null;completeSince=null;topReadySince=null;topReadyFrames=0;completeFrames=0;history.left=[];history.right=[];topAnchors={};pauseStartedAt=null}
  const reset=()=>{state=initial();nowFallback=0;clearCycle()}
  const resetCycle=()=>{const count=state.count;clearCycle();state.count=count}
  const pauseTracking=(now?:number)=>{
    history.left=[];history.right=[]
    if(pauseStartedAt===null)pauseStartedAt=now??(nowFallback+=33)
  }
  return{
    get state(){return state},reset,resetCycle,pauseTracking,
    update(pose:Pose){
      const now=pose.timestamp??(nowFallback+=33)
      if(pauseStartedAt!==null){
        const pauseDuration=now-pauseStartedAt
        if(pauseDuration>MAX_TRACKING_PAUSE_MS){resetCycle();state.reason='Трекинг отсутствовал слишком долго; незавершённый цикл сброшен'}
        else{
          if(bottomSince!==null)bottomSince+=pauseDuration
          if(completeSince!==null)completeSince+=pauseDuration
          if(topReadySince!==null)topReadySince+=pauseDuration
        }
        pauseStartedAt=null
      }
      const visibility:PushupVisibility={
        leftShoulder:pose[11]?.visibility??null,rightShoulder:pose[12]?.visibility??null,
        leftElbow:pose[13]?.visibility??null,rightElbow:pose[14]?.visibility??null,
        leftWrist:pose[15]?.visibility??null,rightWrist:pose[16]?.visibility??null,
      }
      const arms=ARMS.filter(arm=>reliable(pose,[arm.shoulder,arm.elbow,arm.wrist],VISIBILITY_MIN))
      state.visibility=visibility
      state.leftAngle=null;state.rightAngle=null
      if(!arms.length){pauseTracking(now);state.visibility=visibility;state.reason='Нет свежей надёжной цепочки плечо–локоть–запястье; сохраняю фазу и жду восстановления';return null}
      for(const arm of ARMS){
        const found=arms.find(item=>item.name===arm.name)
        if(!found){history[arm.name]=[];continue}
        const raw=angle(pose[arm.shoulder],pose[arm.elbow],pose[arm.wrist])
        if(!Number.isFinite(raw)){history[arm.name]=[];continue}
        history[arm.name].push(raw);if(history[arm.name].length>3)history[arm.name].shift()
        state[`${arm.name}Angle`]=median(history[arm.name])
      }
      const angles=arms.map(arm=>state[`${arm.name}Angle`]).filter((value):value is number=>value!==null)
      if(!angles.length){pauseTracking(now);state.visibility=visibility;state.reason='Угол локтя неустойчив; сохраняю фазу и жду свежие измерения';return null}
      state.usedArm=arms.length===2?'both':arms[0].name

      const screen=(point:Pose[number])=>({x:point.screenX??point.x,y:point.screenY??point.y})
      const captureTopAnchors=()=>{
        for(const arm of arms){
          const shoulder=pose[arm.shoulder],elbow=pose[arm.elbow],wrist=pose[arm.wrist]
          const limbLength=Math.hypot(shoulder.x-elbow.x,shoulder.y-elbow.y,(shoulder.z??0)-(elbow.z??0))+Math.hypot(elbow.x-wrist.x,elbow.y-wrist.y,(elbow.z??0)-(wrist.z??0))
          const s=screen(shoulder),e=screen(elbow),w=screen(wrist)
          const screenLimbLength=Math.hypot(s.x-e.x,s.y-e.y)+Math.hypot(e.x-w.x,e.y-w.y)
          if(limbLength>.05&&screenLimbLength>.005)topAnchors[arm.name]={relativeX:shoulder.x-wrist.x,relativeY:shoulder.y-wrist.y,relativeZ:(shoulder.z??0)-(wrist.z??0),wristX:wrist.x,wristY:wrist.y,wristZ:wrist.z??0,limbLength,screenRelativeX:s.x-w.x,screenRelativeY:s.y-w.y,screenWristX:w.x,screenWristY:w.y,screenLimbLength}
        }
      }
      const bodyDescentEvidence=()=>{
        const evidence=arms.flatMap(arm=>{
          const anchor=topAnchors[arm.name]
          if(!anchor)return[]
          const shoulder=pose[arm.shoulder],wrist=pose[arm.wrist],s=screen(shoulder),w=screen(wrist)
          const worldBodyShift=Math.hypot((shoulder.x-wrist.x)-anchor.relativeX,(shoulder.y-wrist.y)-anchor.relativeY,((shoulder.z??0)-(wrist.z??0))-anchor.relativeZ)/anchor.limbLength
          const screenBodyShift=Math.hypot((s.x-w.x)-anchor.screenRelativeX,(s.y-w.y)-anchor.screenRelativeY)/anchor.screenLimbLength
          const worldHandTravel=Math.hypot(wrist.x-anchor.wristX,wrist.y-anchor.wristY,(wrist.z??0)-anchor.wristZ)/anchor.limbLength
          const screenHandTravel=Math.hypot(w.x-anchor.screenWristX,w.y-anchor.screenWristY)/anchor.screenLimbLength
          return[{bodyShift:Math.max(worldBodyShift,screenBodyShift),handTravel:Math.min(worldHandTravel,screenHandTravel)}]
        })
        if(!evidence.length)return{confirmed:false,bodyShift:0,handTravel:0}
        const bodyShift=average(evidence.map(item=>item.bodyShift)),handTravel=average(evidence.map(item=>item.handTravel))
        return{confirmed:bodyShift>=.055&&handTravel<=.36,bodyShift,handTravel}
      }

      const mean=average(angles)
      const atTop=mean>=160&&angles.every(value=>value>=145)
      const atBottom=mean<=BOTTOM_MAX&&angles.some(value=>value<=105)&&angles.every(value=>value<=150)
      const label=state.usedArm==='both'?'обе руки':state.usedArm==='left'?'левая рука':'правая рука'
      if(state.phase==='READY'){
        if(atTop){
          captureTopAnchors()
          if(topReadySince===null)topReadySince=now
          topReadyFrames++
          state.reason=`Верх планки стабилен; используется ${label}`
        }else{
          if(mean<TOP_RELEASE&&topReadySince!==null&&topReadyFrames>=3&&now-topReadySince>=TOP_HOLD_MS){state.phase='DESCENDING';state.reason=`Началось опускание; считаю по ${label}`;return null}
          if(mean<TOP_RELEASE){state.reason='Сначала стабилизируй верхнюю планку с разогнутыми локтями';topReadySince=null;topReadyFrames=0}
          else state.reason='Жду устойчивого верхнего положения'
        }
        return null
      }

      if(state.phase==='DESCENDING'){
        if(atBottom){const evidence=bodyDescentEvidence();if(!evidence.confirmed){state.reason=`Сгибание локтей есть, но движение корпуса не подтверждено (корпус ${(evidence.bodyShift*100).toFixed(0)}%, сдвиг кисти ${(evidence.handTravel*100).toFixed(0)}%)`;return null}state.phase='BOTTOM';bottomSince=now;state.reason=`Нижняя точка подтверждена: корпус ${(evidence.bodyShift*100).toFixed(0)}%, кисти стабильны`;return null}
        if(mean>=TOP_MIN){state.phase='READY';topReadySince=now;state.reason='Не достигнута нижняя точка; повтор не засчитан';return null}
        state.reason='Опускайся глубже до сгибания локтей примерно до 90°';return null
      }

      if(state.phase==='BOTTOM'){
        if(atBottom){if(bottomSince===null)bottomSince=now;state.reason='Подтверждаю удержание нижней точки';return null}
        if(bottomSince!==null&&now-bottomSince>=BOTTOM_HOLD_MS&&mean>=BOTTOM_RELEASE){state.phase='ASCENDING';completeSince=null;state.reason='Подъём подтверждён; возвращайся к прямым локтям';return null}
        if(mean>=BOTTOM_RELEASE){state.phase='DESCENDING';bottomSince=null;state.reason='Нижняя точка удерживалась слишком мало; повтор не засчитан';return null}
        state.reason='Дойди до нижней точки и удержи её';return null
      }

      if(state.phase==='ASCENDING'){
        if(atBottom){state.phase='BOTTOM';bottomSince=now;state.reason='Снова в нижней точке';return null}
        if(atTop){
          if(completeSince===null)completeSince=now
          completeFrames++
          if(completeFrames>=4&&now-completeSince>=COMPLETE_HOLD_MS){state.count++;state.phase='COMPLETE';state.reason='Полный цикл подтверждён: верх удержан на свежих кадрах';return{count:state.count,message:'Отжимание засчитано'}}
          state.reason='Верхняя точка почти подтверждена';return null
        }
        completeSince=null;completeFrames=0;state.reason='Разгибай локти до верхнего положения';return null
      }

      if(state.phase==='COMPLETE'){
        state.phase='READY';topReadySince=now;completeSince=null;state.reason='Повтор засчитан один раз; готов к следующему циклу';return null
      }
      return null
    },
  }
}
