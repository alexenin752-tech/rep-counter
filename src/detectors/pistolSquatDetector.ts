import { angle, reliable, screenY, type Detector, type Pose } from './types'
type Side='left'|'right'
type State={phase:'standing'|'down'|'bottom'|'up';active:Side|null;left:number;right:number}
const sides=[{hip:23,knee:25,ankle:27,freeKnee:26,freeAnkle:28,name:'left' as const},{hip:24,knee:26,ankle:28,freeKnee:25,freeAnkle:27,name:'right' as const}]
export function pistolSquatDetector():Detector<State>{const initial=():State=>({phase:'standing',active:null,left:0,right:0});let state=initial();return{get state(){return state},reset(){state=initial()},resetCycle(){state.phase='standing';state.active=null},update(p:Pose,threshold=105){
 const candidates=sides.filter(s=>reliable(p,[s.hip,s.knee,s.ankle,s.freeKnee,s.freeAnkle]))
 if(!candidates.length)return{count:state.left+state.right,message:'Не вижу таз, колени и голеностопы достаточно чётко — покажи обе ноги'}
 const options=state.active?candidates.filter(side=>side.name===state.active):candidates
 if(!options.length)return{count:state.left+state.right,message:'Удерживай опорную ногу в кадре'}
 const measured=options.map(side=>({side,knee:angle(p[side.hip],p[side.knee],p[side.ankle]),lift:screenY(p[side.ankle])-screenY(p[side.freeAnkle])}))
 const chosen=state.active?measured[0]:measured.sort((a,b)=>b.lift-a.lift)[0]
 const {side,knee,lift}=chosen
 if(!Number.isFinite(knee))return{count:state.left+state.right,message:'Удерживайся в кадре, пока стабилизируются точки суставов'}
 const hasRaisedFreeLeg=lift>.025
 if(state.phase==='standing'){
  if(!hasRaisedFreeLeg)return{count:state.left+state.right,message:'Подними свободную ногу и согни только опорную'}
  if(knee<155){state.active=side.name;state.phase='down';return{count:state.left+state.right,message:`Опускайся на ${side.name==='left'?'левой':'правой'} ноге`}}
  return null
 }
 if(knee<threshold){state.phase='bottom';return{count:state.left+state.right,message:'Нижняя точка — поднимайся'}}
 if(state.phase==='bottom'&&knee>threshold+8){state.phase='up';return{count:state.left+state.right,message:'Поднимайся, удерживая опорную ногу'}}
 if((state.phase==='bottom'||state.phase==='up')&&knee>155){state[side.name]++;state.active=null;state.phase='standing';return{count:state.left+state.right,completed:side.name,message:`Пистолетик на ${side.name==='left'?'левой':'правой'} ноге засчитан`}}
 return null
}}
}
