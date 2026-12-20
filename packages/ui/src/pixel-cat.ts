import { mirror } from "./mascot-art"
import { curl, sit, stride, tumble, type Sit } from "./cat-art"
import { mascotFrames, spriteGrid, type Stamp } from "./pixel-mascot"
import { arc, bubble, ease, float, glint, heart, note, pose, scatter, sleep, wave, wings } from "./mascot-motion"

export const catMotions = [
  "wave", "walk", "look", "pounce", "wash",
  "ears", "knead", "stretch", "yawn", "nap",
  "peek", "sneak", "hop", "beg", "lick",
  "tail", "spin", "scratch", "tilt", "dance",
  "meow", "run", "roll", "flop", "blink",
] as const
export type CatMotion = typeof catMotions[number]

const yarn = [" qq ", "qvjq", "qjlq", " lq "]
const mirrorYarn = mirror(yarn)
const fish = [" lll l", "l#jjlj", " lll l"]
const feather = [" lj", "ljl", "jl ", "l  "]
const sound = [" y", "y ", "  ", "yy"]
const leftSound = mirror(sound)

/** Turn through a seated pose at each end. Distance controls the footfalls
 * so the legs slow down with the cat as it approaches the turnaround. */
function trip(stamp: Stamp, motion: "walk" | "run" | "sneak", t: number) {
  const run = motion === "run"
  const sneak = motion === "sneak"
  const leg = Math.min(t, mascotFrames - t)
  const turn = pose(leg, 4, 16, 38, 48)
  const distance = ease(leg, 12, 42)
  const pace = pose(leg, 10, 19, 37, 44)
  const steps = run ? 4 : sneak ? 2 : 3
  const gait = (t < 48 ? distance : 1 - distance) * steps
  const spring = run ? Math.max(0, -Math.cos(gait * 2 * Math.PI)) * pace : 0
  const tuck = pose(t, 38, 45, 51, 59) + (run ? pose(t, 0, 5, 9, 18) : pose(t, 78, 87, 90, 95))
  stride(stamp, {
    turn, pace, gait, run, tuck, leap: 1.6 * spring, sway: turn * wave(t, run ? 11 : 22),
    crouch: sneak ? turn * (0.85 + 0.15 * wave(t, 14)) : 0,
  })
  if (run && pace > 0.65) scatter(stamp, 7, -1, t % 12, "c")
  return distance * (run ? 0.94 : sneak ? -0.36 : -0.66)
}

function pounce(stamp: Stamp, t: number) {
  const windUp = pose(t, 5, 17, 29, 36)
  const leap = arc(t, 30, 44)
  const land = pose(t, 38, 45, 57, 74)
  const turn = pose(t, 8, 32, 62, 84)
  const shift = Math.round(windUp * 1.5 + leap + land * 2)
  const cat: Stamp = (x, y, art, slope) => stamp(x + shift, y, art, slope)
  stride(cat, { turn, crouch: windUp + 0.65 * land, leap: 3.5 * leap,
    gait: 0.5, pace: leap, sway: windUp * wave(t, 8), stretch: land * 0.45, tuck: shift / 4 })
  if (t >= 5 && t <= 81) {
    const roll = pose(t, 8, 30, 44, 55) + 0.22 * arc(t, 55, 73)
    const lift = pose(t, 5, 13, 73, 81)
    const x = -9 + 2 * roll
    const y = 1 - 4 * lift - 2 * arc(t, 44, 56) - arc(t, 56, 65)
    if (lift === 1) stamp(x + 1, -1, ["qq ", "  q"])
    stamp(x - 2, y, Math.round(roll * 4) % 2 ? mirrorYarn : yarn)
  }
}

export function catFrame(motion: CatMotion, frame: number) {
  const t = frame % mascotFrames
  const spin = motion === "spin" ? ease(t, 5, 90) : 0
  const flip = motion === "run" ? t >= 6 && t < 48
    : motion === "walk" || motion === "sneak" ? t >= 48 && t < 90
    : spin >= 0.5 && spin < 1
  const { stamp, pixels } = spriteGrid({ flip })
  const moving = pose(t, 2, 14, 81, 94)
  const sway = 0.48 * moving * wave(t, 40)
  const blink = t === 16 || t === 17 || t === 76 || t === 77
  const base: Sit = { sway, eyes: blink ? "closed" : "open", nod: moving * 0.7 * wave(t, 32) }
  let travel = 0
  switch (motion) {
    case "wave": {
      const lift = pose(t, 7, 22, 67, 82)
      const wavePaw = wave(t, 19)
      sit(stamp, { ...base, x: -lift, tilt: -lift * 0.68,
        right: { reach: lift * (4 + wavePaw), lift: lift * (4.5 + wave(t + 4, 19)) },
        mouth: lift > 0.4 ? "tongue" : "smile" })
      float(stamp, 7, -11, t - 20, heart)
      float(stamp, 7, -11, t - 49, heart)
      break
    }
    case "walk":
    case "run":
    case "sneak":
      travel = trip(stamp, motion, t)
      break
    case "look": {
      const drift = Math.cos((t - 11) * Math.PI / 35)
      const watch = pose(t, 5, 14, 81, 92)
      sit(stamp, { ...base, x: drift * watch, gaze: drift * watch, nod: -watch * (1 - drift ** 2) })
      if (watch > 0.1) {
        const flap = Math.abs(t % 4 - 2)
        stamp(9 * drift - 1, -16 + 7 * drift ** 2 + wave(t, 12), watch < 0.6 ? ["j"] : wings[flap]!)
      }
      break
    }
    case "pounce":
      pounce(stamp, t)
      break
    case "wash": {
      const lift = pose(t, 7, 22, 68, 86)
      const rub = lift * wave(t, 18)
      sit(stamp, { ...base, x: -lift, nod: lift + rub * 0.8, tilt: -0.55 * lift,
        eyes: lift > 0.55 ? "closed" : base.eyes,
        left: { reach: 2.5 * lift - rub, lift: 4 * lift + 1.5 * rub } })
      if (lift > 0.9) scatter(stamp, -6, -7, t % 18, "j")
      break
    }
    case "ears": {
      const left = arc(t, 8, 22) + arc(t, 24, 34)
      const right = arc(t, 43, 56) + arc(t, 58, 74)
      sit(stamp, { ...base, leftEar: Math.round(2 * left), rightEar: Math.round(2 * right),
        tilt: (right - left) * 0.6, gaze: right - left })
      if (left > 0.3) stamp(-8 - left, -13, leftSound)
      if (right > 0.3) stamp(7 + right, -13, sound)
      break
    }
    case "knead": {
      const work = pose(t, 6, 20, 73, 89)
      const press = work * wave(t, 20)
      sit(stamp, { ...base, nod: 2 * work - Math.abs(press), x: press, tilt: 0.45 * press,
        eyes: work > 0.4 ? "closed" : base.eyes,
        left: { reach: work, lift: 2 * Math.max(0, press) },
        right: { reach: work, lift: 2 * Math.max(0, -press) } })
      float(stamp, -7, -10, t - 27, heart)
      break
    }
    case "stretch": {
      const stretch = pose(t, 16, 35, 60, 80)
      stride(stamp, { turn: pose(t, 4, 16, 79, 92), sway, stretch: stretch - 0.12 * arc(t, 43, 55),
        eyes: stretch > 0.5 ? "closed" : base.eyes })
      break
    }
    case "yawn": {
      const bow = pose(t, 8, 24, 68, 90)
      const gape = pose(t, 20, 38, 52, 69)
      sit(stamp, { ...base, nod: 1.6 * bow - 3 * gape, leftEar: Math.round(gape), rightEar: Math.round(gape),
        eyes: bow > 0.7 ? "closed" : bow > 0.2 ? "sleepy" : base.eyes,
        mouth: gape > 0.5 ? "open" : gape > 0.15 ? "tongue" : "smile" })
      break
    }
    case "nap": {
      const down = pose(t, 2, 24, 73, 94)
      const sleepiness = pose(t, 14, 30, 66, 80)
      const breath = 0.5 + 0.5 * wave(t - 3, 32)
      curl(stamp, down, sleepiness > 0.8 ? "closed" : sleepiness > 0.15 ? "sleepy" : "open",
        breath, arc(t, 48, 54))
      float(stamp, 3, -12, t - 23, sleep)
      float(stamp, 5, -12, t - 47, sleep)
      break
    }
    case "peek": {
      const sink = pose(t, 6, 23, 69, 88)
      const peek = pose(t, 26, 37, 57, 68)
      const glance = peek * wave(t, 33)
      sit(stamp, { ...base, sink: sink * 10 - peek * 6, x: 2 * glance, gaze: glance, nod: 0, tuck: sink })
      break
    }
    case "hop": {
      const spring = arc(t, 18, 33) + arc(t, 53, 71)
      const squat = arc(t, 6, 18) + arc(t, 33, 42) + arc(t, 43, 53) + arc(t, 71, 82)
      const airborne: Stamp = (x, y, art, slope) => stamp(x, y - 3.5 * spring, art, slope)
      sit(airborne, { ...base, nod: 2 * squat, spread: spring, eyes: spring > 0.3 ? "happy" : base.eyes,
        mouth: spring > 0.3 ? "tongue" : "smile" })
      const age = t < 42 ? t - 6 : t - 42
      if (age >= 0 && age < 18) stamp(-10 + age / 6, -17 + age / 6, bubble)
      if (age >= 18 && age < 24) stamp(-7, -16, glint)
      break
    }
    case "beg": {
      const reach = pose(t, 7, 22, 68, 85)
      const lift = reach * (4.5 + wave(t, 19))
      const paw = { lift, reach: 1.5 * reach }
      sit(stamp, { ...base, nod: -reach, gaze: reach * wave(t, 43), left: paw, right: paw,
        eyes: lift > 3.5 ? "happy" : base.eyes, mouth: lift > 4 ? "tongue" : "smile" })
      if (reach > 0.15) {
        const x = 3 * wave(t, 43)
        if (reach < 0.6) stamp(x - 2, -17, ["ll l", "ljlj"])
        else stamp(x - 3, -17 + 0.5 * reach + 0.5 * wave(t, 22), fish)
      }
      break
    }
    case "lick": {
      const raise = pose(t, 8, 21, 71, 84)
      const lap = raise * Math.max(0, wave(t, 13))
      sit(stamp, { ...base, x: raise, nod: raise + lap, eyes: raise > 0.5 ? "happy" : base.eyes,
        right: { reach: -raise, lift: 1.5 * raise } })
      if (lap > 0.15) stamp(1, -4 + lap, ["p", "p"])
      break
    }
    case "tail": {
      const swish = moving * wave(t, 27)
      sit(stamp, { ...base, x: moving, gaze: moving, tilt: swish * 0.65, sway: swish,
        tuck: 0.65 * Math.max(0, -swish) })
      break
    }
    case "spin": {
      const angle = spin * 2 * Math.PI
      const turn = Math.abs(Math.sin(angle))
      const away = Math.max(0, -Math.cos(angle))
      stride(stamp, { turn, away, gait: spin * 4, pace: turn, sway: Math.sin(2 * angle),
        tuck: pose(t, 72, 84, 90, 95) })
      travel = -0.14 * Math.sin(angle) * moving
      break
    }
    case "scratch": {
      const reach = pose(t, 9, 21, 68, 83)
      const kick = reach * wave(t, 9)
      sit(stamp, { ...base, x: reach, tilt: 0.9 * reach, rightEar: Math.round(reach + kick),
        eyes: reach > 0.45 ? "closed" : base.eyes,
        right: { reach: 4 * reach, lift: 5.5 * reach + 1.5 * kick } })
      break
    }
    case "tilt": {
      const swing = moving * Math.cos((t - 12) * Math.PI / 32)
      sit(stamp, { ...base, tilt: 1.65 * swing, x: swing, gaze: swing, nod: moving })
      const fall = pose(t, 4, 19, 71, 89)
      if (fall > 0.15) {
        const y = -17 + fall + 5 * swing ** 2
        stamp(8 * swing - 1, y, fall < 0.5 ? [" l", "j "] : feather)
      }
      break
    }
    case "dance": {
      const step = wave(t, 23) * moving
      sit(stamp, { ...base, x: step, nod: Math.abs(step), tilt: -0.8 * step,
        eyes: moving > 0.5 ? "happy" : base.eyes, mouth: moving > 0.5 ? "tongue" : "smile",
        left: { reach: 2 * moving, lift: 2.5 * (moving + step) },
        right: { reach: 2 * moving, lift: 2.5 * (moving - step) } })
      float(stamp, -8, -11, t - 10, note)
      float(stamp, 8, -10, t - 32, note)
      float(stamp, -8, -10, t - 56, note)
      travel = 0.085 * step
      break
    }
    case "meow": {
      const sing = arc(t, 10, 22) + arc(t, 26, 43) + arc(t, 54, 75)
      sit(stamp, { ...base, nod: -sing, eyes: sing > 0.6 ? "happy" : base.eyes, mouth: sing > 0.25 ? "tongue" : "smile" })
      if (sing > 0.25) {
        stamp(-9 - sing, -8, leftSound)
        stamp(8 + sing, -8, sound)
      }
      float(stamp, 6, -11, t - 29, note)
      break
    }
    case "roll":
    case "flop": {
      const down = motion === "roll" ? pose(t, 3, 32, 61, 92) : pose(t, 8, 23, 71, 89)
      tumble(stamp, down, Math.round(down * wave(t, 13)), motion === "roll")
      if (motion === "flop") float(stamp, 6, -11, t - 27, heart)
      break
    }
    case "blink": {
      const slow = pose(t, 10, 22, 36, 48) + pose(t, 55, 63, 72, 85)
      sit(stamp, { sway, nod: slow, eyes: slow > 0.75 ? "closed" : slow > 0.2 ? "sleepy" : "open" })
      float(stamp, 7, -11, t - 20, heart)
      float(stamp, -6, -11, t - 58, heart)
      break
    }
  }
  return { sprite: pixels.join(""), travel: travel || 0 }
}
