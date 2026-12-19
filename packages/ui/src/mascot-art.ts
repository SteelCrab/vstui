import type { Stamp } from "./pixel-mascot"

export function mirror(rows: string[]) {
  return rows.map(row => [...row].reverse().join(""))
}

export function paired(left: string[]) {
  return left.map(row => row + [...row].slice(0, -1).reverse().join(""))
}

export const blush = ["xxx", "xxx"]
export const brightEye = [" k#u ", "#vv##", "#v###", "u###u", " unu "]
export const eyeShapes = {
  open: [brightEye, brightEye],
  sleepy: [["     ", "nn   ", " nnnn"], ["     ", "   nn", "nnnn "]],
  happy: [["     ", " nnn ", "n   n"], ["     ", " nnn ", "n   n"]],
  closed: [["     ", "n   n", " nnn "], ["     ", "n   n", " nnn "]],
} as const
export const mouths = {
  smile: [" n  #  n ", "  ## ##  "],
  tongue: [" n  #  n ", "  n###n  ", "  uppru  ", "   ppr   "],
  pant: [" n  #  n ", "  n###n  ", "  uppru  ", "  upppu  ", "   pp    "],
  open: ["    v    ", "   n#n   ", "  n###n  ", "  npppn  ", "   upp   "],
}

export const paw = ["  uiwu ", " uiwvwu", "uwwvvwu", "uwwiwiu", " uuuuu "]
export const rightPaw = mirror(paw)
export const pads = [
  "  uuu  ",
  " uiwiu ",
  "uwxwxwu",
  "uwvxvwu",
  "uixpxiu",
  "uixpxiu",
  " uiwiu ",
  "  uuu  ",
]

export function raisedPaw(stamp: Stamp, side: -1 | 1, at: number, lift: number) {
  for (let y = -lift; y < -4; y++) {
    const elbow = Math.min(2, y + lift, -y - 4)
    stamp(at + side * elbow, y, [side < 0 ? "ughiwiu" : "uiwihgu"])
  }
  stamp(at, -7 - lift, pads)
}
