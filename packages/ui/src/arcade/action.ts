import { gem, ship, star, type Pixels } from "./art"
import { boardWidth as width, random, Round, type Control } from "./game"

const horizontal = ["left", "right"] as const
const rock = ["  RR  ", " RORR ", "RRR#RR", "R#RROR", " RR#R ", "  RR  "]
const pom = [
  "  hi   ih  ",
  " iegghggei ",
  " hgkhwhkgh ",
  "ihwvvkvvwhi",
  " iwwnpnwwi ",
  "  iwvvvwi  ",
  "  vw   wv  ",
]

const stars = [
  [3, 4], [9, 13], [14, 1], [19, 7], [22, 18], [31, 4], [34, 12], [38, 2], [44, 9], [48, 19],
  [51, 3], [4, 21], [11, 9], [16, 16], [25, 2], [29, 20], [40, 16], [45, 4], [53, 14], [2, 11],
] as const

function sky(board: Pixels, drift = 0): void {
  stars.forEach(([x, y], i) => board.rect(x, (y + drift) % 22, 1, 1, i % 4 ? "S" : "H"))
}

function laneAt(x: number, count: number): number {
  return Math.max(0, Math.min(count - 1, Math.floor(x * count / width)))
}

abstract class ThreeLives extends Round {
  lives = 3
  flash = 0

  protected miss(): void {
    this.flash = 4
    if (--this.lives === 0) this.result = "lost"
  }
}

export class StarCatch extends ThreeLives {
  readonly goal = 12
  readonly controls = horizontal
  lane = 2
  drops = [{ lane: 2, y: 3, bomb: false }]
  private wait = 13
  private count = 0

  input(key: Control): void {
    if (key === "left") this.lane = Math.max(0, this.lane - 1)
    if (key === "right") this.lane = Math.min(4, this.lane + 1)
  }

  tap(x: number): void { this.lane = laneAt(x, 5) }

  tick(): void {
    if (this.flash) this.flash--
    for (const drop of this.drops) drop.y++
    const first = this.drops[0]
    if (first && first.y >= 17) {
      this.drops.shift()
      const caught = first.lane === this.lane
      if (first.bomb === caught) this.miss()
      else if (caught) this.point()
    }
    if (--this.wait === 0) {
      this.drops.push({ lane: random(5), y: -3, bomb: ++this.count % 4 === 2 })
      this.wait = 14 - Math.floor(this.score / 2)
    }
  }

  paint(b: Pixels): void {
    sky(b)
    for (let lane = 0; lane < 5; lane++) {
      const x = lane * 11 + 5
      for (let y = 1; y < 20; y += 3) b.rect(x, y, 1, 1, "S")
      b.rect(x - 4, 26, 9, 2, "N")
    }
    for (const drop of this.drops) b.sprite(drop.lane * 11 + 3, drop.y, drop.bomb ? rock : star)
    const x = this.lane * 11
    b.sprite(x, 21, pom)
    b.rect(x + 1, 19, 9, 2, "O")
    b.rect(x, 18, 11, 1, this.flash ? "R" : "Y")
    for (let i = 0; i < 3; i++) b.rect(x + 2 + 3 * i, 19, 1, 2, "G")
  }
}

const runner = [
  "o    o  o ", " o   oooo ", "  ooooso#o", "  ossowwww", "  soowww  ",
]
const thorn = ["  R  ", " RO R", "RRRRO", " ROOR", "RRRRR"]

export class SkySprint extends ThreeLives {
  readonly goal = 10
  readonly controls = ["action"] as const
  jump = 0
  hurdle = 48
  private distance = 0
  private hit = false

  get altitude(): number { return Math.round(this.jump * (14 - this.jump) / 4) }

  input(key: Control): void {
    if ((key === "action" || key === "up") && !this.jump) this.jump = 14
  }

  tap(): void { this.input("action") }

  tick(): void {
    if (this.flash) this.flash--
    if (this.jump) this.jump--
    const speed = this.score >= 5 ? 3 : 2
    this.distance += speed
    this.hurdle -= speed
    if (!this.hit && this.hurdle <= 14 && this.hurdle + 4 >= 8 && this.altitude < 5) {
      this.miss()
      this.hit = true
    }
    if (this.hurdle < -5) {
      if (!this.hit) this.point()
      this.hurdle = width + random(12)
      this.hit = false
    }
  }

  paint(b: Pixels): void {
    b.rect(0, 0, width, 28, "N")
    for (let i = 0; i < 3; i++) {
      const x = 60 - (i * 23 + Math.floor(this.distance / 4)) % 70
      b.sprite(x, 2 + i * 4, ["  SSS ", " SSSSS", "SSSSSSS"])
    }
    b.rect(0, 24, width, 4, "S")
    b.rect(0, 24, width, 1, "L")
    for (let i = 0; i < 7; i++) b.rect(i * 9 - this.distance % 9, 26, 3, 1, "N")
    b.sprite(this.hurdle, 19, thorn)
    const y = 18 - this.altitude
    if (!this.jump) {
      b.rect(3 - this.distance % 4, 22, 2, 1, "S")
      b.rect(4 - this.distance % 5, 20, 1, 1, "S")
    }
    b.sprite(5, y, runner)
    b.sprite(7, y + 5, [this.jump ? "w    w" : this.distance % 8 < 4 ? " ww w " : "w  ww "])
    if (this.flash) b.sprite(9, y - 5, star)
  }
}

export class GemRally extends ThreeLives {
  readonly goal = 8
  readonly controls = horizontal
  paddle = 28
  x = 28
  y = 21
  dx = 1
  dy = -1
  gems = Array.from({ length: 8 }, (_, i) => ({ x: 4 + (i % 4) * 13 + (i < 4 ? 0 : 4), y: i < 4 ? 3 : 10 }))

  input(key: Control): void {
    if (key === "left") this.paddle = Math.max(6, this.paddle - 4)
    if (key === "right") this.paddle = Math.min(width - 7, this.paddle + 4)
  }

  tap(x: number): void { this.paddle = Math.max(6, Math.min(width - 7, x)) }

  tick(): void {
    if (this.flash) this.flash--
    if (this.x + this.dx < 0 || this.x + this.dx >= width - 1) this.dx *= -1
    if (this.y + this.dy < 0) this.dy = 1
    this.x += this.dx
    this.y += this.dy
    const target = this.gems.findIndex(g => this.x + 1 >= g.x && this.x <= g.x + 4 && this.y + 1 >= g.y && this.y <= g.y + 4)
    if (target >= 0) {
      this.gems.splice(target, 1)
      this.dy *= -1
      this.point()
    }
    if (this.y === 23 && this.dy > 0 && this.x + 1 >= this.paddle - 6 && this.x <= this.paddle + 6) {
      this.dy = -1
      if (Math.abs(this.x - this.paddle) >= 2) this.dx = Math.sign(this.x - this.paddle)
    }
    if (this.y > 26) {
      this.miss()
      this.x = this.paddle
      this.y = 21
      this.dy = -1
    }
  }

  paint(b: Pixels): void {
    for (let x = 3; x < width; x += 6) for (let y = 2; y < 23; y += 5) b.rect(x, y, 1, 1, "N")
    for (const target of this.gems) b.sprite(target.x, target.y, gem)
    b.rect(this.paddle - 6, 25, 13, 2, this.flash ? "R" : "M")
    b.rect(this.paddle - 5, 25, 11, 1, "V")
    b.rect(this.x - this.dx, this.y - this.dy, 2, 2, "O")
    b.rect(this.x, this.y, 2, 2, "Y")
  }
}

export class NovaPatrol extends ThreeLives {
  readonly goal = 15
  readonly controls = ["left", "action", "right"] as const
  lane = 3
  rocks = [{ lane: 3, y: 2 }]
  shots: { lane: number; y: number }[] = []
  private cooldown = 0
  private time = 0
  private burst?: { x: number; y: number; life: number }

  input(key: Control): void {
    if (key === "left") this.lane = Math.max(0, this.lane - 1)
    if (key === "right") this.lane = Math.min(6, this.lane + 1)
    if (key === "action" && !this.cooldown) {
      this.shots.push({ lane: this.lane, y: 21 })
      this.cooldown = 3
    }
  }

  tap(x: number): void {
    this.lane = laneAt(x, 7)
    this.input("action")
  }

  tick(): void {
    if (this.cooldown) this.cooldown--
    if (this.flash) this.flash--
    if (this.burst && --this.burst.life === 0) this.burst = undefined
    this.time++
    if (this.time % 2 === 0) for (const target of this.rocks) target.y++
    for (const shot of this.shots) {
      shot.y -= 2
      const hit = this.rocks.findIndex(r => shot.lane === r.lane && shot.y <= r.y + 5 && shot.y + 2 >= r.y)
      if (hit < 0) continue
      const target = this.rocks.splice(hit, 1)[0]!
      this.burst = { x: target.lane * 8 + 1, y: target.y, life: 4 }
      shot.y = -4
      this.point()
      if (this.result) return
    }
    this.shots = this.shots.filter(s => s.y > -3)
    if (this.rocks[0] && this.rocks[0].y >= 17) {
      this.rocks.shift()
      this.miss()
    }
    if (this.time % 13 === 0) this.rocks.push({ lane: random(7), y: -4 })
  }

  paint(b: Pixels): void {
    for (let i = 0; i < 7; i++) {
      if (i === this.lane) b.rect(i * 8, 0, 8, 28, "N")
      b.rect(i * 8, 21, 8, 1, this.flash ? "R" : "S")
    }
    sky(b, Math.floor(this.time / 4))
    for (const target of this.rocks) b.sprite(1 + target.lane * 8, target.y, rock)
    for (const shot of this.shots) b.rect(3 + shot.lane * 8, shot.y, 2, 3, "C")
    if (this.burst) b.sprite(this.burst.x, this.burst.y, star)
    b.sprite(this.lane * 8, 22, ship)
  }
}

export class SkyStack extends Round {
  readonly goal = 10
  readonly controls = ["action"] as const
  floors = [{ x: 17, width: 22 }]
  x = 0
  direction = 1

  tick(): void {
    const block = this.floors.at(-1)!.width
    const limit = width - block
    const speed = Math.min(block, 1 + Math.floor(this.score / 4))
    this.x += this.direction * speed
    if (this.x <= 0 || this.x >= limit) this.direction *= -1
    this.x = Math.max(0, Math.min(limit, this.x))
  }

  tap(): void { this.input("action") }

  input(key: Control): void {
    if (key !== "action") return
    const last = this.floors.at(-1)!
    const overlap = last.width - Math.abs(this.x - last.x)
    if (overlap <= 0) {
      this.result = "lost"
      return
    }
    this.floors.push({ x: Math.max(last.x, this.x), width: overlap })
    this.point()
    this.direction = -this.direction
    this.x = this.direction > 0 ? 0 : width - overlap
  }

  paint(b: Pixels): void {
    sky(b)
    const palette = ["M", "B", "Z", "G", "R", "P"]
    for (let i = 0; i < 8; i++) {
      const roof = 18 + (i * 5 + 2) % 7
      b.rect(i * 7, roof, 6, 26 - roof, "N")
      b.rect(i * 7 + 1, roof + 1, 1, 1, "S")
      b.rect(i * 7 + 4, roof + 1, 1, 1, "S")
    }
    b.rect(0, 26, width, 2, "S")
    this.floors.forEach((floor, i) => {
      b.rect(floor.x, 24 - i * 2, floor.width, 2, palette[i % palette.length]!)
      b.rect(floor.x, 24 - i * 2, 1, 2, "V")
    })
    if (!this.result) {
      const last = this.floors.at(-1)!
      b.rect(last.x, 22 - this.score * 2, last.width, 2, "S")
      b.rect(this.x, 22 - this.score * 2, last.width, 2, "W")
    }
  }
}
