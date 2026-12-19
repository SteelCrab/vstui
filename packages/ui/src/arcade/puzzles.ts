import { cat, crate, flag, gem, heart, ice, leaf, moon, paw, star, type Pixels } from "./art"
import { directions, offset, random, Round, shuffle, type Control, type Direction } from "./game"

function moved(index: number, key: Direction, columns: number, rows: number): number {
  const [dx, dy] = offset[key]
  const x = index % columns + dx
  const y = Math.floor(index / columns) + dy
  return x < 0 || x >= columns || y < 0 || y >= rows ? index : y * columns + x
}

abstract class TilePuzzle extends Round {
  readonly controls = [...directions, "action"] as const
  abstract readonly columns: number
  abstract readonly tileWidth: number
  cursor = 0
  abstract choose(): void

  input(key: Control): void {
    if (key === "action") this.choose()
    else if (key !== "undo") this.cursor = moved(this.cursor, key, this.columns, 3)
  }

  tap(x: number, y: number): void {
    const col = Math.floor((x - 3) / this.tileWidth)
    const row = Math.floor((y - 1) / 9)
    if (col < 0 || col >= this.columns || row < 0 || row >= 3) return
    this.cursor = row * this.columns + col
    this.choose()
  }

  protected tiles(b: Pixels, draw: (i: number, x: number, y: number) => void): void {
    for (let i = 0; i < this.columns * 3; i++) {
      const x = 3 + (i % this.columns) * this.tileWidth
      const y = 1 + Math.floor(i / this.columns) * 9
      b.rect(x, y, this.tileWidth - 1, 8, "N")
      draw(i, x, y)
      if (i === this.cursor) b.border(x, y, this.tileWidth - 1, 8, "W")
    }
  }
}

const faces = [heart, leaf, moon, star, paw, gem]

export class TwinTiles extends TilePuzzle {
  readonly columns = 4
  readonly tileWidth = 13
  readonly goal = 6
  lives = 10
  readonly deck = shuffle([0, 1, 2, 3, 4, 5, 0, 1, 2, 3, 4, 5])
  readonly pairs = new Set<number>()
  open: number[] = []
  private reveal = 0

  get ticking(): boolean { return this.reveal > 0 }

  choose(): void {
    if (this.reveal || this.open.includes(this.cursor) || this.pairs.has(this.cursor)) return
    this.open.push(this.cursor)
    if (this.open.length < 2) return
    const first = this.open[0]!
    if (this.deck[first] === this.deck[this.cursor]) {
      this.pairs.add(first)
      this.pairs.add(this.cursor)
      this.open = []
      this.point()
    } else this.reveal = 10
  }

  tick(): void {
    if (this.reveal && --this.reveal === 0) {
      this.open = []
      if (--this.lives === 0) this.result = "lost"
    }
  }

  paint(b: Pixels): void {
    this.tiles(b, (i, x, y) => {
      if (this.pairs.has(i) || this.open.includes(i)) {
        b.rect(x, y, 12, 8, this.pairs.has(i) ? "Z" : this.reveal ? "R" : "M")
        b.rect(x + 1, y + 1, 10, 6, "N")
        b.sprite(x + 3, y + 2, faces[this.deck[i]!]!)
      } else {
        b.rect(x + 1, y + 1, 10, 6, "S")
        b.sprite(x + 4, y + 2, [" HH ", "HMMH", "HMMH", " HH "])
      }
    })
  }
}

// Start from an illuminated board and apply reversible switches.
const switches = [[6, 8], [0, 7, 11, 14], [1, 4, 5, 7, 9, 13]]
export class Fireflies extends TilePuzzle {
  readonly columns = 5
  readonly tileWidth = 10
  readonly goal = switches.length
  lights = Array<boolean>(15)

  constructor() {
    super()
    this.setup()
  }

  private setup(): void {
    this.lights.fill(true)
    for (const i of switches[this.score]!) this.toggle(i)
    this.cursor = 7
  }

  private toggle(i: number): void {
    this.lights[i] = !this.lights[i]
    for (const key of directions) {
      const neighbor = moved(i, key, this.columns, 3)
      if (neighbor !== i) this.lights[neighbor] = !this.lights[neighbor]
    }
  }

  choose(): void {
    this.toggle(this.cursor)
    if (!this.lights.every(Boolean)) return
    this.point()
    if (!this.result) this.setup()
  }

  paint(b: Pixels): void {
    this.tiles(b, (i, x, y) => {
      if (this.lights[i]) {
        b.sprite(x + 2, y + 1, ["  G  ", "G Y G", " YWY ", " GYG ", "  G  "])
        b.rect(x + 3, y + 6, 3, 1, "O")
      } else b.border(x + 3, y + 3, 3, 3, "H")
    })
  }
}

const gardens = [
  [".#.....#..", ".....#....", ".@.o...+..", "...#...#..", ".....#...."],
  ["#........#", ".o+.......", "...#@.....", "..o+#.#..#", ".....#.#.."],
  [".....###..", ".###..+...", "..#.o..o.+", "...@##o.+.", "....#....#"],
]
const glaciers = [
  ["...#F.....", "........@.", "......#...", ".#...*....", ".#......#."],
  [".#....#F@.", ".........#", "#.#*......", ".......*#.", "..#.#....."],
  ["#.F.#..#..", "...#.#..*.", "..*.....##", ".*#.#..#..", "@.......#."],
]

type Position = { player: number; items: number[] }

export class Trail extends Round {
  readonly controls = [...directions, "undo"] as const
  readonly goal = 3
  map = ""
  player = 0
  items: number[] = []
  private history: Position[] = []

  constructor(readonly mode: "garden" | "ice") {
    super()
    this.setup()
  }

  private setup(): void {
    this.map = (this.mode === "garden" ? gardens : glaciers)[this.score]!.join("")
    this.player = this.map.indexOf("@")
    const item = this.mode === "garden" ? "o" : "*"
    this.items = [...this.map].flatMap((c, i) => c === item ? [i] : [])
    this.history = []
  }

  private next(from: number, key: Direction): number {
    const to = moved(from, key, 10, 5)
    return this.map[to] === "#" ? from : to
  }

  input(key: Control): void {
    if (key === "undo") {
      const previous = this.history.pop()
      if (previous) {
        this.player = previous.player
        this.items = previous.items
      }
      return
    }
    if (key === "action") return
    const start = this.player
    let next = this.next(start, key)
    if (next === start) return
    const before = { player: start, items: [...this.items] }
    if (this.mode === "garden") {
      const box = this.items.indexOf(next)
      if (box !== -1) {
        const beyond = this.next(next, key)
        if (this.items.includes(beyond)) return
        this.items[box] = beyond
      }
      this.player = next
    } else {
      while (next !== this.player) {
        this.player = next
        const found = this.items.indexOf(next)
        if (found !== -1) this.items.splice(found, 1)
        next = this.next(this.player, key)
      }
    }
    if (this.history.length === 256) this.history.shift()
    this.history.push(before)
    const solved = this.mode === "garden"
      ? this.items.every(i => this.map[i] === "+")
      : !this.items.length && this.map[this.player] === "F"
    if (solved) {
      this.point()
      if (!this.result) this.setup()
    }
  }

  tap(x: number, y: number): void {
    const dx = x - (5 + (this.player % 10) * 5)
    const dy = y - (3 + Math.floor(this.player / 10) * 5)
    if (Math.abs(dx) <= 2 && Math.abs(dy) <= 2) return
    if (Math.abs(dx) > Math.abs(dy)) this.input(dx > 0 ? "right" : "left")
    else this.input(dy > 0 ? "down" : "up")
  }

  paint(b: Pixels): void {
    const garden = this.mode === "garden"
    for (let i = 0; i < this.map.length; i++) {
      const x = 3 + (i % 10) * 5
      const y = 1 + Math.floor(i / 10) * 5
      b.rect(x, y, 5, 5, "N")
      if (this.map[i] === "#") {
        b.rect(x, y, 5, 5, garden ? "Z" : "B")
        b.rect(x, y, 5, 1, garden ? "L" : "C")
        b.rect(x + 4, y + 1, 1, 4, "S")
      } else {
        b.rect(x + 2, y + 2, 1, 1, "S")
        if (this.map[i] === "+") b.border(x, y, 5, 5, "L")
        if (this.map[i] === "F") b.sprite(x, y, flag)
        if (this.items.includes(i)) {
          b.sprite(x, y, garden ? crate : ice)
          if (this.map[i] === "+") b.border(x, y, 5, 5, "L")
        }
        if (i === this.player) b.sprite(x, y, cat)
      }
    }
  }
}

const pads = [
  { x: 7, y: 10, ink: "R", arrow: ["  W  ", " W   ", "WWWWW", " W   ", "  W  "] },
  { x: 22, y: 1, ink: "Z", arrow: ["  W  ", " WWW ", "W W W", "  W  ", "  W  "] },
  { x: 37, y: 10, ink: "B", arrow: ["  W  ", "   W ", "WWWWW", "   W ", "  W  "] },
  { x: 22, y: 18, ink: "M", arrow: ["  W  ", "  W  ", "W W W", " WWW ", "  W  "] },
]

export class EchoKeys extends Round {
  readonly goal = 6
  readonly controls = directions
  lives = 3
  pattern = [random(4), random(4)]
  index = 0
  private time = 0
  private flash = -1
  private feedback = 0

  get showing(): boolean { return this.time < this.pattern.length * 9 + 5 }
  get ticking(): boolean { return this.showing || this.feedback > 0 }

  tick(): void {
    if (this.showing) {
      this.time++
      const frame = this.time - 5
      this.flash = frame >= 0 && frame % 9 < 6 ? this.pattern[Math.floor(frame / 9)] ?? -1 : -1
    } else if (this.feedback && --this.feedback === 0) this.flash = -1
  }

  input(key: Control): void {
    if (this.showing || key === "action" || key === "undo") return
    const pressed = directions.indexOf(key)
    if (pressed !== this.pattern[this.index]) {
      if (--this.lives === 0) this.result = "lost"
    } else {
      this.index++
      this.flash = pressed
      this.feedback = 3
      if (this.index !== this.pattern.length) return
      this.point()
      if (this.result) return
      this.pattern.push(random(4))
    }
    this.index = this.time = this.feedback = 0
    this.flash = -1
  }

  tap(x: number, y: number): void {
    const i = pads.findIndex(p => x >= p.x && x < p.x + 12 && y >= p.y && y < p.y + 9)
    if (i >= 0) this.input(directions[i]!)
  }

  paint(b: Pixels): void {
    pads.forEach((pad, i) => {
      b.rect(pad.x, pad.y, 12, 9, this.flash === i ? pad.ink : "N")
      b.border(pad.x, pad.y, 12, 9, this.flash === i ? "W" : pad.ink)
      b.sprite(pad.x + 4, pad.y + 2, pad.arrow)
    })
    const complete = this.showing ? Math.floor(this.time / 9) : this.index
    for (let i = 0; i < this.pattern.length; i++) {
      b.rect(28 - this.pattern.length + i * 2, 13, 1, 2, i < complete ? "L" : "S")
    }
  }
}
