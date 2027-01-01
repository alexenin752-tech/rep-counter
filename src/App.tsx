import { useCallback, useEffect, useRef, useState } from 'react'
import { FilesetResolver, ObjectDetector, PoseLandmarker, type PoseLandmarkerResult } from '@mediapipe/tasks-vision'
import { squatDetector } from './detectors/squatDetector'
import { PUSHUP_CONNECTIONS, PUSHUP_LANDMARK_INDICES, pushupDetector } from './detectors/pushupDetector'
import { pullupDetector } from './detectors/pullupDetector'
import { pistolSquatDetector } from './detectors/pistolSquatDetector'
import { PersonPresenceGate, type PersonCandidate } from './detectors/personPresence'
import { PushupPoseTracker, type PushupTrackingFrame } from './detectors/pushupTracking'
import { PushupPresenceGate, type PushupPresenceState } from './detectors/pushupPresence'
import { cameraView, type CameraView, type Pose, type RepEvent } from './detectors/types'
type Status = 'idle' | 'loading' | 'running' | 'error'
type Exercise = 'squat' | 'pushup' | 'pullup' | 'pistol'
type WorkoutDetector = { update(pose: Pose, threshold?: number): RepEvent | null; reset(): void; resetCycle(): void }
const EXERCISES: Array<{id:Exercise;name:string;icon:string;hint:string}> = [
  {id:'squat',name:'Приседания',icon:'🏋️',hint:'3D оценка позы'}, {id:'pushup',name:'Отжимания',icon:'🤸',hint:'3D оценка позы'},
  {id:'pullup',name:'Подтягивания',icon:'🧗',hint:'3D оценка позы'}, {id:'pistol',name:'Пистолетики',icon:'🦵',hint:'Независимо по ногам'},
]

const WASM_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.32/wasm'
const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task'
const PERSON_MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite'
const PERSON_CHECK_INTERVAL_MS = 220
const emptyPushupTracking=():PushupTrackingFrame=>({landmarkerCalled:false,poseDetected:false,usable:false,pose:null,displayPose:null,visibleJointCount:0,offscreenJoints:[],visibility:{leftShoulder:null,rightShoulder:null,leftElbow:null,rightElbow:null,leftWrist:null,rightWrist:null},lastVisibility:{leftShoulder:null,rightShoulder:null,leftElbow:null,rightElbow:null,leftWrist:null,rightWrist:null},jointAgeMs:{leftShoulder:null,rightShoulder:null,leftElbow:null,rightElbow:null,leftWrist:null,rightWrist:null},lastSuccessfulAt:null,lostFrames:0,lossDurationMs:0,reason:'Ожидаю кадр с позой'})
const emptyPushupPresence=():PushupPresenceState=>({confirmed:false,fresh:false,visibleJointCount:0,usedArm:'none',lostMs:0,reason:'Ожидаю верх тела',source:'none'})
const CONNECTIONS: Array<[number, number]> = [
  [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24],
  [23, 24], [23, 25], [25, 27], [27, 29], [29, 31], [24, 26], [26, 28], [28, 30], [30, 32],
]

function speak(text: string) {
  if (!('speechSynthesis' in window)) return
  window.speechSynthesis.cancel()
  const utterance = new SpeechSynthesisUtterance(text)
  utterance.lang = 'ru-RU'
  utterance.rate = 1
  window.speechSynthesis.speak(utterance)
}

async function createPersonDetector(vision: Awaited<ReturnType<typeof FilesetResolver.forVisionTasks>>) {
  const options = (delegate: 'GPU'|'CPU') => ({
    baseOptions: { modelAssetPath: PERSON_MODEL_URL, delegate }, runningMode: 'VIDEO' as const,
    scoreThreshold: .45, maxResults: 4, categoryAllowlist: ['person'],
  })
  try { return await ObjectDetector.createFromOptions(vision, options('GPU')) }
  catch { return ObjectDetector.createFromOptions(vision, options('CPU')) }
}

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const landmarkerRef = useRef<PoseLandmarker | null>(null)
  const personDetectorRef = useRef<ObjectDetector | null>(null)
  const personGateRef = useRef(new PersonPresenceGate())
  const lastPersonCheckRef = useRef(0)
  const streamRef = useRef<MediaStream | null>(null)
  const frameRef = useRef<number>(0)
  const detectorRef = useRef<WorkoutDetector>(squatDetector())
  const pushupRef = useRef<ReturnType<typeof pushupDetector> | null>(null)
  const pushupTrackerRef = useRef(new PushupPoseTracker())
  const pushupPresenceRef = useRef(new PushupPresenceGate())
  const pushupPersonCandidateRef = useRef(false)
  const pushupLossResetRef = useRef(false)
  const lastPushupDiagnosticsRef = useRef(0)
  const processRepsRef = useRef<(result: PoseLandmarkerResult) => void>(()=>{})
  const pistolRef = useRef<ReturnType<typeof pistolSquatDetector> | null>(null)
  const filteredRef = useRef<Pose | null>(null)
  const repRef = useRef(0)
  const lastSpokenRef = useRef(0)
  const [status, setStatus] = useState<Status>('idle')
  const [count, setCount] = useState(0)
  const [message, setMessage] = useState('Поставь телефон так, чтобы тело было видно целиком')
  const [voiceEnabled, setVoiceEnabled] = useState(true)
  const [threshold, setThreshold] = useState(105)
  const [cameraFacing, setCameraFacing] = useState<'environment' | 'user'>('environment')
  const [exercise, setExercise] = useState<Exercise>('squat')
  const exerciseRef=useRef<Exercise>(exercise)
  exerciseRef.current=exercise
  const [legCounts, setLegCounts] = useState({left:0,right:0})
  const [viewLabel, setViewLabel] = useState('Ожидание позы')
  const [pushupFrame,setPushupFrame]=useState(()=>({detector:pushupDetector().state,tracking:emptyPushupTracking(),presence:emptyPushupPresence(),at:0}))

  const stop = useCallback(() => {
    cancelAnimationFrame(frameRef.current)
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    landmarkerRef.current?.close()
    landmarkerRef.current = null
    personDetectorRef.current?.close()
    personDetectorRef.current = null
    personGateRef.current.reset()
    lastPersonCheckRef.current = 0
    setStatus('idle')
    setMessage('Тренировка остановлена')
  }, [])

  const drawPose = useCallback((result: PoseLandmarkerResult|null, currentExercise:Exercise, trackedPose?:Pose|null) => {
    const canvas = canvasRef.current
    const video = videoRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx || !video) return
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.lineWidth = Math.max(3, canvas.width * 0.004)
    ctx.strokeStyle = '#9cf56b'
    ctx.fillStyle = '#ffffff'
    if(currentExercise==='pushup'){
      if(!trackedPose)return
      for(const [start,end] of PUSHUP_CONNECTIONS){
        const a=trackedPose[start],b=trackedPose[end]
        if(!a||!b)continue
        const fresh=(a.visibility??0)>=.45&&(b.visibility??0)>=.45
        ctx.strokeStyle=fresh?'#9cf56b':'#758078'
        ctx.setLineDash(fresh?[]:[5,5])
        ctx.beginPath();ctx.moveTo((a.screenX??a.x)*canvas.width,(a.screenY??a.y)*canvas.height);ctx.lineTo((b.screenX??b.x)*canvas.width,(b.screenY??b.y)*canvas.height);ctx.stroke()
      }
      ctx.setLineDash([])
      for(const index of PUSHUP_LANDMARK_INDICES){
        const point=trackedPose[index]
        if(!point)continue
        ctx.fillStyle=(point.visibility??0)>=.45?'#ffffff':'#9aa39a'
        ctx.beginPath();ctx.arc((point.screenX??point.x)*canvas.width,(point.screenY??point.y)*canvas.height,Math.max(4,canvas.width*.006),0,Math.PI*2);ctx.fill()
      }
      return
    }
    const landmarks = result?.landmarks[0]
    if (!landmarks) return
    for (const [start, end] of CONNECTIONS) {
      const a = landmarks[start]
      const b = landmarks[end]
      if (a && b && (a.visibility ?? 1) > 0.45 && (b.visibility ?? 1) > 0.45) {
        ctx.beginPath()
        ctx.moveTo(a.x * canvas.width, a.y * canvas.height)
        ctx.lineTo(b.x * canvas.width, b.y * canvas.height)
        ctx.stroke()
      }
    }
    for (const index of [11,12,23,24,25,26,27,28]) {
      const point = landmarks[index]
      if (point && (point.visibility ?? 1) > 0.45) {
        ctx.beginPath()
        ctx.arc(point.x * canvas.width, point.y * canvas.height, Math.max(4, canvas.width * 0.006), 0, Math.PI * 2)
        ctx.fill()
      }
    }
  }, [])

  const processReps = useCallback((result: PoseLandmarkerResult) => {
    const imageLandmarks = result.landmarks[0]
    const worldLandmarks = result.worldLandmarks[0]
    if(exercise==='pushup'){
      const now=performance.now()
      const presence=pushupPresenceRef.current.update(imageLandmarks,now,pushupPersonCandidateRef.current)
      if(!presence.confirmed){
        const tracking=pushupTrackerRef.current.noteUnavailable(now,presence.reason)
        drawPose(result,'pushup',tracking.displayPose)
        pushupRef.current?.pauseTracking?.(now)
        if(tracking.lossDurationMs>=pushupTrackerRef.current.resetAfterMs&&!pushupLossResetRef.current){pushupRef.current?.resetCycle();pushupLossResetRef.current=true}
        const pausedState=pushupRef.current?{...pushupRef.current.state,leftAngle:null,rightAngle:null,visibility:tracking.visibility}:pushupDetector().state
        setPushupFrame({detector:pausedState,tracking,presence,at:now})
        lastPushupDiagnosticsRef.current=now
        setMessage(presence.reason)
        return
      }
      const tracking=pushupTrackerRef.current.update(imageLandmarks,worldLandmarks,now)
      drawPose(result,'pushup',tracking.displayPose)
      if(!tracking.usable||!tracking.pose||!pushupRef.current){
        pushupRef.current?.pauseTracking?.(now)
        if(tracking.lossDurationMs>=pushupTrackerRef.current.resetAfterMs&&!pushupLossResetRef.current){
          pushupRef.current?.resetCycle()
          pushupLossResetRef.current=true
        }
        lastPushupDiagnosticsRef.current=now
        const pausedState=pushupRef.current?{...pushupRef.current.state,leftAngle:null,rightAngle:null,visibility:tracking.visibility}:pushupDetector().state
        setPushupFrame({detector:pausedState,tracking,presence,at:now})
        setMessage(tracking.reason)
        return
      }
      pushupLossResetRef.current=false
      const event=pushupRef.current.update(tracking.pose,threshold)
      setPushupFrame({detector:{...pushupRef.current.state},tracking,presence,at:now})
      lastPushupDiagnosticsRef.current=now
      if(event){
        setMessage(event.message);repRef.current=event.count;setCount(event.count)
        if(voiceEnabled&&event.count!==lastSpokenRef.current){speak(String(event.count));lastSpokenRef.current=event.count}
      }else if(now-lastPushupDiagnosticsRef.current<100)setMessage(pushupRef.current.state.reason)
      return
    }
    if (!personGateRef.current.confirmed) return
    if (!imageLandmarks || !worldLandmarks || imageLandmarks.length!==worldLandmarks.length) {
      detectorRef.current.resetCycle()
      filteredRef.current=null
      setMessage(exercise==='pullup'?'Не вижу голову и руки — верни их в кадр и проверь освещение':'Не вижу 3D позу — отойди дальше и проверь освещение')
      return
    }
    const orientation=cameraView(imageLandmarks)
    const label:Record<CameraView,string>={front:'Фронтальный ракурс',diagonal:'Диагональный ракурс',side:'Боковой ракурс',uncertain:'Ракурс неясен'}
    setViewLabel(label[orientation.cameraView])
    const previous = filteredRef.current
    const filtered = new Array(worldLandmarks.length) as Pose
    const relevantIndices=worldLandmarks.map((_,index)=>index)
    for(const index of relevantIndices){
      const point=worldLandmarks[index]
      const old = previous?.[index]
      const image=imageLandmarks[index]
      if(!point||!image)continue
      filtered[index]=old ? {...point,visibility:image.visibility??point.visibility,x:old.x*.65+point.x*.35,y:old.y*.65+point.y*.35,z:(old.z??0)*.65+(point.z??0)*.35,screenX:(old.screenX??image.x)*.65+image.x*.35,screenY:(old.screenY??image.y)*.65+image.y*.35} : {...point,visibility:image.visibility??point.visibility,screenX:image.x,screenY:image.y}
    }
    filtered.cameraView=orientation.cameraView;filtered.viewConfidence=orientation.viewConfidence
    filtered.timestamp=performance.now()
    filteredRef.current = filtered
    const event=detectorRef.current.update(filtered,threshold)
    if(!event)return
    setMessage(event.message)
    repRef.current=event.count
    setCount(event.count)
    if(exercise==='pistol'&&pistolRef.current)setLegCounts({left:pistolRef.current.state.left,right:pistolRef.current.state.right})
    if(event.message.includes('засчитан')&&voiceEnabled&&event.count!==lastSpokenRef.current){speak(String(event.count));lastSpokenRef.current=event.count}
  }, [exercise, threshold, voiceEnabled])
  processRepsRef.current=processReps

  const start = useCallback(async () => {
    try {
      setStatus('loading')
      setMessage('Загружаю распознавание тела…')
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Камера недоступна. Открой приложение по HTTPS или через localhost.')
      const vision = await FilesetResolver.forVisionTasks(WASM_URL)
      const landmarker = await PoseLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: 'GPU' },
        runningMode: 'VIDEO',
        numPoses: 1,
        minPoseDetectionConfidence: 0.55,
        minPosePresenceConfidence: 0.55,
        minTrackingConfidence: 0.55,
      })
      landmarkerRef.current = landmarker
      const personDetector = await createPersonDetector(vision)
      personDetectorRef.current = personDetector
      personGateRef.current.reset()
      lastPersonCheckRef.current = 0
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: cameraFacing, width: { ideal: 1280 }, height: { ideal: 720 } },
      })
      streamRef.current = stream
      const video = videoRef.current
      if (!video) throw new Error('Не найден видеоплеер')
      video.srcObject = stream
      await video.play()
      repRef.current = 0
      lastSpokenRef.current = 0
      detectorRef.current.reset()
      if(exercise==='pushup'&&pushupRef.current){pushupTrackerRef.current.clear();pushupPresenceRef.current.reset();pushupLossResetRef.current=false}
      filteredRef.current = null
      setCount(0)
      setStatus('running')
      setMessage('Подтверждаю присутствие человека…')
      const loop = () => {
        const currentVideo = videoRef.current
        const currentLandmarker = landmarkerRef.current
        const currentPersonDetector = personDetectorRef.current
        if (currentVideo && currentLandmarker && currentPersonDetector && currentVideo.readyState >= 2) {
          const now = performance.now()
          if (now-lastPersonCheckRef.current >= PERSON_CHECK_INTERVAL_MS) {
            lastPersonCheckRef.current=now
            const wasConfirmed=personGateRef.current.confirmed
            const detections=currentPersonDetector.detectForVideo(currentVideo,now).detections
            const candidates:PersonCandidate[]=detections.flatMap(detection=>{
              const category=detection.categories.find(item=>item.categoryName.toLowerCase()==='person')
              const box=detection.boundingBox
              if(!category||!box||!currentVideo.videoWidth||!currentVideo.videoHeight)return[]
              return [{label:category.categoryName,score:category.score,box:{x:box.originX/currentVideo.videoWidth,y:box.originY/currentVideo.videoHeight,width:box.width/currentVideo.videoWidth,height:box.height/currentVideo.videoHeight}}]
            })
            pushupPersonCandidateRef.current=candidates.some(candidate=>candidate.score>=.52)
            personGateRef.current.update(candidates,now)
            if(wasConfirmed&&!personGateRef.current.confirmed){
              if(exerciseRef.current!=='pushup')detectorRef.current.resetCycle()
            }
            if(!wasConfirmed&&personGateRef.current.confirmed)setMessage('Человек подтверждён — начинай упражнение')
          }
          if(exerciseRef.current==='pushup'||personGateRef.current.confirmed){
            const result = currentLandmarker.detectForVideo(currentVideo, now)
            if(exerciseRef.current!=='pushup')drawPose(result,exerciseRef.current)
            processRepsRef.current(result)
          } else {
            const ctx=canvasRef.current?.getContext('2d')
            if(ctx&&canvasRef.current)ctx.clearRect(0,0,canvasRef.current.width,canvasRef.current.height)
            setMessage(exerciseRef.current==='pullup'?'Человек ещё не подтверждён — покажи голову, плечи и руки':'Человек ещё не подтверждён — покажи тело в кадре')
          }
        }
        frameRef.current = requestAnimationFrame(loop)
      }
      frameRef.current = requestAnimationFrame(loop)
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Не удалось запустить камеру'
      setMessage(reason)
      setStatus('error')
      streamRef.current?.getTracks().forEach((track) => track.stop())
      landmarkerRef.current?.close()
      personDetectorRef.current?.close()
      landmarkerRef.current = null
      personDetectorRef.current = null
      personGateRef.current.reset()
    }
  }, [cameraFacing, drawPose, exercise, processReps])

  useEffect(() => () => {
    cancelAnimationFrame(frameRef.current)
    streamRef.current?.getTracks().forEach((track) => track.stop())
    landmarkerRef.current?.close()
    personDetectorRef.current?.close()
  }, [])

  const reset = () => {
    repRef.current = 0
    lastSpokenRef.current = 0
    detectorRef.current.reset()
    if(exercise==='pushup'&&pushupRef.current){pushupPresenceRef.current.reset();pushupTrackerRef.current.clear();setPushupFrame({detector:pushupRef.current.state,tracking:emptyPushupTracking(),presence:emptyPushupPresence(),at:performance.now()})}
    setLegCounts({left:0,right:0})
    filteredRef.current = null
    setCount(0)
    setMessage('Счётчик сброшен. Встань прямо.')
  }

  const selectExercise=(next:Exercise)=>{
    setExercise(next)
    if(next==='squat'){detectorRef.current=squatDetector();pushupRef.current=null;pistolRef.current=null}
    else if(next==='pushup'){const detector=pushupDetector();detectorRef.current=detector;pushupRef.current=detector;pistolRef.current=null;pushupTrackerRef.current.clear();pushupPresenceRef.current.reset();pushupLossResetRef.current=false;setPushupFrame({detector:detector.state,tracking:emptyPushupTracking(),presence:emptyPushupPresence(),at:performance.now()})}
    else if(next==='pullup'){detectorRef.current=pullupDetector();pushupRef.current=null;pistolRef.current=null}
    else {const detector=pistolSquatDetector();detectorRef.current=detector;pistolRef.current=detector;pushupRef.current=null}
    repRef.current=0;lastSpokenRef.current=0;filteredRef.current=null
    setCount(0);setLegCounts({left:0,right:0})
    setMessage(next==='squat'?'Покажи тело целиком и начни из положения стоя.':next==='pushup'?'Прими ровную планку и держи ключевые суставы в кадре.':next==='pullup'?'Покажи полный вис и верхнюю точку у перекладины.':'Выбери опорную ногу и подними вторую.')
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand-mark">R</div>
        <div><div className="brand-name">REP<span>COUNT</span></div><div className="brand-caption">AI WORKOUT COMPANION</div></div>
        <div className={`status-dot ${status}`}><i />{status === 'running' ? 'КАМЕРА ВКЛЮЧЕНА' : status === 'loading' ? 'ЗАГРУЗКА' : 'ГОТОВ К РАБОТЕ'}</div>
      </header>

      <section className="intro">
        <p className="eyebrow">ТРЕНИРОВКА · 01</p>
        <h1>Сосредоточься<br /><em>на движении.</em></h1>
        <p className="subheading">Я посчитаю повторения за тебя.</p>
      </section>

      <section className="exercise-picker" aria-label="Выбор упражнения">
        {EXERCISES.map(item=><button key={item.id} className={`exercise-card ${exercise===item.id?'active':''}`} onClick={()=>selectExercise(item.id)} aria-pressed={exercise===item.id}>
          <span className="exercise-illustration" aria-hidden="true">{item.icon}</span><strong>{item.name}</strong><small>{item.hint}</small>
        </button>)}
      </section>

      <section className="workout-card">
        <div className="camera-frame">
          <video ref={videoRef} className="camera-video" playsInline muted />
          <canvas ref={canvasRef} className="pose-canvas" />
          {status !== 'running' && <div className="camera-placeholder"><div className="camera-icon">◎</div><strong>Твоё пространство для движения</strong><span>{exercise==='pullup'?'Для подтягиваний покажи голову, плечи, локти и запястья':'Поставь телефон так, чтобы тело было видно целиком'}</span></div>}
          <div className="camera-label"><span /> LIVE POSE TRACKING · {viewLabel.toLocaleUpperCase('ru')}</div>
        </div>

        <div className="counter-area">
          <div className="counter-heading"><span>ПОВТОРЕНИЯ</span><span className="exercise-tag">{EXERCISES.find(item=>item.id===exercise)?.name.toLocaleUpperCase('ru')}</span></div>
          <div className="counter-number">{String(exercise==='pushup'?pushupFrame.detector.count:count).padStart(2, '0')}</div>
          {exercise==='pistol'&&<div className="leg-counts"><span>Левая нога <b>{legCounts.left}</b></span><span>Правая нога <b>{legCounts.right}</b></span></div>}
          <div className="feedback"><span className="feedback-pulse" />{message}</div>
        </div>

        {exercise==='pushup'&&<section className="pushup-diagnostics" aria-label="Диагностика отжиманий">
          <div className="diagnostic-title">ДИАГНОСТИКА ОТЖИМАНИЙ</div>
          <div className="diagnostic-summary"><span>Фаза <b>{pushupFrame.detector.phase}</b></span><span>Рабочая рука <b>{pushupFrame.detector.usedArm==='both'?'обе':pushupFrame.detector.usedArm==='left'?'левая':pushupFrame.detector.usedArm==='right'?'правая':'нет'}</b></span><span>Кадр <b>{pushupFrame.at?`${(pushupFrame.at/1000).toFixed(2)} с`: '—'}</b></span></div>
          <div className="diagnostic-angles"><span>Локоть слева <b>{pushupFrame.detector.leftAngle===null?'—':`${Math.round(pushupFrame.detector.leftAngle)}°`}</b></span><span>Локоть справа <b>{pushupFrame.detector.rightAngle===null?'—':`${Math.round(pushupFrame.detector.rightAngle)}°`}</b></span></div>
          <div className="diagnostic-visibility">{([['Левое плечо',pushupFrame.detector.visibility.leftShoulder],['Правое плечо',pushupFrame.detector.visibility.rightShoulder],['Левый локоть',pushupFrame.detector.visibility.leftElbow],['Правый локоть',pushupFrame.detector.visibility.rightElbow],['Левое запястье',pushupFrame.detector.visibility.leftWrist],['Правое запястье',pushupFrame.detector.visibility.rightWrist]] as Array<[string,number|null]>).map(([label,value])=><span key={label}>{label}<b>{value===null?'нет':`${Math.round(value*100)}%`}</b></span>)}</div>
          <div className="diagnostic-reason">{pushupFrame.detector.reason}</div>
        </section>}
        {exercise==='pushup'&&<section className="pose-tracking-diagnostics" aria-label="Состояние трекинга позы">
          <div className="diagnostic-title">СОСТОЯНИЕ ТРЕКИНГА</div>
          <div className="tracking-summary"><span>Pose detected <b>{String(pushupFrame.tracking.poseDetected)}</b></span><span>Person подтверждён <b>{String(pushupFrame.presence.confirmed)} · {pushupFrame.presence.source}</b></span><span>Видимых точек <b>{pushupFrame.tracking.visibleJointCount}/6</b></span><span>Потеряно кадров подряд <b>{pushupFrame.tracking.lostFrames}</b></span><span>Последняя успешная поза <b>{pushupFrame.tracking.lastSuccessfulAt===null?'нет':`${Math.max(0,(pushupFrame.at-pushupFrame.tracking.lastSuccessfulAt)/1000).toFixed(1)} с назад`}</b></span></div>
          <div className="diagnostic-visibility">{([['Левое плечо','leftShoulder'],['Правое плечо','rightShoulder'],['Левый локоть','leftElbow'],['Правый локоть','rightElbow'],['Левое запястье','leftWrist'],['Правое запястье','rightWrist']] as Array<[string,keyof PushupTrackingFrame['visibility']]>).map(([label,key])=>{const current=pushupFrame.tracking.visibility[key],last=pushupFrame.tracking.lastVisibility[key],age=pushupFrame.tracking.jointAgeMs[key];return <span key={label}>{label}<b>{current===null?'сейчас нет':`сейчас ${Math.round(current*100)}%`}</b><small>{last===null?'последнее: нет данных':`последнее ${Math.round(last*100)}% · ${age===null?'?':`${(age/1000).toFixed(1)} с`}`}</small></span>})}</div>
          <div className="diagnostic-reason">{pushupFrame.presence.confirmed?pushupFrame.tracking.reason:pushupFrame.presence.reason}</div>
          <div className="tracking-footer">Фаза {pushupFrame.detector.phase} · используется {pushupFrame.detector.usedArm==='both'?'обе руки':pushupFrame.detector.usedArm==='left'?'левая':pushupFrame.detector.usedArm==='right'?'правая':'нет'}</div>
        </section>}

        <div className="controls">
          {status === 'running' ? <button className="primary-button stop-button" onClick={stop}>Завершить тренировку</button> : <button className="primary-button" onClick={start} disabled={status === 'loading'}>{status === 'loading' ? 'Подготавливаю камеру…' : 'Начать тренировку'} <span>↗</span></button>}
          <div className="secondary-controls">
            <button className={`text-button ${voiceEnabled ? 'selected' : ''}`} onClick={() => setVoiceEnabled((value) => !value)}>{voiceEnabled ? '◖ Звук включён' : '◖ Звук выключен'}</button>
            <button className="text-button" onClick={reset}>Сбросить счёт</button>
          </div>
        </div>
      </section>

      <section className="settings-panel">
        {exercise==='squat'||exercise==='pistol'?<><div className="settings-title"><div><p className="eyebrow">НАСТРОЙКИ · {exercise==='pistol'?'ПИСТОЛЕТИКИ':'ПРИСЕДАНИЯ'}</p><h2>Чувствительность</h2></div><span>{threshold}°</span></div>
        <input aria-label="Порог глубины приседания" type="range" min="85" max="125" value={threshold} onChange={(event) => setThreshold(Number(event.target.value))} />
        <div className="range-labels"><span>Глубже</span><span>Легче засчитать</span></div></>:<div className="settings-title"><div><p className="eyebrow">НАСТРОЙКИ · {exercise==='pushup'?'ОТЖИМАНИЯ':'ПОДТЯГИВАНИЯ'}</p><h2>{exercise==='pushup'?'Глубина задаётся сгибанием локтя':'Полный цикл: вис → верх → вис'}</h2></div></div>}
        <div className="settings-row"><span>Камера</span><select value={cameraFacing} onChange={(event) => setCameraFacing(event.target.value as 'environment' | 'user')} disabled={status === 'running' || status === 'loading'}><option value="environment">Основная</option><option value="user">Фронтальная</option></select></div>
      </section>

      <footer>Обработка видео выполняется на устройстве. Видео не записывается и не отправляется на сервер.</footer>
    </main>
  )
}
