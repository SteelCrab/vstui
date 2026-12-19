import { mascotFrames, spriteGrid } from "./pixel-mascot"

export const puppyMotions = [
  "wag", "tilt", "pant", "bark", "listen",
  "paw", "beg", "shake", "peek", "lick",
  "hop", "dance", "spin", "fetch", "chew",
  "walk", "run", "sniff", "bow", "dig",
  "howl", "scratch", "belly", "nap", "yawn",
] as const
export type PuppyMotion = typeof puppyMotions[number]

// Cream Pomeranian with a pointed muzzle, a thick ruff and a curled tail.
const face = [
  "       #       ",
  "     ##w##     ",
  "   ##fwwwf##   ",
  " #wcfwwwwwfcw# ",
  "#vwffwvvvwffwv#",
  " #wmvv###vvmw# ",
  "#fwwvvv#vvvwwf#",
  " ##fwvvvvvwf## ",
  "   #fwvvvwf#   ",
]
const ears = [
  [" #  ", "#w# ", "#fm#", "#cmf"],
  ["#   ", "#w# ", "#fm#", "#cmf"],
  ["    ", "  # ", "##f#", "#mfv"],
]
const rightEars = ears.map(ear => ear.map(line => line.split("").reverse().join("")))
const chest = [
  "  #www#  ",
  " #fvvvf# ",
  "#cfvvvfc#",
  "#fwwvwwf#",
  "#fffcfff#",
  " ####### ",
]
const paw = [" ## ", "#vv#", " ## "]
const farPaw = [" ## ", "#cc#", " ## "]
const pads = [" ## ", "#vv#", "#pp#", " ## "]
const tails = [
  ["  #### ", " #wwfw#", "#ww#cf#", " ##vvf#", " #wwfc#", "#wwfc# ", " #cc#  "],
  ["   ### ", "  #vvw#", " #wfcf#", " #cfvw#", " ##vwf#", "#wwfc# ", " ###   "],
  ["       ", "   ### ", "  #vvw#", " #wfcf#", " #cfvw#", "#vwff# ", " ####  "],
  ["       ", "       ", "  ###  ", " #wvw# ", "#wfcfw#", "#fvwwf#", " ##### "],
]
const profile = [
  "        #   ",
  "     # #w#  ",
  "    #f##mf# ",
  "   #wwwfmw# ",
  "  #wffffwwf#",
  " #wwfwwwwww#",
  "##vwwwwfffw#",
  "##vvvmwwwvvw",
  " #vv#wwvvvwf",
  "  ##fwvvvwwf",
]
const lowered = [
  "        #   ",
  "     # #w#  ",
  "    #f##mf# ",
  "   #wwwfmw# ",
  "   #wffffwf#",
  "  #wfwwwwwf#",
  "  #wvwwwvvw#",
  " #wvmvvwwfc#",
  "##vv#vwvfc# ",
  "##v#fwvfc#  ",
  " ## #####   ",
]
const ruff = [
  " #wwwwwwf",
  "#vwvvvwwf",
  " #wwvvwfc",
  "  #fwwfc#",
  "   #cc#  ",
]
const body = [
  "  ########  ",
  " #wwwfffww# ",
  "#fvwwwwwffw#",
  "#wwvvvwwwwf#",
  "#fwvvwwwffc#",
  " #fwvvvwfc# ",
  "  ##cccfc#  ",
]
const plume = [
  "    ###  ",
  "  ##wvv# ",
  " #wvvvww#",
  " #wf##cf#",
  "  ##vwvw#",
  "  #vwvwc#",
  " #ffwfc# ",
  "  #####  ",
]
const biscuit = [" ##     ## ", "#fc#####cf#", " #ccccccc# ", "#cb#####bc#", " ##     ## "]
const belly = [
  "  ########  ",
  " #fwvvvvwf# ",
  "#wwvvvvvwwf#",
  "#cfvvvvwwff#",
  " #cffffffc# ",
  "  ########  ",
]
const upsideDown = [...face].reverse()
const ball = [" rr ", "rvrr", "rrrr", " rr "]
const nape = [
  "       #       ",
  "     ##w##     ",
  "   ##fwwwf##   ",
  " #wcfwwwwwfcw# ",
  "#vwwwwwwwwwwwv#",
  " #wwwwwwwwwww# ",
  "#fwwwwwwwwwwwf#",
  " ##fwffwffwf## ",
  "   #cfffffc#   ",
]
const upturned = [
  " ##      #  ",
  " ##v#   #f# ",
  " #vvvv##wm# ",
  "  #vvwwwfmf#",
  "  ###wwwwwf#",
  "   #wv##www#",
  "  #wvvvvwww#",
  "   #vvvwfwfw",
  "  #wvvvwwwfw",
  "   #wvwwwff#",
  "   #fwvwwc# ",
  "    ##ffc#  ",
]

type Stamp = ReturnType<typeof spriteGrid>["stamp"]
type Expression = {
  x?: number
  drop?: number
  tilt?: number
  leftEar?: number
  rightEar?: number
  eyes?: "open" | "happy" | "closed"
  mouth?: keyof typeof mouths
  back?: boolean
}
const mouths = {
  smile: ["# # #", " # # "],
  tongue: ["", "##p##", " #p# "],
  pant: ["", "##p##", " #p# ", "  p  "],
  open: [" ### ", "##p##", " #p# "],
}

function head(stamp: Stamp, expression: Expression) {
  const { x = 0, drop = 0, tilt = 0, leftEar = 0, rightEar = 0, eyes = "open", mouth = "smile", back } = expression
  const top = -13 + drop
  stamp(x - 7, top + 1, back ? nape : face, tilt)
  stamp(x - 5, top, ears[leftEar]!, tilt)
  stamp(x + 2, top, rightEars[rightEar]!, tilt)
  if (back) return
  for (const dx of [-3, 3]) {
    if (eyes === "open") stamp(x + dx, top + 4, ["#", "#"], tilt)
    else if (eyes === "happy") stamp(x + dx - 1, top + 4, [" # ", "# #"], tilt)
    else stamp(x + dx - 1, top + 5, ["###"], tilt)
  }
  stamp(x - 2, top + 7, mouths[mouth], tilt)
}

function sitting(stamp: Stamp, tail: number, expression: Expression, left = 0, right = 0) {
  stamp(4, -7, tails[tail]!)
  stamp(-4, -5, chest)
  head(stamp, expression)
  for (const side of [-1, 1]) {
    const lift = side < 0 ? left : right
    const x = side < 0 ? -4 : 1
    if (!lift) {
      stamp(x, -2, paw)
      continue
    }
    const at = lift >= 5 ? x : x + side
    for (let y = -lift; y < -2; y++) stamp(at, y, ["#fc#"])
    stamp(at, -3 - lift, pads)
  }
}

function leg(stamp: Stamp, x: number, y: number, reach: number, lift = 0) {
  stamp(x, y - 3, ["#fc#"])
  stamp(x + Math.round(reach / 2), y - 2, ["#fw#"])
  stamp(x + reach, y - lift - 1, ["#ww#", " ## "])
}

function onFeet(stamp: Stamp, motion: PuppyMotion, t: number, wag: number) {
  const step = t % 8
  const walk = motion === "walk" || motion === "fetch"
  const run = motion === "run"
  const dig = motion === "dig"
  const bow = motion === "bow" ? Math.round(1.5 - 1.5 * Math.cos(t * Math.PI / 16)) : 0
  const sniff = motion === "sniff" ? [1, 2, 3, 3, 2, 3, 3, 2][step]! : 0
  let bounce = 0
  let stride = 0
  if (run) {
    bounce = [0, 1, 2, 2, 1, 0, 0, 0][step]!
    stride = [1, -1, -3, -3, -2, 0, 1, 2][step]!
  } else if (walk) {
    bounce = step % 4 === 2 ? 1 : 0
    stride = 2 - Math.abs(step - 4)
  }

  stamp(2, -13 + Math.max(0, wag - 1 - bounce), plume)
  if (walk || run) {
    stamp(-4 - stride, -3 - bounce, farPaw)
    stamp(3 + stride, -3 - bounce, farPaw)
  }
  stamp(-3, -8 - bounce, body, -bow / 3)
  leg(stamp, 3, run ? -bounce : 0, -stride, walk && step > 0 && step < 4 ? 1 : 0)
  leg(stamp, -4, run ? -bounce : 0, stride - bow, walk && step > 4 ? 1 : 0)
  if (motion === "howl" && t >= 6 && t < 25) {
    stamp(-8, -13, upturned)
    if (step < 4) stamp(-6, -9, ["#p#", " # "])
    return
  }
  const drop = dig ? [1, 1, 2, 2][step % 4]! : Math.min(2, bow + sniff)
  const headY = -12 - Math.min(1, bounce) + drop
  const x = sniff && t % 16 < 8 ? -8 : -9
  stamp(-6, -6 - bounce, ruff)
  stamp(x, headY, sniff || bow > 1 || dig ? lowered : profile)
  if (bow > 1 || sniff === 3) stamp(x + 4, headY + 6, ["##"])
  else stamp(x + 4, headY + 5, ["#", "#"])
  if (motion === "fetch") stamp(x, headY + 7, ball)
  else if (walk || run) stamp(x + 2, headY + 8, ["vp#", " # "])
  if (bow > 1) stamp(-4 - bow, -2, [" #### ", "#vvvww#", " ##### "])
  if (dig) {
    const reach = [-3, -4, -2, 0][step % 4]!
    stamp(-7 - reach, -2, farPaw)
    stamp(-5 + reach, -2 - (step % 4 === 0 ? 1 : 0), paw)
  }
}

export function puppySprite(motion: PuppyMotion, frame: number): string {
  const t = frame % mascotFrames
  const beat = Math.floor(t / 2)
  const sway = Math.sin(t * Math.PI / 16)
  const stride = Math.sin(t * Math.PI / 4)
  const step = Math.round(stride)
  const wag = Math.round(1.5 + 1.5 * stride)
  const calm = Math.round(1 + sway)
  const flip = motion === "run" || (motion === "spin" && t >= 16 && t < 26) || (motion === "walk" && t >= 18 && t < 30)
  const jump = motion === "hop" ? Math.max(0, Math.min(2, 3 - Math.abs(t % 16 - 8))) : 0
  const { pixels, stamp } = spriteGrid({ x: flip ? 10 : 9, y: 13 - jump, flip })
  const eyes = t === 26 || t === 27 ? "closed" : "open"

  switch (motion) {
    case "wag":
      sitting(stamp, wag, { eyes, mouth: "tongue", x: Math.round(sway) })
      break
    case "tilt":
      sitting(stamp, calm, { eyes, drop: 1, tilt: sway * 1.15 })
      break
    case "pant":
      sitting(stamp, calm, {
        eyes: beat % 8 < 4 ? "happy" : "open", mouth: step > 0 ? "pant" : "tongue", drop: step < 0 ? 1 : 0,
      })
      break
    case "bark": {
      const bark = [2, 4, 10, 11].includes(beat)
      const ear = bark ? 2 : 0
      sitting(stamp, wag, { eyes, mouth: bark ? "open" : "smile", drop: bark ? 0 : 1, leftEar: ear, rightEar: ear })
      break
    }
    case "listen": {
      const lift = [0, 1, 2, 2, 1, 0, 1, 0][beat % 8]!
      sitting(stamp, calm, { eyes, leftEar: beat < 8 ? lift : 0, rightEar: beat < 8 ? 0 : lift, x: Math.round(-sway) })
      break
    }
    case "paw": {
      const lift = [0, 0, 1, 2, 3, 4, 4, 4, 3, 4, 3, 2, 1, 0, 0, 0][beat]!
      sitting(stamp, wag, { x: lift ? 1 : 0, eyes, mouth: "tongue" }, lift)
      break
    }
    case "beg": {
      const lift = Math.round(2 - 2 * Math.cos(t * Math.PI / 8))
      sitting(stamp, calm, { eyes: "happy", drop: lift ? 0 : 1, mouth: "tongue" }, lift, lift)
      break
    }
    case "shake": {
      const shaking = t >= 4 && t < 24
      const shake = shaking ? [0, 1, 0, -1][t % 4]! : 0
      sitting(stamp, calm, {
        x: shake, drop: 1, tilt: -shake, eyes: shaking ? "closed" : "open",
        leftEar: shaking ? 1 - shake : 0, rightEar: shaking ? 1 + shake : 0,
      })
      break
    }
    case "peek": {
      const lift = [0, 0, 1, 3, 5, 6, 6, 6, 6, 6, 6, 6, 5, 3, 1, 0][beat]!
      const peek = beat === 8 || beat === 9
      sitting(stamp, calm, { eyes: lift === 6 && !peek ? "closed" : "open", drop: 1 }, lift, peek ? 2 : lift)
      break
    }
    case "lick": {
      sitting(stamp, calm, { eyes: beat % 8 > 2 && beat % 8 < 6 ? "happy" : "open" })
      const tongue = ["", "", "  p", "  p", " p ", "p  ", "p  ", ""][beat % 8]!
      if (tongue) stamp(-1, -7, [tongue, tongue, " p "])
      break
    }
    case "hop": {
      const drop = [0, 0, 0, 1, 2, 3, 2, 2, 2, 2, 2, 3, 2, 1, 0, 0][t % 16]!
      const lift = jump ? 2 : 0
      sitting(stamp, wag, { eyes: jump ? "happy" : "open", mouth: "tongue", drop, leftEar: lift, rightEar: lift })
      break
    }
    case "dance":
      sitting(stamp, wag, { x: step, drop: 1, eyes: "happy", mouth: "tongue" }, 2 + 2 * step, 2 - 2 * step)
      break
    case "spin":
      if (beat >= 6 && beat <= 9) {
        stamp(-4, -5, chest)
        head(stamp, { back: true, drop: 1 })
        stamp(-3, -7, tails[calm]!)
      } else if (beat >= 3 && beat <= 12) onFeet(stamp, motion, t, wag)
      else sitting(stamp, wag, { eyes, mouth: "tongue" })
      break
    case "walk":
      if (t % 16 < 2 || t % 16 >= 14) {
        sitting(stamp, wag, { eyes, mouth: "tongue" }, step < 0 ? 1 : 0, step > 0 ? 1 : 0)
      } else onFeet(stamp, motion, t, wag)
      break
    case "fetch":
    case "run":
    case "sniff":
    case "bow":
    case "dig":
    case "howl":
      onFeet(stamp, motion, t, wag)
      break
    case "chew":
      sitting(stamp, calm, { eyes: step > 0 ? "closed" : "open", drop: 1 + step })
      stamp(-5, -6 + step, biscuit, sway)
      break
    case "scratch": {
      const scratch = t >= 4 && t < 26
      sitting(stamp, wag, { x: -1, eyes: scratch ? "closed" : "open", rightEar: scratch && step > 0 ? 2 : 0 })
      if (scratch) {
        stamp(4, -5, [" ## ", "#wf#", "#cf#", " ## "])
        stamp(4, -7 - step, pads)
      }
      break
    }
    case "belly":
      stamp(4, -7, tails[calm]!)
      stamp(-2, -5, belly)
      stamp(2, -8 - step, pads)
      stamp(6, -8 + step, pads)
      stamp(-9, -8, upsideDown)
      stamp(-7, -2, ["#cmf", "#wm#", " ## "])
      stamp(-1, -2, ["fmc#", "#mw#", " ## "])
      stamp(-5, -5, ["#     #", "#     #"])
      stamp(-4, -8, [" #p# ", "##p##"])
      break
    case "nap":
      stamp(-3, -6, body)
      head(stamp, { x: -1, drop: sway > 0 ? 3 : 4, eyes: "closed", leftEar: beat === 4 ? 1 : 0 })
      stamp(-6, -2, paw)
      stamp(0, -2, paw)
      break
    case "yawn": {
      const wide = beat >= 5 && beat <= 10
      const drop = Math.round(1 + Math.cos(t * Math.PI / 16))
      sitting(stamp, calm, { eyes: beat >= 3 && beat <= 12 ? "closed" : "open", mouth: wide ? "open" : "smile", drop })
      break
    }
  }
  return pixels.join("")
}
