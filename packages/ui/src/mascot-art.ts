import { headTurns, mascotHeight, spriteGrid, type Stamp } from "./pixel-mascot"

export function mirror(rows: string[]) {
  return rows.map(row => [...row].reverse().join(""))
}

export function paired(left: string[]) {
  return left.map(row => row + [...row].slice(0, -1).reverse().join(""))
}

const brightEye = [" k#", "#v#", " ##"]
export const eyeShapes = {
  open: [brightEye, mirror(brightEye)],
  sleepy: [["   ", "nnn"], ["   ", "nnn"]],
  happy: [[" n ", "n n"], [" n ", "n n"]],
  closed: [["   ", "n  ", " nn"], ["   ", "  n", "nn "]],
} as const
const mouths = {
  smile: ["#   #", " ### "],
  tongue: ["#   #", " #p# ", "  p  "],
  pant: ["#   #", " #pp#", "  rp "],
  open: [" ### ", " npn ", "  p  "],
}

export type Eyes = keyof typeof eyeShapes
export type Face = {
  eyes?: Eyes
  mouth?: keyof typeof mouths
  gaze?: number
  tilt?: number
  leftEar?: number
  rightEar?: number
}

export function expression(stamp: Stamp, x: number, y: number, pose: Face, style: "cat" | "puppy") {
  const { tilt = 0, eyes = "open", mouth = "smile" } = pose
  const gaze = Math.round(pose.gaze ?? 0)
  const [left, right] = eyeShapes[eyes]
  const angle = Math.round(tilt * 0.6)
  // Keep the muzzle above the toes even when the ears dip.
  const top = Math.min(-12, Math.round(y))
  const center = Math.round(x) + gaze
  stamp(center - 4, top + 5 - angle, left)
  stamp(center + 2, top + 5 + angle, right)
  stamp(x - 5, top + 8 - angle, ["xx"])
  stamp(x + 4, top + 8 + angle, ["xx"])
  stamp(center, top + 8, ["k"])
  stamp(center - 2, top + 9, style === "cat" && mouth === "smile" ? ["# # #", " # # "] : mouths[mouth])
}

export const paw = [" uiw ", "uwwiu", " uuu "]
export const pads = [" uuu ", "uwxwu", "uxpxu", " uuu "]
const toes = ["uwwiu", " uuu "]
const foot = [" uiw", "uwwu", " uu "]
const farFoot = [" ahu", "ahhu", " uu "]

type Paw = { lift: number; reach: number }
export type Paws = { left?: Paw; right?: Paw; spread?: number }

function foreleg(stamp: Stamp, side: -1 | 1, target?: Paw, spread = 0) {
  const x = side * (2 + Math.round(target?.reach ?? spread))
  const lift = Math.max(0, Math.round(target?.lift ?? 0))
  for (let y = -lift + 1; y <= -2; y++) {
    const elbow = -side * Math.min(y + lift, Math.max(0, Math.abs(x) - 3))
    stamp(x + elbow - 1, y, ["uiu"])
  }
  const art = lift > 1 ? pads : lift ? paw : toes
  stamp(x - 2, 1 - lift - art.length, art)
}

export function paws(stamp: Stamp, pose: Paws) {
  foreleg(stamp, -1, pose.left, pose.spread)
  foreleg(stamp, 1, pose.right, pose.spread)
}

export function leg(stamp: Stamp, x: number, y: number, reach: number, floor: number, far = false) {
  const length = Math.max(1, floor - y - 1)
  for (let i = 0; i < length; i++) {
    stamp(x - 1 + reach * i / length, y + i, [far ? "ahu" : "uiu"])
  }
  stamp(x + reach - 2, floor - 2, far ? farFoot : foot)
}

/** A roll turns the head on the same grid as the body, leaving the paws free to kick. */
export function rollingHead(head: (stamp: Stamp, x: number, y: number, pose: Face) => void) {
  let frames: string[][] | undefined
  return (stamp: Stamp, x: number, y: number, turn: number) => {
    if (!frames) {
      const { pixels, stamp: draw } = spriteGrid({ x: 8, y: 13, width: 17, height: 13 })
      head(draw, 0, -13, { eyes: "happy", mouth: "tongue" })
      frames = headTurns(pixels, 17, 13, 10)
    }
    const art = frames[turn - 1]!
    const top = art.findIndex(row => row.trim() !== "")
    stamp(x - 10, Math.max(y - 10, 1 - mascotHeight - top), art)
  }
}
