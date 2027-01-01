import type { Landmark } from './types'

export type PushupPresenceArm='left'|'right'|'both'|'none'
export type PushupPresenceState={confirmed:boolean;fresh:boolean;visibleJointCount:number;usedArm:PushupPresenceArm;lostMs:number;reason:string;source:'pose+person'|'pose-only'|'grace'|'none'}
const ARM_INDICES={left:[11,13,15] as const,right:[12,14,16] as const}
const MIN_VISIBILITY=.5
const PRESENCE_GRACE_MS=900
const MIN_STREAK_WITH_PERSON=2
const MIN_STREAK_POSE_ONLY=3
const finite=(point:Landmark|undefined)=>Boolean(point&&Number.isFinite(point.x)&&Number.isFinite(point.y))
const visible=(point:Landmark|undefined)=>finite(point)&&(point!.visibility??0)>=MIN_VISIBILITY
const distance=(a:Landmark,b:Landmark)=>Math.hypot(a.x-b.x,a.y-b.y)

/** Push-up-specific upper-body confirmation. It does not depend on hips, knees, or feet. */
export class PushupPresenceGate{
  private active=false
  private streak=0
  private firstHitAt=0
  private lastGoodAt:number|null=null
  private lastCenter:{x:number;y:number}|null=null
  private lastSource:PushupPresenceState['source']='none'

  update(image:Landmark[]|undefined,now:number,personCandidate=false):PushupPresenceState{
    const arms=(Object.entries(ARM_INDICES) as Array<[Exclude<PushupPresenceArm,'both'|'none'>,readonly[number,number,number]]>)
      .filter(([,indices])=>indices.every(index=>visible(image?.[index])))
      .filter(([,indices])=>{
        const [shoulder,elbow,wrist]=indices.map(index=>image![index])
        const upper=distance(shoulder,elbow),forearm=distance(elbow,wrist)
        return upper>.012&&forearm>.012&&upper<.8&&forearm<.8
      })
    const visibleJointCount=[11,12,13,14,15,16].filter(index=>visible(image?.[index])).length
    const usedArm:PushupPresenceArm=arms.length===2?'both':arms[0]?.[0]??'none'
    const shoulders=arms.flatMap(([,indices])=>[image![indices[0]]])
    if(arms.length){
      const center={x:shoulders.reduce((sum,p)=>sum+p.x,0)/shoulders.length,y:shoulders.reduce((sum,p)=>sum+p.y,0)/shoulders.length}
      const movedTooFar=Boolean(this.lastCenter&&this.lastGoodAt!==null&&now-this.lastGoodAt<500&&Math.hypot(center.x-this.lastCenter.x,center.y-this.lastCenter.y)>.38&&!personCandidate)
      if(movedTooFar){this.streak=0;this.firstHitAt=now}
      if(this.streak===0)this.firstHitAt=now
      this.streak++
      this.lastGoodAt=now
      this.lastCenter=center
      const required=personCandidate?MIN_STREAK_WITH_PERSON:MIN_STREAK_POSE_ONLY
      const elapsed=now-this.firstHitAt
      if(this.streak>=required&&(personCandidate||elapsed>=60))this.active=true
      this.lastSource=personCandidate?'pose+person':'pose-only'
      return{confirmed:this.active,fresh:true,visibleJointCount,usedArm,lostMs:0,reason:this.active?`Верх тела подтверждён (${usedArm==='both'?'обе руки':usedArm==='left'?'левая рука':'правая рука'})`:'Подтверждаю свежие точки плеча–локтя–запястья',source:this.lastSource}
    }

    this.streak=0
    if(this.active&&this.lastGoodAt!==null&&now-this.lastGoodAt<=PRESENCE_GRACE_MS){
      return{confirmed:true,fresh:false,visibleJointCount,usedArm:'none',lostMs:now-this.lastGoodAt,reason:'Верх тела временно потерян; сохраняю фазу и жду свежие суставы',source:'grace'}
    }
    this.active=false
    this.lastSource='none'
    return{confirmed:false,fresh:false,visibleJointCount,usedArm:'none',lostMs:this.lastGoodAt===null?0:now-this.lastGoodAt,reason:image?.length?'Нет свежей полной цепочки плечо–локоть–запястье':'PoseLandmarker не вернул скелет',source:'none'}
  }

  reset(){this.active=false;this.streak=0;this.firstHitAt=0;this.lastGoodAt=null;this.lastCenter=null;this.lastSource='none'}
}
