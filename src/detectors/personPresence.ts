export type PersonBox = { x: number; y: number; width: number; height: number }
export type PersonCandidate = { label: string; score: number; box: PersonBox }

/** Requires sustained person detections at a consistent image location before opening the rep-count gate. */
export class PersonPresenceGate {
  private positiveStreak = 0
  private missedStreak = 0
  private firstHitAt = 0
  private lastHitAt = 0
  private lastBox: PersonBox | null = null
  private active = false

  get confirmed() { return this.active }

  reset() {
    this.positiveStreak = 0
    this.missedStreak = 0
    this.firstHitAt = 0
    this.lastHitAt = 0
    this.lastBox = null
    this.active = false
  }

  update(candidates: PersonCandidate[], now: number) {
    const candidate = candidates
      .filter(item => item.label.toLowerCase() === 'person' && item.score >= .52 && this.validBox(item.box))
      .sort((a,b) => b.score-a.score)[0]
    const continuous = candidate && (!this.lastBox || this.centerDistance(candidate.box,this.lastBox) <= .28)
    if (candidate && continuous) {
      if (this.positiveStreak === 0) this.firstHitAt = now
      this.positiveStreak++
      this.missedStreak = 0
      this.lastHitAt = now
      this.lastBox = candidate.box
      if (this.positiveStreak >= 3 && now-this.firstHitAt >= 400) this.active = true
    } else {
      this.positiveStreak = 0
      this.firstHitAt = 0
      this.missedStreak++
      if (this.missedStreak >= 3 || now-this.lastHitAt > 900) this.active = false
      if (this.missedStreak >= 3) this.lastBox = null
    }
    return this.active
  }

  private validBox(box: PersonBox) {
    return [box.x,box.y,box.width,box.height].every(Number.isFinite) && box.width > 0 && box.height > 0
  }

  private centerDistance(a: PersonBox,b: PersonBox) {
    return Math.hypot((a.x+a.width/2)-(b.x+b.width/2),(a.y+a.height/2)-(b.y+b.height/2))
  }
}
