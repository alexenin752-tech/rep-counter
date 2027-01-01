export type Landmark = { x: number; y: number; z?: number; visibility?: number; screenX?: number; screenY?: number }
export type CameraView = 'front' | 'diagonal' | 'side' | 'uncertain'
export type Pose = Landmark[] & { cameraView?: CameraView; viewConfidence?: number; timestamp?: number }
export type RepEvent = { count: number; message: string; completed?: 'left' | 'right' }
export type Detector<T> = { state: T; update(pose: Pose, threshold?: number): RepEvent | null; reset(): void; resetCycle(): void; pauseTracking?(now?:number): void }

export const visible = (p?: Landmark, confidence = 0.55) => Boolean(p && (p.visibility ?? 1) >= confidence)
export function angle(a: Landmark, b: Landmark, c: Landmark) {
  const ab = [a.x-b.x,a.y-b.y,(a.z??0)-(b.z??0)]
  const cb = [c.x-b.x,c.y-b.y,(c.z??0)-(b.z??0)]
  const dot = ab.reduce((sum,value,index)=>sum+value*cb[index],0)
  const abLength = Math.hypot(...ab), cbLength = Math.hypot(...cb)
  if (abLength < 1e-5 || cbLength < 1e-5) return NaN
  return Math.acos(Math.max(-1,Math.min(1,dot/(abLength*cbLength))))*180/Math.PI
}
export const distance = (a: Landmark, b: Landmark) => Math.hypot(a.x-b.x,a.y-b.y,(a.z??0)-(b.z??0))
export const screenY = (p: Landmark) => p.screenY ?? p.y
export const average = (values: number[]) => values.length ? values.reduce((a,b)=>a+b,0)/values.length : NaN

export function cameraView(image: Landmark[]): { cameraView: CameraView; viewConfidence: number } {
  const shoulders=[image[11],image[12]], hips=[image[23],image[24]]
  if (![...shoulders,...hips].every(point=>visible(point,.5))) return {cameraView:'uncertain',viewConfidence:0}
  const shoulderWidth=Math.abs(shoulders[0].x-shoulders[1].x)
  const torsoHeight=Math.max(.08,Math.abs((shoulders[0].y+shoulders[1].y-hips[0].y-hips[1].y)/2))
  const ratio=shoulderWidth/torsoHeight
  const confidence=Math.min(1,Math.abs(ratio-.5)/.5)
  if (ratio > .72) return {cameraView:'front',viewConfidence:confidence}
  if (ratio < .32) return {cameraView:'side',viewConfidence:confidence}
  return {cameraView:'diagonal',viewConfidence:Math.max(.35,1-Math.abs(ratio-.52)/.25)}
}

export function reliable(pose: Pose, indices: number[], minimum=.55) {
  return indices.every(index=>visible(pose[index],minimum) && Number.isFinite(pose[index]?.x) && Number.isFinite(pose[index]?.y))
}
