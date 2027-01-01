import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const root = new URL('../src/detectors/', import.meta.url)
const typesSource = await readFile(new URL('types.ts', root), 'utf8')
const typesJs = ts.transpileModule(typesSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
const typesUrl = `data:text/javascript;base64,${Buffer.from(typesJs).toString('base64')}`
const { cameraView } = await import(typesUrl)
async function loadDetector(filename) {
  const source = await readFile(new URL(filename, root), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText.replaceAll("from './types'", `from '${typesUrl}'`)
  return import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)
}
const { squatDetector } = await loadDetector('squatDetector.ts')
const { pushupDetector, PUSHUP_LANDMARK_INDICES, PUSHUP_CONNECTIONS } = await loadDetector('pushupDetector.ts')
const { pullupDetector } = await loadDetector('pullupDetector.ts')
const { pistolSquatDetector } = await loadDetector('pistolSquatDetector.ts')
const presenceJs = ts.transpileModule(await readFile(new URL('personPresence.ts',root),'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
const { PersonPresenceGate } = await import(`data:text/javascript;base64,${Buffer.from(presenceJs).toString('base64')}`)
const trackingJs=ts.transpileModule(await readFile(new URL('pushupTracking.ts',root),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
const {PushupPoseTracker}=await import(`data:text/javascript;base64,${Buffer.from(trackingJs).toString('base64')}`)
const presencePushJs=ts.transpileModule(await readFile(new URL('pushupPresence.ts',root),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
const {PushupPresenceGate}=await import(`data:text/javascript;base64,${Buffer.from(presencePushJs).toString('base64')}`)

function pose(points, yaw=0, hidden=[]) {
  const result=Array.from({length:33},()=>({x:0,y:0,z:0,screenX:.5,screenY:.5,visibility:.95}))
  const c=Math.cos(yaw),s=Math.sin(yaw)
  for(const [index,point] of Object.entries(points)) {
    const [x,y,z=0,screenY=.5]=point
    result[index]={x:x*c-z*s,y,z:x*s+z*c,screenX:.5+x*.2,screenY,visibility:hidden.includes(Number(index))?.2:.95}
  }
  return result
}
const squatPose=(knee,yaw=0)=>{const bend=knee===180?0:.5/Math.tan(knee*Math.PI/360);return pose({23:[0,1,0,.4],25:[bend,.5,0,.6],27:[0,0,0,.85],24:[0,1,.25,.4],26:[bend,.5,.25,.6],28:[0,0,.25,.85]},yaw)}
const pushPose=(leftAngle,rightAngle=leftAngle,{yaw=0,time=0,hidden=[],upright=false,shiftZ=0,upperOnly=false,screenOnly=false}={})=>{
  const bendFor=value=>value>=179?0:.25/Math.tan(value*Math.PI/360)
  const movement=upright?0:Math.max(0,(170-(leftAngle+rightAngle)/2)/80)*.1
  const bodyDrop=screenOnly?0:movement,screenDrop=screenOnly?movement:0
  const points={0:upright?[0,.25,.1+shiftZ,.25]:[0,bodyDrop,.4+shiftZ,.5],11:[-.15,bodyDrop,shiftZ,.5],13:[.1,bodyDrop-bendFor(leftAngle),shiftZ,.55],15:[.35,0,shiftZ,.6],12:[.15,bodyDrop,.1+shiftZ,.5],14:[.4,bodyDrop-bendFor(rightAngle),.1+shiftZ,.55],16:[.65,0,.1+shiftZ,.6]}
  const result=pose(points,yaw,hidden).map((point,index)=>({...point,screenY:(point.screenY??point.y)+([11,12,13,14].includes(index)?screenDrop:0),visibility:hidden.includes(index)?.1:point.visibility}))
  if(upperOnly)result.length=17
  result.timestamp=time
  return result
}
const fullPushupCycle=(detector,start=0,{yaw=0,hidden=[],bottomLeft=90,bottomRight=90,upperOnly=false}={})=>{
  const sample=(left,right,time)=>detector.update(pushPose(left,right,{yaw,time:start+time,hidden,upperOnly}))
  return[sample(170,170,0),sample(170,170,100),sample(170,170,200),sample(135,135,300),sample(135,135,350),sample(135,135,400),sample(bottomLeft,bottomRight,450),sample(bottomLeft,bottomRight,500),sample(bottomLeft,bottomRight,550),sample(bottomLeft,bottomRight,700),sample(130,130,800),sample(130,130,850),sample(130,130,900),sample(170,170,1000),sample(170,170,1050),sample(170,170,1100),sample(170,170,1150),sample(170,170,1200),sample(170,170,1250)]
}
const pullPose=(stage,time=0,yaw=0,hidden=[])=>{
  const top=stage==='top',lowering=stage==='lowering',armFlex=stage==='arm-flex',down=stage==='down'
  const shoulderY=top?.35:lowering?.47:.5,headY=top?.16:lowering?.23:.3,wristY=down?.65:.12
  const elbow=top||armFlex?[.25,.1]:lowering?[.25,.25]:[0,.5],wrist=top||armFlex?[0,.9]:lowering?[0,.9]:[0,1]
  const result=pose({0:[0,.2,0,headY],11:[-.1,0,0,shoulderY],13:[-.1+elbow[0],elbow[1],0,shoulderY+.02],15:[-.1+wrist[0],wrist[1],0,wristY],12:[.1,0,.1,shoulderY],14:[.1+elbow[0],elbow[1],.1,shoulderY+.02],16:[.1+wrist[0],wrist[1],.1,wristY]},yaw,hidden).map((point,index)=>({...point,visibility:hidden.includes(index)?.2:point.visibility}))
  result.timestamp=time
  return result
}
const fullPullupCycle=(detector,start=0,yaw=0,hidden=[])=>[
  detector.update(pullPose('hang',start,yaw,hidden)),detector.update(pullPose('hang',start+200,yaw,hidden)),detector.update(pullPose('hang',start+400,yaw,hidden)),
  detector.update(pullPose('top',start+500,yaw,hidden)),detector.update(pullPose('top',start+600,yaw,hidden)),detector.update(pullPose('top',start+850,yaw,hidden)),
  detector.update(pullPose('lowering',start+950,yaw,hidden)),detector.update(pullPose('hang',start+1050,yaw,hidden)),detector.update(pullPose('hang',start+1250,yaw,hidden)),
]
const pistolPose=(knee,yaw=0,support='left')=>{const bend=knee===180?0:.5/Math.tan(knee*Math.PI/360);return support==='left'?pose({23:[0,1,0,.4],25:[bend,.5,0,.6],27:[0,0,0,.85],24:[0,1,.25,.4],26:[0,.5,.25,.55],28:[0,0,.25,.35]},yaw):pose({23:[0,1,0,.4],25:[0,.5,0,.55],27:[0,0,0,.35],24:[0,1,.25,.4],26:[bend,.5,.25,.6],28:[0,0,.25,.85]},yaw)}
function total(events,expected,label){assert.equal(events.filter(Boolean).filter(event=>event.message.includes('засчитан')).length,expected,`${label}: rep count`)}

for (const yaw of [0,Math.PI/4,Math.PI/2]) {
  const squat=squatDetector(), se=[squat.update(squatPose(180,yaw)),squat.update(squatPose(140,yaw)),squat.update(squatPose(90,yaw)),squat.update(squatPose(130,yaw)),squat.update(squatPose(180,yaw)),squat.update(squatPose(180,yaw))]
  total(se,1,`squat yaw ${yaw}`)
  const push=pushupDetector(), pe=fullPushupCycle(push,0,{yaw,bottomLeft:85,bottomRight:115,hidden:[23,24,25,26,27,28,29,30,31,32],upperOnly:yaw===0})
  total(pe,1,`pushup yaw ${yaw}`)
  assert.equal(push.state.usedArm,'both',`front/diagonal pushup uses both visible arms at yaw ${yaw}`)
  assert.notEqual(push.state.leftAngle,null,`left elbow diagnostic is present at yaw ${yaw}`);assert.notEqual(push.state.rightAngle,null,`right elbow diagnostic is present at yaw ${yaw}`)
  const pull=pullupDetector(), ue=fullPullupCycle(pull,0,yaw)
  total(ue,1,`pullup yaw ${yaw}`)
  const pistol=pistolSquatDetector(), le=[pistol.update(pistolPose(180,yaw)),pistol.update(pistolPose(130,yaw)),pistol.update(pistolPose(90,yaw)),pistol.update(pistolPose(125,yaw)),pistol.update(pistolPose(180,yaw)),pistol.update(pistolPose(180,yaw))]
  total(le,1,`pistol yaw ${yaw}`)
  assert.equal(pistol.state.left+pistol.state.right,1,`pistol total yaw ${yaw}`)
}
function imagePose(width){const points=Array.from({length:33},()=>({x:.5,y:.5,visibility:.95}));points[11]={x:.5-width/2,y:.3,visibility:.95};points[12]={x:.5+width/2,y:.3,visibility:.95};points[23]={x:.48,y:.7,visibility:.95};points[24]={x:.52,y:.7,visibility:.95};return points}
assert.equal(cameraView(imagePose(.5)).cameraView,'front','front orientation classifier')
assert.equal(cameraView(imagePose(.08)).cameraView,'side','side orientation classifier')
assert.equal(cameraView(imagePose(.2)).cameraView,'diagonal','diagonal orientation classifier')
assert.deepEqual(PUSHUP_LANDMARK_INDICES,[11,12,13,14,15,16],'push-up tracking array includes only six shoulder, elbow, and wrist points')
assert.ok(PUSHUP_CONNECTIONS.flat().every(index=>index<17),'push-up overlay does not draw pelvis or legs')
const rightPistol=pistolSquatDetector();for(const knee of [180,130,90,125,180])rightPistol.update(pistolPose(knee,Math.PI/4,'right'));assert.equal(rightPistol.state.left,0,'right pistol leaves left count unchanged');assert.equal(rightPistol.state.right,1,'right pistol increments right count')
const occluded=pushupDetector();occluded.update(pushPose(170,170,{time:0}));const blocked=occluded.update(pushPose(90,90,{time:200,hidden:[11,12,13,14,15,16]}));assert.equal(blocked?.count??occluded.state.count,0,'occluded pushup is not counted')
const hiddenSquat=squatDetector();const hiddenSquatEvent=hiddenSquat.update(squatPose(90,0).map((point,index)=>[23,24,25,26,27,28].includes(index)?{...point,visibility:.2}:point));assert.equal(hiddenSquatEvent.count,0,'occluded squat is not counted')
const hiddenPull=pullupDetector();const hiddenPullEvent=hiddenPull.update(pullPose(90,.3,0).map((point,index)=>[11,12,13,14,15,16,23,24,0].includes(index)?{...point,visibility:.2}:point));assert.equal(hiddenPullEvent.count,0,'occluded pullup is not counted')
const hiddenPistol=pistolSquatDetector();const hiddenPistolEvent=hiddenPistol.update(pistolPose(90,0).map((point,index)=>[23,24,25,26,27,28].includes(index)?{...point,visibility:.2}:point));assert.equal(hiddenPistolEvent.count,0,'occluded pistol squat is not counted')
const sidePush=pushupDetector();total(fullPushupCycle(sidePush,0,{yaw:Math.PI/2,hidden:[12,14,16,23,24,25,26,27,28,29,30,31,32],upperOnly:true}),1,'side push-up with one visible arm and cropped lower body');assert.equal(sidePush.state.usedArm,'left','side detector uses the reliable visible arm')
const diagonalPush=pushupDetector();total(fullPushupCycle(diagonalPush,0,{yaw:Math.PI/4,hidden:[12,14,16]}),1,'diagonal push-up with one occluded arm');assert.equal(diagonalPush.state.usedArm,'left','diagonal detector falls back to one visible arm')
const screenProjectionPush=pushupDetector();total(fullPushupCycle(screenProjectionPush,0,{yaw:Math.PI/2,hidden:[12,14,16],screenOnly:true,upperOnly:true}),1,'side projection uses screen-space shoulder movement when world vertical movement is weak')
const bothMissing=pushupDetector();for(const t of [0,100,200])bothMissing.update(pushPose(170,170,{time:t}));const noArms=bothMissing.update(pushPose(90,90,{time:300,hidden:[11,12,13,14,15,16]}));assert.equal(noArms?.count??bothMissing.state.count,0,'loss of both arms cannot count')
const standingPush=pushupDetector();for(const [time,a] of [[0,170],[100,170],[200,170],[300,90],[400,90],[500,90],[650,90],[750,130],[850,170],[950,170],[1050,170],[1150,170]])standingPush.update(pushPose(a,a,{time,upright:true}));assert.equal(standingPush.state.count,0,'standing arm flexion is rejected because the shoulders move while wrists stay planted only in a floor-supported push-up')
const approachingPush=pushupDetector();for(const [time,a,shiftZ] of [[0,170,0],[100,170,.02],[200,170,.04],[300,135,.06],[400,90,.08],[500,170,.1]])approachingPush.update(pushPose(a,a,{time,upright:true,shiftZ}));assert.equal(approachingPush.state.count,0,'approaching the camera while moving arms is rejected')
const partialPush=pushupDetector();for(const [time,a] of [[0,170],[100,170],[200,170],[300,135],[350,135],[400,135],[450,90],[500,90],[550,90],[700,90],[800,130],[850,130],[900,130],[1000,170],[1100,170],[1200,170]])partialPush.update(pushPose(a,a,{time}));assert.equal(partialPush.state.count,0,'a shallow or incomplete return cannot count')
const kneelTransition=pushupDetector();for(const [time,a] of [[0,170],[100,170],[200,170],[300,135],[350,135],[400,135],[500,170],[600,170],[700,170],[800,170]])kneelTransition.update(pushPose(a,a,{time}));assert.equal(kneelTransition.state.count,0,'transition out of plank without a confirmed bottom and body descent cannot count')
const downOnly=pushupDetector();for(const [time,a] of [[0,170],[100,170],[200,170],[300,135],[350,135],[400,135],[450,90],[500,90],[550,90],[700,90]])downOnly.update(pushPose(a,a,{time}));assert.equal(downOnly.state.phase,'BOTTOM','descent reaches bottom without completing a rep');assert.equal(downOnly.state.count,0,'descent alone never increments the count')
const trackingInput=sample=>({image:sample.map(point=>({x:point.screenX??point.x,y:point.screenY??point.y,visibility:point.visibility})),world:sample})
const tracker=new PushupPoseTracker();const initialRaw=trackingInput(pushPose(170,170,{time:0,upperOnly:true}));assert.equal(tracker.update(initialRaw.image,initialRaw.world,0).usable,false,'tracker waits for repeated fresh measurements');assert.equal(tracker.update(initialRaw.image,initialRaw.world,33).usable,true,'fresh stable upper-body points become usable')
const oneHandRaw=trackingInput(pushPose(150,160,{time:66,upperOnly:true,hidden:[11,13,15]}));const oneHand=tracker.update(oneHandRaw.image,oneHandRaw.world,66);assert.equal(oneHand.usable,true,'one reliable arm is enough');assert.equal(oneHand.pose[15],undefined,'occluded wrist is not replaced with cached input')
const noHandsRaw=trackingInput(pushPose(90,90,{time:100,upperOnly:true,hidden:[11,12,13,14,15,16]}));let briefLoss;for(const time of [100,133,166])briefLoss=tracker.update(noHandsRaw.image,noHandsRaw.world,time);assert.equal(briefLoss.usable,false,'loss of both arms pauses exercise input');assert.equal(briefLoss.pose,null,'held display points are not sent to the rep detector');assert.ok(briefLoss.displayPose[15]&&briefLoss.displayPose[15].visibility<.45,'briefly held coordinates are display-only and marked stale');assert.equal(briefLoss.lostFrames,3)
const recoveredRaw=trackingInput(pushPose(100,105,{time:200,upperOnly:true}));const recovered=tracker.update(recoveredRaw.image,recoveredRaw.world,200);assert.equal(recovered.usable,true,'one fresh chain resumes immediately after a short point loss');assert.equal(recovered.pose[15].visibility>=.45,true,'recovered detector input is fresh, not held display data');assert.equal(recovered.lastSuccessfulAt,200)
const longRecoveryTracker=new PushupPoseTracker(),longBase=trackingInput(pushPose(170,170,{time:0,upperOnly:true}));longRecoveryTracker.update(longBase.image,longBase.world,0);longRecoveryTracker.update(longBase.image,longBase.world,33);const longMissing=trackingInput(pushPose(90,90,{time:100,upperOnly:true,hidden:[11,12,13,14,15,16]}));longRecoveryTracker.update(longMissing.image,longMissing.world,100);const longReturn=trackingInput(pushPose(150,150,{time:500,upperOnly:true}));assert.equal(longRecoveryTracker.update(longReturn.image,longReturn.world,500).usable,false,'longer point loss still requires two fresh recovery frames');assert.equal(longRecoveryTracker.update(longReturn.image,longReturn.world,533).usable,true,'longer loss recovers after a second fresh chain')
const pushPresence=new PushupPresenceGate(),oneArmImage=pushPose(160,165,{hidden:[12,14,16]}).map(point=>({x:point.screenX,y:point.screenY,visibility:point.visibility}));assert.equal(pushPresence.update(oneArmImage,0).confirmed,false,'one-arm pose needs temporal confirmation');assert.equal(pushPresence.update(oneArmImage,33).confirmed,false,'pose-only confirmation waits for stable frames');assert.equal(pushPresence.update(oneArmImage,66).confirmed,true,'one visible arm confirms upper-body presence without the generic person gate');assert.equal(pushPresence.update(undefined,100).confirmed,true,'brief loss keeps the upper-body presence grace');assert.equal(pushPresence.update(undefined,1200).confirmed,false,'long loss expires upper-body presence')
const wristOutTracker=new PushupPoseTracker(),inFrameRaw=trackingInput(pushPose(160,160,{time:0}));wristOutTracker.update(inFrameRaw.image,inFrameRaw.world,0);wristOutTracker.update(inFrameRaw.image,inFrameRaw.world,33);const outWristWorld=pushPose(160,160,{time:66});outWristWorld[16]={...outWristWorld[16],screenX:1.2};const outWristRaw=trackingInput(outWristWorld);outWristRaw.image[16].x=1.2;const wristOutFrame=wristOutTracker.update(outWristRaw.image,outWristRaw.world,66);assert.equal(wristOutFrame.usable,true,'the other arm remains available when one wrist exits the frame');assert.ok(wristOutFrame.offscreenJoints.includes(16),'off-screen wrist is explicitly diagnosed')
const outlierTracker=new PushupPoseTracker();const base=trackingInput(pushPose(170,170,{time:0,upperOnly:true}));outlierTracker.update(base.image,base.world,0);outlierTracker.update(base.image,base.world,33);const jumpPose=pushPose(170,170,{time:66,upperOnly:true});jumpPose[15]={...jumpPose[15],x:jumpPose[15].x+1,screenX:(jumpPose[15].screenX??0)+.4};const jumpRaw=trackingInput(jumpPose);const jumpFrame=outlierTracker.update(jumpRaw.image,jumpRaw.world,66);assert.equal(jumpFrame.pose[15],undefined,'large one-frame wrist jump is rejected');assert.equal(jumpFrame.usable,true,'other stable arm survives a single-joint jump')
const resumedBottom=pushupDetector();for(const [time,a] of [[0,170],[100,170],[200,170],[300,135],[350,135],[400,135],[450,90],[500,90]])resumedBottom.update(pushPose(a,a,{time}));assert.equal(resumedBottom.state.phase,'BOTTOM');resumedBottom.pauseTracking(500);for(const [time,a] of [[700,90],[800,90],[900,90],[1000,130],[1050,130],[1100,130],[1200,170],[1250,170],[1300,170],[1350,170],[1400,170],[1450,170]])resumedBottom.update(pushPose(a,a,{time}));assert.equal(resumedBottom.state.count,1,'brief tracking pause preserves the incomplete rep and later fresh completion counts once')
const longGapPush=pushupDetector();for(const [time,a] of [[0,170],[100,170],[200,170],[300,135],[350,135],[400,135],[450,90],[500,90]])longGapPush.update(pushPose(a,a,{time}));longGapPush.pauseTracking(500);for(const [time,a] of [[1900,170],[2000,170],[2100,170],[2200,170],[2300,170]])longGapPush.update(pushPose(a,a,{time}));assert.equal(longGapPush.state.count,0,'long tracking loss resets an incomplete cycle and never fabricates a completion')
const threePushes=pushupDetector();total([...fullPushupCycle(threePushes,0),...fullPushupCycle(threePushes,1300),...fullPushupCycle(threePushes,2600)],3,'three consecutive push-ups without duplicate counts')
const lostPush=pushupDetector();for(const [time,a] of [[0,170],[100,170],[200,170],[300,135],[350,135],[400,135],[450,90],[500,90]])lostPush.update(pushPose(a,a,{time}));lostPush.update(pushPose(90,90,{time:550,hidden:[0]}));for(const time of [650,750,850,950,1050,1150,1250])lostPush.update(pushPose(170,170,{time}));assert.equal(lostPush.state.count,1,'head is not required for a valid upper-body-only push-up cycle')
const standArms=pullupDetector();for(const [time,stage] of [[0,'hang'],[200,'hang'],[400,'hang'],[500,'down'],[700,'down']])standArms.update(pullPose(stage,time));assert.equal(standArms.state.count,0,'standing arm raise and lower is not a pull-up')
const standingPull=pullupDetector();for(const [time,stage] of [[0,'hang'],[200,'hang'],[400,'hang'],[500,'arm-flex'],[700,'arm-flex'],[800,'hang'],[1000,'hang']])standingPull.update(pullPose(stage,time));assert.equal(standingPull.state.count,0,'standing arm flexion without torso rise is not a pull-up')
const approaching=pullupDetector();for(const time of [0,200,400,600,800])approaching.update(pullPose('down',time));assert.equal(approaching.state.phase,'IDLE','approaching the bar does not establish a hang');assert.equal(approaching.state.count,0)
const stillHang=pullupDetector();for(const time of [0,200,400,600,800,1000])stillHang.update(pullPose('hang',time));assert.equal(stillHang.state.phase,'HANG','stationary hanging remains in HANG');assert.equal(stillHang.state.count,0)
const threePulls=pullupDetector();const threeEvents=[...fullPullupCycle(threePulls,0),...fullPullupCycle(threePulls,1400),...fullPullupCycle(threePulls,2800)];total(threeEvents,3,'three strict pull-ups')
const dismount=pullupDetector();const firstRep=fullPullupCycle(dismount,0);dismount.update(pullPose('down',1400));for(const time of [1600,1800,2000])dismount.update(pullPose('down',time));assert.equal(dismount.state.count,1,'dismount and approach do not add another rep');total(firstRep,1,'initial dismount scenario')
const lost=pullupDetector();lost.update(pullPose('hang',0));lost.update(pullPose('hang',200));lost.update(pullPose('hang',400));lost.update(pullPose('top',500));lost.update(pullPose('top',600));lost.update(pullPose('top',700,0,[0,11,12,13,14,15,16]));assert.equal(lost.state.phase,'IDLE','tracking loss resets an unfinished pull-up');lost.update(pullPose('hang',900));lost.update(pullPose('hang',1100));assert.equal(lost.state.count,0,'tracking loss cannot complete a pull-up')
const croppedSide=pullupDetector();total(fullPullupCycle(croppedSide,0,Math.PI/2,[12,14,16,23,24,25,26,27,28,29,30,31,32]),1,'cropped side-view pull-up without hips or feet')
const person=(x=.3)=>[{label:'person',score:.86,box:{x,y:.1,width:.3,height:.8}}]
const nonPeople=[{label:'sports ball',score:.99,box:{x:.3,y:.1,width:.3,height:.8}},{label:'chair',score:.95,box:{x:.3,y:.1,width:.3,height:.8}}]
const absent=new PersonPresenceGate();for(let t=0;t<1200;t+=200)assert.equal(absent.update(nonPeople,t),false,'objects and camera movement cannot confirm a person')
const intermittent=new PersonPresenceGate();for(const [t,h] of [[0,true],[200,false],[400,true],[600,false],[800,true]])assert.equal(intermittent.update(h?person():[],t),false,'isolated false positives cannot confirm a person')
const stable=new PersonPresenceGate();assert.equal(stable.update(person(),0),false);assert.equal(stable.update(person(.31),200),false);assert.equal(stable.update(person(.32),400),true,'stable person detections open the gate after temporal confirmation')
assert.equal(stable.update([],600),true,'one missed detection is tolerated');assert.equal(stable.update([],800),true,'two missed detections are tolerated');assert.equal(stable.update([],1000),false,'three misses close the rep gate')
const moving=new PersonPresenceGate();moving.update(person(.05),0);moving.update(person(.4),200);moving.update(person(.75),400);assert.equal(moving.confirmed,false,'large detection jumps reset temporal confirmation')
console.log('Exercise phase checks passed at 3 synthetic yaws; person gate rejects non-person and intermittent detections, confirms stable detections, and closes after misses.')
