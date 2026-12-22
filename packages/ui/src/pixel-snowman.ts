import { arc, float, heart, note, pose, scatter, sleep, wave } from "./mascot-motion"
import { mascotFrames, spriteGrid, type MascotFrame, type Stamp } from "./pixel-mascot"

export const snowmanMotions = ["wave", "hop", "dance", "toss", "hat", "slide", "melt", "nap"] as const
export type SnowmanMotion = typeof snowmanMotions[number]

// S: snow, D: its shade, z: outline, C: carrot, R and T: hat, G and F: scarf.
const hat = [
  "    TTTT   ",
  "  TTRRRRT  ",
  " TRRRRRRRTz",
  " TRRRRRRTSS",
  "zSSSSSSSSDz",
]
const head = [
  " zSSSSSSSz ",
  "zSSSSSSSSDz",
  "zSSSSSSSSDz",
  "zSSSSSSSSDz",
  "zSSSSSSSDDz",
  " zDSSSSDDz ",
]
const scarf = [" GGGGGGGFF ", "  FGGGGFF  "]
const tail = ["GG ", "GF ", " GF"]
const body = [
  "  zSSSSSSSDz  ",
  " zSSSSSSSSDDz ",
  "zSSSSSSSSSSDDz",
  "zSSSSSSSSSSDDz",
  " zDSSSSSSDDDz ",
  "  zzzzzzzzzz  ",
]
const puddle = [
  "  zSSSSSSSSSDz  ",
  " zSSSSSSSSSSDDz ",
  "zSSSSSSSSSSSDDDz",
  " zzzzzzzzzzzzzz ",
]
const ball = [" z ", "zSz", " z "]
const drop = ["j", "l"]
const eyes = { open: ["k", "k"], closed: ["nn"], happy: [" n ", "n n"] } as const

type Pose = {
  x?: number
  /** Rows the head sinks into the body. */
  nod?: number
  tilt?: number
  gaze?: number
  /** From 0 to 1, how far the body has melted. */
  melt?: number
  eyes?: keyof typeof eyes
  mouth?: "smile" | "open"
  /** From 0 to 1, how far the hat is lifted off the head. */
  hat?: number
  /** From hanging at 0 to overhead at 1. */
  left?: number
  right?: number
}

const resting = 0.3

/** Draw a twig from the shoulder and return the place of its hand. */
function twig(stamp: Stamp, side: -1 | 1, x: number, y: number, lift: number) {
  const angle = (lift - resting) * 1.6
  let hand = { x, y }
  for (let i = 0; i <= 5; i++) {
    hand = { x: x + side * (5 + i * Math.cos(angle)), y: y - i * Math.sin(angle) }
    stamp(hand.x, hand.y, ["b"])
  }
  stamp(hand.x, hand.y - 1, ["b"])
  return hand
}

function stand(stamp: Stamp, pose: Pose) {
  const { x = 0, tilt = 0, gaze = 0, melt = 0, hat: lifted = 0, mouth, left = resting, right = resting } = pose
  const sunk = Math.round(melt * 3)
  const shoulder = -5 + sunk
  twig(stamp, -1, x / 2, shoulder, left)
  const hand = twig(stamp, 1, x / 2, shoulder, right)
  if (sunk > 1) stamp(-8, -3, puddle)
  else {
    stamp(-7, -5, body)
    for (const y of [-3, -1]) stamp(0, y, ["k"])
  }
  const top = -12 + (pose.nod ?? 0) + sunk
  const look = pose.eyes ?? "open"
  stamp(x - 5, top, head, tilt)
  stamp(x - 5, top + 5, scarf)
  stamp(x + 2, top + 6, tail)
  for (const side of [-3, 3]) {
    stamp(x + side + gaze - (look === "happy" ? 1 : 0), top + (look === "closed" ? 2 : 1), eyes[look], tilt)
    stamp(x + side + Math.sign(side) + gaze, top + 3, ["p"], tilt)
  }
  stamp(x + gaze, top + 2, ["CC"], tilt)
  stamp(x - 1 + gaze, top + 4, mouth === "open" ? ["nnn"] : [" n "], tilt)
  stamp(x - 5 + 4 * lifted, top - 4 - 2 * lifted, hat, tilt + lifted)
  return hand
}

export function snowmanFrame(motion: SnowmanMotion, frame: number): MascotFrame {
  const t = frame % mascotFrames
  const { stamp, pixels } = spriteGrid()
  const blink = t === 16 || t === 17 || t === 76 || t === 77
  const base: Pose = { eyes: blink ? "closed" : "open" }
  let travel = 0
  switch (motion) {
    case "wave": {
      const lift = pose(t, 6, 20, 70, 86)
      stand(stamp, { ...base, x: -lift, tilt: -0.6 * lift, right: resting + lift * (0.5 + 0.22 * wave(t, 16)),
        eyes: lift > 0.6 ? "happy" : base.eyes, mouth: lift > 0.6 ? "open" : "smile" })
      float(stamp, -8, -10, t - 22, heart)
      float(stamp, -8, -10, t - 50, heart)
      break
    }
    case "hop": {
      const spring = arc(t, 18, 34) + arc(t, 54, 70)
      const squat = arc(t, 6, 18) + arc(t, 34, 44) + arc(t, 44, 54) + arc(t, 70, 82)
      const airborne: Stamp = (x, y, art, slope) => stamp(x, y - 3 * spring, art, slope)
      stand(airborne, { ...base, nod: 2 * squat + 2 * spring, left: resting + 0.5 * spring, right: resting + 0.5 * spring,
        eyes: spring > 0.3 ? "happy" : base.eyes, mouth: spring > 0.3 ? "open" : "smile" })
      for (const land of [34, 70]) for (const side of [-7, 7]) scatter(stamp, side, -1, t - land, "D")
      break
    }
    case "dance": {
      const moving = pose(t, 3, 14, 80, 93)
      const step = moving * wave(t, 24)
      stand(stamp, { ...base, x: 1.6 * step, nod: Math.abs(step), tilt: -0.8 * step,
        left: resting + 0.45 * (moving - step), right: resting + 0.45 * (moving + step),
        eyes: moving > 0.5 ? "happy" : base.eyes })
      float(stamp, -9, -10, t - 10, note)
      float(stamp, 9, -11, t - 34, note)
      float(stamp, -9, -10, t - 58, note)
      travel = 0.08 * step
      break
    }
    case "toss": {
      const ready = pose(t, 5, 16, 80, 92)
      const height = arc(t, 20, 38) + arc(t, 40, 58) + arc(t, 60, 78)
      const hand = stand(stamp, { ...base, x: -ready, gaze: ready, nod: ready - height,
        right: resting + 0.15 * ready, mouth: height > 0.4 ? "open" : "smile" })
      if (ready > 0.5) stamp(hand.x - 1, hand.y - 3 - 7 * height, ball)
      break
    }
    case "hat": {
      const lift = pose(t, 8, 24, 66, 84)
      stand(stamp, { ...base, nod: 3 * lift, right: resting + 0.62 * lift, hat: lift,
        eyes: lift > 0.6 ? "happy" : base.eyes })
      float(stamp, -8, -9, t - 34, heart)
      break
    }
    case "slide": {
      const leg = Math.min(t, mascotFrames - t)
      const away = pose(leg, 8, 42, 60, 70)
      const speed = arc(leg, 8, 42)
      const side = t < 48 ? -1 : 1
      stand(stamp, { ...base, x: side * speed, gaze: side * speed, tilt: side * 0.7 * speed,
        left: resting + 0.3 * speed, right: resting + 0.3 * speed, mouth: speed > 0.4 ? "open" : "smile" })
      if (speed > 0.4) scatter(stamp, -side * 7, 0, t % 12, "D")
      travel = -0.7 * away
      break
    }
    case "melt": {
      const melt = pose(t, 6, 30, 58, 84)
      stand(stamp, { ...base, melt, left: resting - 0.2 * melt, right: resting - 0.2 * melt,
        eyes: melt > 0.7 ? "closed" : base.eyes, mouth: melt > 0.3 ? "open" : "smile" })
      if (melt > 0.2) for (const side of [-7, 6]) stamp(side, -10 + (t + side * 3 + 48) % 12 / 2, drop)
      break
    }
    case "nap": {
      const down = pose(t, 4, 22, 74, 92)
      const breath = down * (0.5 + 0.5 * wave(t, 32))
      stand(stamp, { ...base, nod: down + breath, tilt: 0.7 * down, x: down, left: resting - 0.25 * down, right: resting - 0.25 * down,
        eyes: down > 0.6 ? "closed" : base.eyes })
      float(stamp, -8, -11, t - 22, sleep)
      float(stamp, -8, -11, t - 48, sleep)
      break
    }
  }
  return { sprite: pixels.join(""), travel: travel || 0 }
}
