import { headTurns, spriteGrid, type Stamp } from "./pixel-mascot"
import { blush, eyeShapes, mirror, mouths, pads, paired, paw, raisedPaw, rightPaw } from "./mascot-art"

const ears = [
  [
    " uu      ",
    " uiu     ",
    "uiwiu    ",
    "uiwxiu   ",
    "uhwxxiu  ",
    "uhxmxwiu ",
    "uhhwwihhi",
    " chhihhih",
    " ihhhhhih",
  ],
  [
    "         ",
    " uu      ",
    " uiuu    ",
    " uiwiu   ",
    " uiwxiu  ",
    " uixmxiu ",
    "uhhwwihhi",
    " chhihhih",
    " ihhhhhih",
  ],
  [
    "         ",
    "         ",
    "         ",
    " uuuu    ",
    " uiwiuu  ",
    " uhxmxiu ",
    "  chwihhi",
    "  hhihhih",
    " ihhhhhih",
  ],
]
const rightEars = ears.map(mirror)
const forehead = [
  "       uuuuuu",
  "     uuichdhd",
  "   uuihhdhihd",
  "  uihhhhdhhih",
  " uihhchhghhhi",
]
const face = paired([
  ...forehead,
  " uichhhihhhiw",
  "uihghiiwihhiw",
  "ucdhiwwwiihww",
  "uihiwwwwwiwwv",
  "uhdhiwwwiwwvv",
  "uihwwwwiwwvvv",
  "uiwwwwwvvvvvv",
  " uiwwwvvvvvvv",
  "  uiwwwvvvvvw",
  "   uiiwwwwwww",
  "     uttiiiii",
])
const back = paired([
  ...forehead,
  " uichhhdhihhd",
  "uichhghhhihhg",
  "uhdghhihhhchh",
  "uihghhihhhhch",
  "uihdghiihhihi",
  "uihhhhhihhihi",
  "uihhhhhhhhiii",
  " uihhihhihiii",
  "  uhiiiiihhii",
  "   utiiihhiii",
  "     utttiiii",
])
const whiskers = ["aa   ", "  aaa", "     ", " aaa "]
const rightWhiskers = mirror(whiskers)
const chest = paired([
  "   uiwwwwww",
  "   uihwwvvv",
  "  uihwwvvvv",
  "  uihwwvvvv",
  " uihhwwvvwv",
  "ucdghiwvvvw",
  "uihciwwvvww",
  "udchuiwwwww",
  "uihhhiwiwww",
  " uhhhiwiwii",
  "  ugcttiiti",
  "   uuttdtuu",
  "     uuuuuu",
])

type Eyes = keyof typeof eyeShapes
type Expression = {
  eyes?: Eyes
  mouth?: keyof typeof mouths
  gaze?: number
  tilt?: number
  leftEar?: number
  rightEar?: number
}

function head(stamp: Stamp, x: number, top: number, pose: Expression, away = false) {
  const tilt = pose.tilt ?? 0
  const gaze = Math.round(pose.gaze ?? 0)
  stamp(x - 12, top + 3, away ? back : face, tilt)
  stamp(x - 11, top, ears[pose.leftEar ?? 0]!, tilt)
  stamp(x + 3, top, rightEars[pose.rightEar ?? 0]!, tilt)
  if (away) return
  const [left, right] = eyeShapes[pose.eyes ?? "open"]
  stamp(x - 9 + gaze, top + 9, left, tilt)
  stamp(x + 5 + gaze, top + 9, right, tilt)
  stamp(x - 10, top + 13, blush, tilt)
  stamp(x + 8, top + 13, blush, tilt)
  stamp(x - 1 + gaze, top + 13, ["n#n", " k "], tilt)
  stamp(x - 4 + gaze, top + 15, mouths[pose.mouth ?? "smile"], tilt)
  stamp(x - 15, top + 12, whiskers, tilt)
  stamp(x + 11, top + 12, rightWhiskers, tilt)
}

const border = [" uuu ", "uuuuu", "uuuuu", "uuuuu", " uuu "]
const ginger = [" c ", "chc", " c "]
const stripe = [" d ", "dgd", " d "]
const tip = [" w ", "wvw", " w "]

/** Trace the tail twice so each band shares one continuous outline. */
function tail(stamp: Stamp, x: number, y: number, bend: number, height: number, endX: number, endY: number) {
  for (const outline of [true, false]) {
    for (let i = 0; i <= 24; i++) {
      const t = i / 24
      const k = 1 - t
      const px = k ** 3 * x + 3 * k * t * bend + t ** 3 * endX
      const py = k ** 3 * y + 3 * k * k * t * y + 3 * k * t * t * height + t ** 3 * endY
      if (outline) stamp(px - 2, py - 2, border)
      else stamp(px - 1, py - 1, i >= 22 ? tip : (i >= 17 && i < 20) || (i >= 10 && i < 13) ? stripe : ginger)
    }
  }
}

function swish(stamp: Stamp, sway: number, tuck: number) {
  tail(stamp, 6, -4, 19 - 8 * tuck, -9 + 2 * sway, 15 + 5 * sway - 12 * tuck, -16 + 4 * sway + 10 * tuck)
}

type Paw = { x: number; y: number }

function foreleg(stamp: Stamp, side: -1 | 1, to?: Paw) {
  const x = Math.round(to?.x ?? side * 3) - 3
  const y = Math.round(to?.y ?? -2)
  if (y < -5) raisedPaw(stamp, side, x, -y - 4)
  else stamp(x, y - 2, side < 0 ? paw : rightPaw)
}

export type Sit = Expression & {
  sway?: number
  tuck?: number
  x?: number
  nod?: number
  left?: Paw
  right?: Paw
  sink?: number
  spread?: number
}

export function sit(stamp: Stamp, pose: Sit) {
  const sink = Math.round(pose.sink ?? 0)
  const body: Stamp = sink ? (x, y, art, tilt) => stamp(x, y + sink, art, tilt) : stamp
  swish(body, pose.sway ?? 0, pose.tuck ?? 0)
  body(-10, -12, chest)
  head(body, Math.round(pose.x ?? 0), -25 + Math.round(pose.nod ?? 0), pose)
  if (sink || pose.spread) {
    const spread = Math.min(6, sink) + (pose.spread ?? 0)
    stamp(-6 - spread, -4, paw)
    stamp(spread, -4, rightPaw)
  } else {
    foreleg(stamp, -1, pose.left)
    foreleg(stamp, 1, pose.right)
  }
}

const quarter = [
  "    uu         uu    ",
  "   ucuu       ucu    ",
  "   uhhcu     uhhcu   ",
  "  uchxxcuuuuucxxcu   ",
  "  ucxxchcdhdccxxcu   ",
  "  uchhccdccdichchcu  ",
  " uihchhhihcdhhhhichu ",
  " uihhhhhiihhhcdgchcu ",
  "uihhwwhhhihhiihhhcdu ",
  "uihwwiwwhihhwiihhcdu ",
  "uiiwwvwwihwiwwihdchu ",
  "uiwwvvvwwcciwihdichu ",
  "uwwvvvvvwhhhwiwwiwu  ",
  "uwwvvvvvvvvvwiwwiwu  ",
  " uwwvvvvvvvvwiwwwu   ",
  "  uuiwiwwiwwiwiuu    ",
  "    uuttiiittuu      ",
]
const profile = [
  "     uu     uu      ",
  "    uiu    uiu      ",
  "    uwiuuuuwwu      ",
  "   uiwhcchwxwiu     ",
  "  uihhhihwxxwhu     ",
  "  uihghihhhihhcu    ",
  " uihgchhhihhhhdcu   ",
  " uhhhihhhihhhdghu   ",
  "uiihhiiwwihhihihhu  ",
  "uiiwiwwwwihhhhhgdu  ",
  "uiwwwwwwwihhhhdghu  ",
  "uwwwwwwwwwwhhhhhiu  ",
  "n#iwwvvvvwwwiiwiwu  ",
  "#kwwvvvvvvvvwwwwu   ",
  " uiwvvvvvvvvwiiu    ",
  "  uwwwwwwwwwiuu     ",
  "   uuttiiiiuu       ",
  "      uuuuu         ",
]

function turnHead(stamp: Stamp, x: number, y: number, side: number, expression: Eyes, tilt = 0) {
  if (side < 0.28) {
    head(stamp, x, y, { eyes: expression, gaze: side > 0.1 ? -1 : 0 })
  } else if (side < 0.75) {
    const left = x - 9
    stamp(left, y, quarter, tilt)
    stamp(left + 1, y + 8, expression === "open" ? [" k#", "#v#", "u##", " u "] : ["   ", "nnn"], tilt)
    stamp(left + 9, y + 8, eyeShapes[expression][1], tilt)
    stamp(left + 12, y + 12, blush, tilt)
    stamp(left + 4, y + 11, ["n#n", " k "], tilt)
    stamp(left + 1, y + 13, mouths.smile, tilt)
    stamp(left - 4, y + 10, whiskers, tilt)
    stamp(left + 17, y + 11, rightWhiskers, tilt)
  } else {
    const left = x - 9
    const top = y - 2
    stamp(left, top, profile, tilt)
    stamp(left + 5, top + 8, eyeShapes[expression][1], tilt)
    stamp(left + 9, top + 12, blush, tilt)
    stamp(left + 2, top + 13, ["   n", "nnn "], tilt)
    stamp(left - 4, top + 11, whiskers, tilt)
    stamp(left + 13, top + 12, rightWhiskers, tilt)
  }
}

const flank = [
  "       uuuuuuuuuuu    ",
  "   uuuuhdccdccdchcuu  ",
  "  uchhcdgccdcdgchchcu ",
  " uchchhcdccdccdichhcdu",
  " uichichchchichichhcdu",
  "uchchchchchchichhcdgcu",
  "uhchchchichichichchhcu",
  "uwichhchichhhchhcddgcu",
  "uwiwhhihhhihhhchichhcu",
  " uwiwwiwwiwwiwhhchhcdu",
  "  uiwiwiiiiiiiiwhhcdu ",
  "   uuttuuuuuuuutdddu  ",
  "     uu        uuuu   ",
]
const nearPaw = paw.slice(1)
const farPaw = [" utttu", "utiitu", " uuuu "]
const hind = [" hhccu", "chhccu", "cdddhu", "ccchhu", "ucchcu", " uhhcu", "  uhcu"]

function leg(stamp: Stamp, x: number, hip: number, reach: number, floor: number, far: boolean) {
  const size = far ? 2 : 3
  const length = Math.max(1, floor - hip - size)
  for (let i = 0; i <= length; i++) {
    const offset = Math.round(reach * i / length)
    stamp(x - 2 + offset, hip + i, [far ? "udggu" : i > length - 3 ? "uhwwu" : "uchcu"])
  }
  stamp(x + reach - 4, floor - size, far ? farPaw : nearPaw)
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

/** The shoulder follows the reaching paw in a stretch. The hind legs and
 * the near and far paws have separate phases during a stride. */
export function stride(stamp: Stamp, pose: Stride) {
  const { turn, gait = 0, pace = 0, sway = 0, tuck = 0, run, leap = 0, crouch = 0, stretch = 0, away = 0 } = pose
  const facing = pose.eyes ?? "open"
  if (turn < 0.1 && !away) {
    sit(stamp, { sway, tuck, eyes: facing })
    return
  }
  const phase = gait * 2 * Math.PI
  const floor = -Math.round(leap)
  const bounce = run ? 0 : Math.round(Math.sin(phase) ** 2 * pace)
  const top = -12 - Math.round((6 - 5 * crouch) * turn) + floor - bounce
  const front = Math.round(-4 - 3 * turn)
  const rear = Math.round(4 + 4 * turn)
  const reach = (run ? 5 : 3) * pace
  const fore = Math.round(reach * Math.cos(phase) - 7 * stretch)
  const hindPhase = phase - (run ? 0.65 : 0.95)
  const aft = Math.round(-reach * Math.cos(hindPhase))
  const lift = Math.round((run ? 3 : 2) * Math.sin(phase) * pace)
  const kick = Math.round(-(run ? 3 : 2) * Math.sin(hindPhase) * pace)
  const shoulder = top + 8 + Math.round(3 * stretch)
  const hip = top + 7 - Math.round(2 * stretch)
  if (turn > 0.4) {
    leg(stamp, rear - 2, hip, run ? aft - 2 : -aft, floor - (kick > 0 ? 0 : 1) + Math.min(0, kick), true)
    leg(stamp, front + 2, shoulder, run ? fore + 2 : -fore, floor - (lift > 0 ? 0 : 1) + Math.min(0, lift), true)
  }
  if (away < 0.6) {
    const up = turn * (1 - crouch)
    tail(stamp, rear, top + 7 - 3 * turn, 19 + 2 * up - 10 * tuck, -8 - 9 * up,
      15 + 4 * sway - 12 * tuck, -16 - 8 * up + 4 * sway + 11 * tuck + 6 * crouch - 0.6 * leap)
  }
  stamp(-10, top, flank, -2 * stretch)
  if (turn > 0.32) stamp(rear - 3, hip - 3, hind)
  leg(stamp, rear, hip, aft, floor - Math.max(0, kick), false)
  leg(stamp, front, shoulder, fore, floor - Math.max(0, lift), false)
  if (turn < 0.5) {
    stamp(-10, -12, chest)
    stamp(-6, -4, paw)
    stamp(0, -4, rightPaw)
  }
  const x = Math.round(-9 * turn * (1 - away))
  const y = -25 + floor - bounce + Math.round(2 * turn + 5 * crouch + 6 * stretch)
  if (away > 0.4) head(stamp, x, y, {}, true)
  else turnHead(stamp, x, y, turn, facing, -0.55 * stretch)
  if (away >= 0.6) tail(stamp, 0, -7, 7 * sway, -11, 5 * sway, -20)
  if (stretch > 0.25) stamp(-11 - 9 * stretch, -3, nearPaw)
}

const haunch = [
  "           uuuuuuu       ",
  "        uuuhhihhhcuuu    ",
  "      uuhhhcdgchcdgccu   ",
  "    uuhchchhddichcddgcu  ",
  "  uuhchcdgccdichchcdgccu ",
  " uhchchhddichichichchhcu ",
  " uchhchhcdchchchchchhcdcu",
  "uichichhichhihhhchhcddddu",
  "uchhhichhhwiwwwhhichchhcdu",
  "uhhwwhhwiwwvvvvwhhchhcdcu",
  "uhwiwwvvvwvvvvvvwhhhcdgcu",
  "uwwvvvvvvvvvvvvvwwhhcdcu ",
  "uwwvwiwwiwwiwwiwihhchhcu ",
  " uwiwiiiiiitttttiichhuu  ",
  "  uutttttuuuuuuuuuuuu    ",
  "    uuuuu                ",
]

// Expand the back by one row on the inhale, keeping the belly on the rim.
const fullBreath = [...haunch.slice(0, 9), ...haunch.slice(8)]

/** Lower the chin onto the paws, then breathe with the back. */
export function curl(stamp: Stamp, down: number, eyes: Eyes, breath: number, twitch: number) {
  if (down < 0.2) {
    sit(stamp, { x: -6 * down, nod: 5 * down, tuck: down, eyes })
    return
  }
  const x = Math.round(-6 * down)
  const coat = breath * down >= 0.5 ? fullBreath : haunch
  if (down < 0.7) stamp(-10, -12, chest)
  stamp(-11 + Math.round(4 * down), 1 - coat.length, coat)
  tail(stamp, 10, -6, 19, -10 + 8 * down, 15 - 14 * down, -16 + 13 * down + twitch)
  head(stamp, x, -25 + Math.round(6 * down), { eyes, tilt: -0.27 * down, leftEar: twitch > 0 ? 2 : 0 })
  stamp(x - 6, -4, paw)
  stamp(x, -4, rightPaw)
}

let rolls: string[][] | undefined

function rollHeads() {
  const grid = spriteGrid({ x: 15, y: 0, width: 31, height: 19 })
  head(grid.stamp, 0, 0, { eyes: "happy", mouth: "tongue" })
  return headTurns(grid.pixels, 31, 19, 18)
}

export function tumble(stamp: Stamp, down: number, kick: number, bellyUp: boolean) {
  const angle = Math.round(down * (bellyUp ? 16 : 5))
  if (!angle) return sit(stamp, { nod: down * 5 })
  const x = Math.round(-7 * down)
  const high = Math.round((bellyUp ? 10 : 5) * down)
  // Keep the ear and whisker tips above the input edge during the turn.
  const y = -16 + Math.round(5 * Math.max(0, (angle - 9) / 7))
  tail(stamp, 7, -6, 18, -4, 15 + kick, -16 + 10 * down - kick)
  stamp(-10, -12, chest)
  stamp(-11 + Math.round(2 * down), -15, haunch)
  if (bellyUp) {
    stamp(5, -8 - high - kick, ["  uu ", " uwwu", "ucwhu", "ucchu", "ucchu", "uhhhu", " uhcu"])
    stamp(4, -10 - high - kick, pads)
    stamp(10, -7 - high + kick, pads)
  } else {
    stamp(9, -3, nearPaw)
    stamp(12, -7 - high + kick, pads)
  }
  rolls ??= rollHeads()
  stamp(x - 18, y - 18, rolls[angle - 1]!)
  if (bellyUp && down > 0.65) {
    stamp(0, -9 - kick, pads)
    stamp(7, -9 + kick, pads)
  } else {
    stamp(x - 6, -4, paw)
    stamp(x, -4, rightPaw)
  }
}
