import type { Pixels } from "./art"

export const boardWidth = 56
export const boardHeight = 28
export const fps = 12
export const directions = ["left", "up", "right", "down"] as const
export type Direction = typeof directions[number]
export type Control = Direction | "action" | "undo"

export const offset = {
  left: [-1, 0], up: [0, -1], right: [1, 0], down: [0, 1],
} as const

export abstract class Round {
  score = 0
  lives?: number
  result?: "won" | "lost"
  abstract readonly goal: number
  abstract readonly controls: readonly Control[]
  abstract input(key: Control): void
  abstract paint(board: Pixels): void
  abstract tap(x: number, y: number): void
  tick?(): void

  /** Puzzles only need a clock during short reveals. */
  get ticking(): boolean { return !!this.tick }

  protected point(): void {
    if (++this.score === this.goal) this.result = "won"
  }
}

export function random(limit: number): number {
  return Math.floor(Math.random() * limit)
}

export function shuffle<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = random(i + 1)
    const value = items[i]!
    items[i] = items[j]!
    items[j] = value
  }
  return items
}
