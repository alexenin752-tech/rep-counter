import type { Landmark, Pose } from './types'

export const PUSHUP_TRACKED_INDICES=[11,12,13,14,15,16] as const
export type PushupJointVisibility={leftShoulder:number|null;rightShoulder:number|null;leftElbow:number|null;rightElbow:number|null;leftWrist:number|null;rightWrist:number|null}
export type PushupTrackingFrame={landmarkerCalled:boolean;poseDetected:boolean;usable:boolean;pose:Pose|null;displayPose:Pose|null;visibleJointCount:number;offscreenJoints:number[];visibility:PushupJointVisibility;lastVisibility:PushupJointVisibility;jointAgeMs:PushupJointVisibility;lastSuccessfulAt:number|null;lostFrames:number;lossDurationMs:number;reason:string}
type Cached={point:Landmark;at:number}
const MIN_VISIBILITY=.45
const DISPLAY_HOLD_MS=300
const MAX_JUMP_WORLD=.55
const MAX_JUMP_SCREEN=.18
const LOST_RESET_MS=1800
const SHORT_RECOVERY_MS=250
const EMPTY_VISIBILITY=():PushupJointVisibility=>({leftShoulder:null,rightShoulder:null,leftElbow:null,rightElbow:null,leftWrist:null,rightWrist:null})
const finite=(point:Landmark)=>Number.isFinite(point.x)&&Number.isFinite(point.y)&&Number.isFinite(point.z??0)
const screenX=(point:Landmark)=>point.screenX??point.x
const screenY=(point:Landmark)=>point.screenY??point.y
const imagePointUsable=(point:Landmark)=>Number.isFinite(point.x)&&Number.isFinite(point.y)&&point.x>=-.08&&point.x<=1.08&&point.y>=-.08&&point.y<=1.08

/** Fresh filtered arm measurements feed the detector. Held points are display-only. */
export class PushupPoseTracker{
  private cache=new Map<number,Cached>()
  private jumpStreak=new Map<number,number>()
  private missingSince:number|null=null
  private recoveryFrames=0
  private lostFrameCount=0
  private lastSuccess:number|null=null
  private reason='Ожидаю верх тела'

  update(image:Landmark[]|undefined,world:Landmark[]|undefined,now:number):PushupTrackingFrame{
    const poseDetected=Boolean(image?.length)
    const visibility=this.readVisibility(image)
    const live=new Array(17) as Pose
    let visibleJointCount=0
    let rejectedJumps=0
    const offscreenJoints:number[]=[]
    if(image&&world){
      for(const index of PUSHUP_TRACKED_INDICES){
        const screen=image[index],point=world[index]
        if(!screen||!point)continue
        const confidence=screen.visibility??0
        if(confidence>=MIN_VISIBILITY)visibleJointCount++
        if(!imagePointUsable(screen)){offscreenJoints.push(index);continue}
        if(confidence<MIN_VISIBILITY||!finite(point))continue
        const prior=this.cache.get(index)
        const worldJump=prior?Math.hypot(point.x-prior.point.x,point.y-prior.point.y,(point.z??0)-(prior.point.z??0)):0
        const screenJump=prior?Math.hypot(screen.x-screenX(prior.point),screen.y-screenY(prior.point)):0
        const priorFresh=Boolean(prior&&now-prior.at<450)
        const jump=priorFresh&&worldJump>MAX_JUMP_WORLD&&screenJump>MAX_JUMP_SCREEN
        if(jump){
          rejectedJumps++
          const streak=(this.jumpStreak.get(index)??0)+1
          this.jumpStreak.set(index,streak)
          if(streak<3)continue
        }
        this.jumpStreak.set(index,0)
        const canSmooth=Boolean(prior&&now-prior.at<DISPLAY_HOLD_MS&&!jump)
        const pointFiltered:Landmark=canSmooth?{
          ...point,x:prior!.point.x*.55+point.x*.45,y:prior!.point.y*.55+point.y*.45,z:(prior!.point.z??0)*.55+(point.z??0)*.45,
          screenX:screenX(prior!.point)*.55+screen.x*.45,screenY:screenY(prior!.point)*.55+screen.y*.45,visibility:confidence,
        }:{...point,screenX:screen.x,screenY:screen.y,visibility:confidence}
        live[index]=pointFiltered
        this.cache.set(index,{point:pointFiltered,at:now})
      }
    }

    const hasLeft=Boolean(live[11]&&live[13]&&live[15])
    const hasRight=Boolean(live[12]&&live[14]&&live[16])
    const usable=hasLeft||hasRight
    const display=new Array(17) as Pose
    for(const index of PUSHUP_TRACKED_INDICES){
      if(live[index]){display[index]=live[index];continue}
      const cached=this.cache.get(index)
      if(cached&&now-cached.at<=DISPLAY_HOLD_MS)display[index]={...cached.point,visibility:Math.min(cached.point.visibility??0,MIN_VISIBILITY-.05)}
    }

    if(!usable){
      if(this.missingSince===null)this.missingSince=now
      this.lostFrameCount++
      this.recoveryFrames=0
      const offscreenWrist=offscreenJoints.some(index=>index===15||index===16)
      this.reason=!poseDetected?'PoseLandmarker не вернул скелет':!world?.length?'Поза есть, но отсутствуют свежие 3D координаты':offscreenWrist?'Запястье вышло за границу кадра; жду другую руку или возвращение точки':rejectedJumps?'Резкий скачок свежих точек отброшен':'Нет полной свежей цепочки плечо–локоть–запястье'
      return this.snapshot(true,poseDetected,false,null,display,visibleJointCount,offscreenJoints,visibility,now)
    }

    if(this.lastSuccess===null||this.missingSince!==null){
      this.recoveryFrames++
      const requiredFrames=this.lastSuccess!==null&&this.missingSince!==null&&now-this.missingSince<=SHORT_RECOVERY_MS?1:2
      if(this.recoveryFrames<requiredFrames){
        this.lostFrameCount++
        this.reason='Точки восстановились; проверяю свежую цепочку'
        return this.snapshot(true,poseDetected,false,null,display,visibleJointCount,offscreenJoints,visibility,now)
      }
    }
    this.missingSince=null
    this.lostFrameCount=0
    this.lastSuccess=now
    this.recoveryFrames=0
    this.reason=rejectedJumps?'Скачок отброшен; использую остальные свежие суставы':`Свежая цепочка подтверждена (${hasLeft&&hasRight?'обе руки':hasLeft?'левая рука':'правая рука'})`
    live.timestamp=now;display.timestamp=now
    return this.snapshot(true,poseDetected,true,live,display,visibleJointCount,offscreenJoints,visibility,now)
  }

  noteUnavailable(now:number,reason='Person Presence временно не подтвердил человека'){
    if(this.missingSince===null)this.missingSince=now
    this.lostFrameCount++
    this.recoveryFrames=0
    this.reason=reason
    const display=new Array(17) as Pose
    for(const index of PUSHUP_TRACKED_INDICES){const cached=this.cache.get(index);if(cached&&now-cached.at<=DISPLAY_HOLD_MS)display[index]={...cached.point,visibility:Math.min(cached.point.visibility??0,MIN_VISIBILITY-.05)}}
    return this.snapshot(false,false,false,null,display,0,[],EMPTY_VISIBILITY(),now)
  }

  clear(){this.cache.clear();this.jumpStreak.clear();this.missingSince=null;this.recoveryFrames=0;this.lostFrameCount=0;this.lastSuccess=null;this.reason='Ожидаю верх тела'}
  get resetAfterMs(){return LOST_RESET_MS}

  private snapshot(landmarkerCalled:boolean,poseDetected:boolean,usable:boolean,pose:Pose|null,displayPose:Pose|null,visibleJointCount:number,offscreenJoints:number[],visibility:PushupJointVisibility,now:number):PushupTrackingFrame{
    const indices:[keyof PushupJointVisibility,number][]=[['leftShoulder',11],['rightShoulder',12],['leftElbow',13],['rightElbow',14],['leftWrist',15],['rightWrist',16]]
    const lastVisibility=EMPTY_VISIBILITY(),jointAgeMs=EMPTY_VISIBILITY()
    for(const[key,index]of indices){const cached=this.cache.get(index);lastVisibility[key]=cached?.point.visibility??null;jointAgeMs[key]=cached?Math.max(0,now-cached.at):null}
    return{landmarkerCalled,poseDetected,usable,pose,displayPose,visibleJointCount,offscreenJoints,visibility,lastVisibility,jointAgeMs,lastSuccessfulAt:this.lastSuccess,lostFrames:this.lostFrameCount,lossDurationMs:this.missingSince===null?0:now-this.missingSince,reason:this.reason}
  }

  private readVisibility(image:Landmark[]|undefined):PushupJointVisibility{
    const value=(index:number)=>image?.[index]?.visibility??null
    return{leftShoulder:value(11),rightShoulder:value(12),leftElbow:value(13),rightElbow:value(14),leftWrist:value(15),rightWrist:value(16)}
  }
}
