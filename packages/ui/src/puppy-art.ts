import type { Stamp } from "./pixel-mascot"
import { expression, eyeShapes, leg, mirror, pads, paired, paw, paws, rollingHead, type Eyes, type Face, type Paws } from "./mascot-art"

const face = paired([
  "   uuuuu",
  "  uuhhii",
  " uhhiiii",
  " uhiiiii",
  "uiiwiwww",
  "uiiwwwww",
  " uiwwwww",
  "uiwwwwww",
  " uhwiwww",
])
const ears = [
  [" uu  ", "uhhu ", "uhxih", "uiihi"],
  ["     ", " uu  ", "uhxhi", "uiihi"],
  ["     ", "     ", " uuu ", "uhxhi"],
]
const rightEars = ears.map(mirror)
const chest = paired([
  " uihhww",
  "uhhiwww",
  "uiwwwww",
  " uwwwww",
  "uiwiwww",
  " uuhiwi",
  "   uuuu",
])
const plume = [
  " uuuuu  ",
  "uwwwiiu ",
  "uwhhhwiu",
  " uhuihwu",
  "  uhhwiu",
  " uhiwihu",
  "uhhhhiu ",
  " uuuuu  ",
]

function head(stamp: Stamp, x: number, y: number, pose: Face) {
  const { tilt } = pose
  stamp(x - 7, y + 2, face, tilt)
  stamp(x - 5, y + 1, ears[pose.leftEar ?? 0]!, tilt)
  stamp(x + 1, y + 1, rightEars[pose.rightEar ?? 0]!, tilt)
  expression(stamp, x, y, pose, "puppy")
}

type Sit = Face & Paws & { wag?: number; tuck?: number; lean?: number; drop?: number; sink?: number }

function swish(stamp: Stamp, wag: number, tuck = 0) {
  stamp(3 + wag - 6 * tuck, -9 - wag, plume, wag * 0.25)
}

export function sit(stamp: Stamp, pose: Sit) {
  const sink = Math.round(pose.sink ?? 0)
  const body: Stamp = sink ? (x, y, art, tilt) => stamp(x, y + sink, art, tilt) : stamp
  swish(body, pose.wag ?? 0, pose.tuck)
  body(-6, -6, chest)
  head(body, pose.lean ?? 0, -13 + Math.round(pose.drop ?? 0), pose)
  paws(stamp, sink ? { spread: Math.min(sink, 3) } : pose)
}

const quarter = [
  "  uu    uu  ",
  " uihu  uihu ",
  " uixuuuhxiu ",
  " uihhiihhiu ",
  "uhhiiiiiiihu",
  "uiiwwiwwwwiu",
  "uiwwwwwwwwwu",
  " uwwwwwwwwu ",
  " uiwwwwwwiu ",
  "  uiiwwiwu  ",
  "   uuaauu   ",
]
const profile = [
  "     u   uu ",
  "    uhu uiu ",
  "   uuhuuhxu ",
  "  uhiihhhiiu",
  "  uiiiiiiiwu",
  " uiwwiwiwwwu",
  "uiwwwwwwwwui",
  "k#wwwwwwwuw ",
  " unnwwwwiwi ",
  "   uuiwwwiu ",
  "     uwiwu  ",
]
const howling = [
  "         uu",
  "    uu  uhu",
  "kuuuhiuuhxu",
  "uwwwhhihihu",
  " nuwiihhiwu",
  "  nwwniiwiu",
  "  uwnnwiwwu",
  "   uwwxxwwu",
  "   uiwwwwiu",
  "   uwwwwiu ",
  "    uwwiwu ",
]
const sideBody = [
  "  uuuuuuuu   ",
  " uihhhhhhhuu ",
  "uhiiiiiihhhuu",
  "uiiiiiiiiihhu",
  "uiwwwwwiiihiu",
  "uiwwwwwwiiihu",
  " uwwiiiiuiiu ",
  "  uuaauu uu  ",
]
const curled = [
  "   uuuu   ",
  " uuwwiiu  ",
  "uwihhhwiu ",
  " uhhwiwhu ",
  "  huiwwiu ",
  "  hiwwihu ",
  "hiwhhhiu  ",
]
const ruff = [
  " uiwwwiu ",
  "uwwwwwwwu",
  " uiwwwiu ",
  "uiwwiwiu ",
  " uwiwwu  ",
  "  uaiu   ",
  "   uu    ",
]

function quarterHead(stamp: Stamp, x: number, y: number, eyes: Eyes) {
  stamp(x, y, quarter)
  stamp(x + 1, y + 4, eyes === "open" ? ["k#", "n#"] : ["  ", "nn"])
  stamp(x + 6, y + 4, eyeShapes[eyes][1])
  stamp(x + 8, y + 7, ["xx"])
  stamp(x + 2, y + 7, [" k ", "n n"])
}

type Stand = {
  turn: number
  wag: number
  tuck?: number
  eyes?: Eyes
  gait?: number
  pace?: number
  leap?: number
  bow?: number
  sniff?: number
  howl?: number
  dig?: number
  pant?: boolean
  away?: number
}

export function stand(stamp: Stamp, pose: Stand) {
  const { turn, wag, tuck = 0, eyes = "open", gait = 0, pace = 0, howl = 0, away = 0, bow = 0 } = pose
  if (turn < 0.12) return sit(stamp, { eyes, wag, tuck })
  const phase = gait * 2 * Math.PI
  const running = pose.leap !== undefined
  const reach = Math.round((running ? 2.5 : 1.6) * Math.cos(phase) * pace)
  const lift = -Math.round((running ? 2 : 1) * Math.sin(phase) * pace)
  const floor = -Math.round(pose.leap ?? 0)
  const rise = running ? -floor : Math.round(Math.sin(phase) ** 2 * pace * 0.7)
  const rear = Math.round(1 + 3 * turn)
  const front = -4
  const top = -7 - Math.round(2 * turn) - rise
  if (away > 0.4) {
    const side = Math.round(4 * (1 - away))
    stamp(-5 - side, -12, ears[0]!)
    stamp(1 - side, -12, rightEars[0]!)
    stamp(-7 - side, -11, face)
    stamp(-6 + side, -9, sideBody)
    leg(stamp, -3 + side, -4, reach, Math.min(0, lift))
    leg(stamp, 3 + side, -4, -reach, -Math.max(0, lift))
    stamp(-4 + 2 * side, -10 + wag, plume)
    return
  }
  if (pace > 0) {
    const farReach = running ? Math.round(2.5 * Math.cos(phase - 0.8) * pace) : -reach
    const farLift = running ? -Math.round(2 * Math.sin(phase - 0.8) * pace) : -lift
    leg(stamp, rear - 1, top + 4, -farReach, floor - 1 - Math.max(0, farLift), true)
    leg(stamp, front + 1, top + 4, farReach, floor - 1 + Math.min(0, farLift), true)
  }
  if (turn < 0.55) swish(stamp, wag, tuck)
  stamp(-6 + 2 * turn, top, sideBody, -bow * 0.6)
  if (turn >= 0.55) stamp(1 + wag, top - 4 - bow + wag, curled)
  leg(stamp, rear, top + 4, -reach, floor - Math.max(0, lift))
  leg(stamp, front, top + 4, reach - Math.round(2 * bow), floor + Math.min(0, lift))
  if (turn < 0.5) {
    stamp(-6 - turn * 3, -6, chest)
    paws(stamp, {})
  } else stamp(-7, -8 - rise + bow, ruff)

  if (turn < 0.25) head(stamp, -5 * turn, -13, { eyes })
  else if (turn < 0.76) quarterHead(stamp, -6 - 4 * turn, -13 - rise, eyes)
  else if (howl > 0.76) {
    stamp(-9, -14, howling)
    if (howl > 0.92) stamp(-8, -10, ["nr", " np", " uu"])
  } else {
    const drop = Math.round(Math.max(1.8 * bow, 2.5 * (pose.sniff ?? 0)))
    const x = -11 + Math.round(2 * (1 - turn) + 3 * away)
    const y = -13 - rise + drop - Math.round(howl)
    const tilt = howl * 1.6 - drop / 3
    const blink = eyes !== "open" || bow > 0.7 || howl > 0.48
    stamp(x, y, profile, tilt)
    stamp(x + 4, y + 4, eyeShapes[blink ? "closed" : "open"][0], tilt)
    stamp(x + 7, y + 7, ["xx"], tilt)
    if (pose.pant) stamp(x + 1, y + 8, ["nnn", " pp", " p "], tilt)
  }
  if (bow > 0.32 && pose.dig === undefined) {
    stamp(-5 - 4 * bow, -2, ["uiwwwhu", "uwwiiuu", " uuuu  "])
  }
  if (pose.dig !== undefined) {
    const dig = Math.round(2 * Math.cos(pose.dig))
    const digging = Math.round(Math.sin(pose.dig))
    stamp(-7 - dig, -2 - Math.max(0, digging), paw)
    stamp(-7 + dig, -2 + Math.min(0, digging), paw)
  }
}

const biscuit = [" uu   uu ", "uhhuuuhhu", "ughhhhggu", " uuggguu ", "  uuuuu  "]
export function chew(stamp: Stamp, y: number, tilt: number) {
  stamp(-4, y, biscuit, tilt)
}

const curledCoat = [
  "    uuuuuu     ",
  "  uuiwwiihuu   ",
  " uwhiiiihhiwu  ",
  "uhiiwwiiiiihhu ",
  "uiiwwwwwiiihihu",
  "uiwwwwuiwiihhuu",
  "uwwwwuwhiiwihhu",
  "uiiwiuiiiihhhu ",
  "uiiiiuhhiiihu  ",
  " uuuuuuuuuuu   ",
]
const inhale = [...curledCoat.slice(0, 5), ...curledCoat.slice(4)]
const chin = [
  "     uu  uu  ",
  "   uuhhuuhhu ",
  "  uihhiihxiu ",
  "  uiiiiihhiu ",
  " uiiiiiiiiwiu",
  " uiwwwiwwwwu ",
  "uiwwwwwwwwiu ",
  "k#wwwwwiiwu  ",
  " unnwwwwiu   ",
  "   uuuuau    ",
]

export function lie(stamp: Stamp, down: number, lid: number, breath: number, twitch: boolean) {
  const eyes = lid > 1 ? "closed" : lid ? "sleepy" : "open"
  if (down < 0.24) return sit(stamp, { lean: -4 * down, drop: 5 * down, tuck: down, eyes })
  const coat = breath ? curledCoat : inhale
  stamp(-5 - 3 * (1 - down), 1 - coat.length, coat)
  stamp(-6, -2, paw)
  stamp(-2, -2, paw)
  if (down < 0.6) quarterHead(stamp, -7 - 2 * down, -12 + down, eyes)
  else {
    const y = -10 - Math.round((1 - down) * 3)
    stamp(-10, y, chin)
    stamp(-6, y + 4, eyeShapes[eyes][0])
    stamp(-3, y + 7, ["xx"])
    if (twitch) stamp(-2, y - 1, [" uu", "uhu"])
  }
}

const turnFace = rollingHead(head)

export function roll(stamp: Stamp, progress: number, kick: number, wag: number, eyes: Eyes) {
  const turn = Math.round(16 * progress)
  if (!turn) return sit(stamp, { wag, eyes })
  const rise = Math.round(5 * progress)
  swish(stamp, wag)
  stamp(-5, -9, curledCoat)
  if (progress < 0.64) stamp(-6, -6, chest)
  stamp(3, -4 - rise - kick, ["uiu", "uii", "uww", "uii"])
  stamp(2, -6 - rise - kick, pads)
  stamp(6, -4 - rise + kick, pads)
  turnFace(stamp, -3 * progress, -8 + Math.round(2 * Math.max(0, (turn - 9) / 7)), turn)
  if (progress > 0.65) {
    stamp(0, -5 - kick, pads)
    stamp(4, -5 + kick, pads)
  }
}
