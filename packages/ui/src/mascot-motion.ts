import { mascotFrames, type Stamp } from "./pixel-mascot"

/** Start inside the chosen activity so a new chat never opens on the generic resting pose. */
export function mascotAction<T extends string>(motions: readonly T[], first: T, ticks: number) {
  const time = ticks + 30
  const index = motions.indexOf(first) + Math.floor(time / mascotFrames)
  return { motion: motions[index % motions.length]!, frame: time % mascotFrames }
}

export const heart = [" rr rr ", "rprrrpr", "rrrrrrr", " rrrrr ", "  rrr  ", "   r   "]
export const note = ["  qqq", "  q q", "  q  ", "qqq  ", "qq   "]
export const sleep = ["lllll", "   l ", "  l  ", " l   ", "lllll"]
export const glint = ["  y  ", "  w  ", "ywywy", "  w  ", "  y  "]
export const bubble = ["  jjj ", " jvv j", "j v   j", "j     j", " j   l", "  jll "]
export const wings = [
  ["l   q", "jj qj", " jjq ", " l q "],
  [" j q ", " j q ", "  l  ", "  q  "],
  ["     ", "  l  ", "jjlqq", "jq qj"],
]

export const wave = (t: number, period: number) => Math.sin(t * 2 * Math.PI / period)

export function ease(t: number, from: number, to: number) {
  const u = Math.max(0, Math.min(1, (t - from) / (to - from)))
  return u * u * (3 - 2 * u)
}

export function pose(t: number, start: number, up: number, down: number, end: number) {
  return ease(t, start, up) - ease(t, down, end)
}

export function arc(t: number, start: number, end: number) {
  if (t <= start || t >= end) return 0
  const u = (t - start) / (end - start)
  return 4 * u * (1 - u)
}

export function float(stamp: Stamp, x: number, y: number, age: number, art: string[]) {
  if (age < 0 || age >= 24) return
  const drift = Math.sign(x) * (2 * wave(age, 24) + age / 8)
  const ink = art[0]!.trim()[0]!
  const shape = age < 2 || age > 20 ? [" " + ink + " ", ink.repeat(3), " " + ink + " "] : art
  stamp(x + drift - shape[0]!.length / 2, y - age / 2, shape)
}

export function scatter(stamp: Stamp, from: number, y: number, age: number, ink: string) {
  if (age < 0 || age >= 12) return
  const direction = Math.sign(from)
  const lift = arc(age, -1, 12)
  stamp(from + direction * age * 0.75, y - 6 * lift, age < 7 ? [ink + ink, ink] : [ink])
  stamp(from + direction * age * 0.48, y - 3 * lift, [ink])
}
