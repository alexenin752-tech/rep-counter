import { angle, average, reliable, type Detector, type Pose } from './types'
type State = { phase: 'standing' | 'descending' | 'bottom' | 'ascending'; count: number }
export function squatDetector(): Detector<State> {
  const initial = (): State => ({ phase: 'standing', count: 0 })
  let state = initial()
  return { get state() { return state }, reset() { state = initial() }, resetCycle() { state.phase='standing' }, update(pose: Pose, threshold = 105) {
    const sides = [[23,25,27],[24,26,28]].filter(side=>reliable(pose,side))
    if (!sides.length) return { count: state.count, message: 'Не вижу таз, колени и голеностопы достаточно чётко — отойди и повернись к камере' }
    const k = average(sides.map(side=>angle(pose[side[0]],pose[side[1]],pose[side[2]])).filter(Number.isFinite))
    if (!Number.isFinite(k)) return {count:state.count,message:'Удерживайся в кадре, пока стабилизируются точки суставов'}
    if (k > 155) { if (state.phase === 'bottom' || state.phase === 'ascending' || state.phase === 'descending') { state.count++; state.phase='standing'; return { count: state.count, message:'Повторение засчитано' } } state.phase='standing'; return {count:state.count,message:'Встань прямо и начинай приседание'} }
    if (k < threshold) { state.phase='bottom'; return {count:state.count,message:'Нижняя точка'} }
    if (state.phase === 'standing') { state.phase='descending'; return {count:state.count,message:'Опускайся'} }
    if (state.phase === 'bottom') { state.phase='ascending'; return {count:state.count,message:'Поднимайся'} }
    return null
  } }
}
