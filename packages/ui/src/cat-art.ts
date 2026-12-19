import type { Stamp } from "./pixel-mascot"
import { expression, eyeShapes, leg, mirror, pads, paired, paw, paws, rollingHead, type Eyes, type Face, type Paws } from "./mascot-art"

const face = paired([
  "  uuuuu",
  " ugdgdg",
  "ughdghd",
  "uddhghh",
  "ughhiiw",
  "udhhiww",
  "ugwwwww",
  " uiwwww",
  "  uhwww",
  "    aaa",
])
const ears = [
  [" u   ", "ugu  ", "uxgu ", "uxxgg", " ghhg"],
  ["     ", "uu   ", "uguu ", "uxxgg", " ghhg"],
  ["     ", "     ", "uuu  ", "ugxgu", " uhgg"],
]
const rightEars = ears.map(mirror)
const body = paired([
  " ughii",
  "udggiw",
  "uggwww",
  "udhwww",
  " ughiw",
  " uuiii",
  "   uuu",
])
const whiskers = ["aa ", "  a", "aa "]
const rightWhiskers = mirror(whiskers)

function head(stamp: Stamp, x: number, y: number, pose: Face) {
  const { tilt } = pose
  stamp(x - 6, y + 2, face, tilt)
  stamp(x - 6, y, ears[pose.leftEar ?? 0]!, tilt)
  stamp(x + 2, y, rightEars[pose.rightEar ?? 0]!, tilt)
  expression(stamp, x, y, pose, "cat")
  stamp(x - 8, y + 7, whiskers, tilt)
  stamp(x + 6, y + 7, rightWhiskers, tilt)
}

/** The white tip follows the bend of the striped tail. Draw the outline first
 * so adjacent dots share an unbroken edge, even when the tail curls up. */
const outline = [" u ", "uuu", " u "]
const bands = ["g", "g", "d", "d", "g", "g", "g", "d", "d", "g", "w", "w"]
function tail(stamp: Stamp, x: number, y: number, bend: number, top: number, tipX: number, tipY: number) {
  for (const edge of [true, false]) {
    for (const [i, ink] of bands.entries()) {
      const t = i / (bands.length - 1)
      const a = 1 - t
      const px = a ** 3 * x + 3 * a * t * bend + t ** 3 * tipX
      const py = a * a * (a + 3 * t) * y + 3 * a * t * t * top + t ** 3 * tipY
      if (edge) stamp(px - 1, py - 1, outline)
      else stamp(px, py, [ink])
    }
  }
}

function swish(stamp: Stamp, sway: number, tuck: number) {
  tail(stamp, 3, -2, 10 - 4 * tuck, -4 + sway, 8 + 2 * sway - 6 * tuck, -8 + 2 * sway + 5 * tuck)
}

export type Sit = Face & Paws & { sway?: number; tuck?: number; x?: number; nod?: number; sink?: number }

export function sit(stamp: Stamp, pose: Sit) {
  const sink = Math.round(pose.sink ?? 0)
  const cat: Stamp = sink ? (x, y, art, tilt) => stamp(x, y + sink, art, tilt) : stamp
  swish(cat, pose.sway ?? 0, pose.tuck ?? 0)
  cat(-5, -6, body)
  head(cat, pose.x ?? 0, -13 + Math.round(pose.nod ?? 0), pose)
  paws(stamp, sink ? { spread: Math.min(sink, 3) } : pose)
}

const quarter = [
  "  u     u  ",
  " ugu   ugu ",
  " uxuuuudxu ",
  "ugxggdgxggu",
  "udggdgghgdu",
  "ughgiihgggu",
  "udiiwwwhgdu",
  "ugwwwwwwggu",
  " uiwwwwwwu ",
  "  uiiwiuu  ",
  "   uuuu    ",
]
const profile = [
  "  u    u  ",
  " ugu  ugu ",
  "ugxuuuuxgu",
  "ugggdggxgu",
  "udhgggggdu",
  "ughhhiiggu",
  "uwwwwwhgdu",
  "kwwwwwwggu",
  " uniwwwuu ",
  "  uuiiu   ",
]
const flank = [
  "   uuuuuu  ",
  " uugdgdggu ",
  "ugggdgdggdu",
  "ughhgghhggu",
  "uhihhihhgdu",
  "uiwwwwwghgu",
  " uiuiiiuiiu",
  "  u uuu uu ",
]
function turnHead(stamp: Stamp, x: number, top: number, side: number, eyes: Eyes, tilt: number) {
  if (side < 0.28) head(stamp, x, top, { eyes, gaze: -1 })
  else if (side < 0.75) {
    stamp(x - 5, top, quarter, tilt)
    stamp(x - 4, top + 4, eyes === "open" ? ["k#", "n#"] : ["  ", "nn"], tilt)
    stamp(x, top + 4, eyeShapes[eyes][1], tilt)
    stamp(x + 2, top + 7, ["xx"], tilt)
    stamp(x - 3, top + 7, [" k ", "n n"], tilt)
    stamp(x - 7, top + 6, whiskers, tilt)
    stamp(x + 4, top + 6, rightWhiskers, tilt)
  } else {
    stamp(x - 4, top, profile, tilt)
    stamp(x - 2, top + 4, eyeShapes[eyes][1], tilt)
    stamp(x + 1, top + 7, ["xx"], tilt)
    stamp(x - 6, top + 6, ["a ", "  ", "aa"], tilt)
    stamp(x + 4, top + 6, rightWhiskers, tilt)
  }
}

type Stride = {
  turn: number
  gait?: number
  pace?: number
  sway?: number
  tuck?: number
  run?: boolean
  leap?: number
  crouch?: number
  stretch?: number
  away?: number
  eyes?: Eyes
}

export function stride(stamp: Stamp, pose: Stride) {
  const { turn, gait = 0, pace = 0, sway = 0, tuck = 0, run, leap = 0, crouch = 0, stretch = 0, away = 0, eyes = "open" } = pose
  if (turn < 0.1 && !away) return sit(stamp, { sway, tuck, eyes })
  const phase = gait * 2 * Math.PI
  const floor = -Math.round(leap)
  const bounce = run ? 0 : Math.round(Math.sin(phase) ** 2 * pace * 0.7)
  const top = -7 - Math.round(2 * (1 - crouch) * turn) + floor - bounce
  const front = Math.round(-2 - 2 * turn)
  const rear = Math.round(2 + 2 * turn)
  const reach = (run ? 2.5 : 1.6) * pace
  const fore = Math.round(reach * Math.cos(phase) - 3 * stretch)
  const hindPhase = phase - (run ? 0.65 : 0.95)
  const aft = Math.round(-reach * Math.cos(hindPhase))
  const lift = Math.round((run ? 2 : 1) * Math.sin(phase) * pace)
  const kick = Math.round(-(run ? 2 : 1) * Math.sin(hindPhase) * pace)
  const shoulder = top + 4 + Math.round(2 * stretch)
  const hip = top + 4 - Math.round(stretch)
  if (turn > 0.4) {
    leg(stamp, rear - 1, hip, run ? aft - 1 : -aft, floor - (kick > 0 ? 0 : 1) + Math.min(0, kick), true)
    leg(stamp, front + 1, shoulder, run ? fore + 1 : -fore, floor - (lift > 0 ? 0 : 1) + Math.min(0, lift), true)
  }
  if (away < 0.6) {
    const up = turn * (1 - crouch)
    tail(stamp, rear, top + 4 - 2 * turn, 10 + up - 5 * tuck, -4 - 5 * up,
      8 + 2 * sway - 6 * tuck, -8 - 4 * up + 2 * sway + 5 * tuck + 2 * crouch - 0.6 * leap)
  }
  stamp(-5, top, flank, -stretch)
  leg(stamp, rear, hip, aft, floor - Math.max(0, kick))
  leg(stamp, front, shoulder, fore, floor - Math.max(0, lift))
  if (turn < 0.5) {
    stamp(-5, -6, body)
    paws(stamp, {})
  }
  const x = Math.round(-5 * turn * (1 - away))
  const y = -13 + floor - bounce + Math.round(turn + 2 * crouch + 2 * stretch)
  if (away > 0.4) {
    stamp(x - 6, y + 2, face)
    stamp(x - 6, y, ears[0]!)
    stamp(x + 2, y, rightEars[0]!)
  } else turnHead(stamp, x, y, turn, eyes, -0.55 * stretch)
  if (away >= 0.6) tail(stamp, 0, -3, 4 * sway, -6, 3 * sway, -10)
  if (stretch > 0.25) stamp(-6 - 4 * stretch, -2, paw)
}

const curled = [
  "     uuuuu   ",
  "   uuggdggu  ",
  "  uggdgdgdgu ",
  " ugghdhhgggdu",
  "ughhhhihhgggu",
  "uhwwwwwwhhgdu",
  "uiwiwwwiiighu",
  " uiihiiiiiuu ",
  "  uuuuuuuu   ",
]
const inhale = [...curled.slice(0, 5), ...curled.slice(4)]

export function curl(stamp: Stamp, down: number, eyes: Eyes, breath: number, twitch: number) {
  if (down < 0.2) return sit(stamp, { x: -3 * down, nod: 3 * down, tuck: down, eyes })
  const x = Math.round(-3 * down)
  const coat = breath * down >= 0.5 ? inhale : curled
  if (down < 0.7) stamp(-5, -6, body)
  stamp(-5 + 2 * down, 1 - coat.length, coat)
  tail(stamp, 5, -3, 10, -5 + 4 * down, 8 - 7 * down, -8 + 6 * down + twitch)
  head(stamp, x, -13 + 2 * down, { eyes, leftEar: twitch > 0 ? 2 : 0 })
  stamp(x - 4, -2, paw)
  stamp(x, -2, paw)
}

const turnFace = rollingHead(head)

export function tumble(stamp: Stamp, down: number, kick: number, bellyUp: boolean) {
  const turn = Math.round(down * (bellyUp ? 16 : 5))
  if (!turn) return sit(stamp, { nod: down * 2 })
  const x = Math.round(-3 * down)
  const rise = Math.round((bellyUp ? 5 : 2) * down)
  tail(stamp, 3, -3, 9, -2, 8 + kick, -8 + 5 * down - kick)
  stamp(-5, -6, body)
  stamp(-4 + down, -8, curled)
  if (bellyUp) {
    stamp(3, -5 - rise - kick, ["ugu", "uhu", "uwh", "uih", "uih"])
    stamp(2, -6 - rise - kick, pads)
    stamp(6, -4 - rise + kick, pads)
  } else {
    stamp(4, -2, paw)
    stamp(6, -4 - rise + kick, pads)
  }
  turnFace(stamp, x, -9 + Math.round(2 * Math.max(0, (turn - 9) / 7)), turn)
  if (bellyUp && down > 0.65) {
    stamp(0, -5 - kick, pads)
    stamp(4, -5 + kick, pads)
  } else {
    stamp(x - 4, -2, paw)
    stamp(x, -2, paw)
  }
}
