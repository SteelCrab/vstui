import { chew, lie, roll, sit, stand } from "./puppy-art"
import { mascotFrames, spriteGrid, type Stamp } from "./pixel-mascot"
import { arc, bubble, ease, float, glint, heart, note, pose, scatter, sleep, wave, wings } from "./mascot-motion"

export const puppyMotions = [
  "wag", "walk", "sniff", "tilt", "fetch",
  "pant", "paw", "beg", "chew", "lick",
  "listen", "hop", "run", "shake", "scratch",
  "spin", "dance", "bark", "howl", "dig",
  "peek", "belly", "yawn", "nap", "bow",
] as const
export type PuppyMotion = typeof puppyMotions[number]

const ball = [" rr ", "rvpr", "rprr", " rr "]

function trip(stamp: Stamp, motion: "walk" | "run" | "fetch", t: number, flipped: boolean) {
  const running = motion !== "walk"
  const leg = Math.min(t, mascotFrames - t)
  const turn = pose(leg, 6, 16, 39, 48)
  const tuck = pose(t, 38, 45, 51, 60) + (motion === "run" ? pose(t, 0, 5, 9, 18) : pose(t, 78, 87, 90, 95))
  const distance = ease(leg, 14, 42)
  const pace = pose(leg, 12, 20, 36, 44)
  const gait = (t >= 48 ? 1 - distance : distance) * (running ? 4 : 3)
  const wag = pose(t, 2, 12, 84, 94) * wave(t, running ? 11 : 20)
  const fetch = motion === "fetch"
  const leap = Math.round(1.6 * Math.max(0, -Math.cos(gait * 2 * Math.PI)) * pace)
  stand(stamp, { turn, tuck, wag, gait, pace, leap: running ? leap : undefined, pant: !fetch && pace > 0.3 })
  if (fetch) {
    if (t >= 14 && t < 39) {
      // Toss from the rim, catch at muzzle height, then carry it home.
      const flight = (t - 14) / 25
      stamp(6 - 16 * flight, 1 - 6 * flight - 14 * arc(t, 14, 39), ball)
    } else if (t >= 39 && t < 81) {
      stamp(-2 - 9 * turn, -6 + turn - leap, ball)
    } else if (t >= 81 && t <= 92) {
      // The dog turns back to face us while the ball keeps rolling right.
      const x = 6 + (t - 81) / 6
      stamp(flipped ? -x - 3 : x, -5 + 6 * ((t - 81) / 11) ** 2, ball)
    }
  } else if (running && pace > 0.7) scatter(stamp, 7, -1, t % 12, "t")
  return distance * (motion === "walk" ? -0.64 : motion === "run" ? 0.95 : -0.95)
}

function spin(t: number) {
  return (ease(t, 3, 44) + ease(t, 51, 92)) % 1
}

/** All paths begin and end sitting at the center of the composer. Travel is
 * expressed as a fraction of the available space on each side, never in cells. */
export function puppyFrame(motion: PuppyMotion, frame: number) {
  const t = frame % mascotFrames
  const flipped = motion === "run" ? t >= 6 && t < 48
    : motion === "walk" || motion === "fetch" ? t >= 48 && t < 90
    : motion === "spin" && spin(t) >= 0.5
  const { stamp, pixels } = spriteGrid({ flip: flipped })
  const strength = pose(t, 2, 14, 81, 94)
  const sway = wave(t, 48) * strength
  const wag = wave(t, 22) * strength * 0.42
  const blink = (t >= 17 && t < 20) || (t >= 74 && t < 76)
  const base = { drop: 0.65 * sway, wag, eyes: blink ? "closed" : "open" } as const
  let travel = 0

  switch (motion) {
    case "wag": {
      const wag = wave(t, 12) * strength
      sit(stamp, { ...base, wag, lean: -sway, tilt: -0.65 * sway, mouth: strength > 0.5 ? "tongue" : "smile" })
      break
    }
    case "walk":
    case "run":
    case "fetch":
      travel = trip(stamp, motion, t, flipped)
      break
    case "sniff": {
      const sniff = pose(t, 17, 27, 67, 77)
      const step = pose(t, 22, 39, 56, 73)
      travel = -0.14 * step
      stand(stamp, { wag, turn: pose(t, 3, 15, 80, 92), sniff: (0.72 + 0.28 * wave(t, 13)) * sniff,
        gait: step, pace: 0.55 * (arc(t, 22, 39) + arc(t, 56, 73)),
        eyes: sniff > 0.6 && wave(t, 13) > 0 ? "closed" : "open" })
      if (sniff > 0.6) {
        const pulse = (t - 23) % 14
        if (pulse > 0 && pulse < 9) stamp(-11 + pulse / 6, -1 - pulse / 4, ["j"])
      }
      break
    }
    case "tilt": {
      const drift = Math.cos((t - 12) * Math.PI / 35)
      sit(stamp, { ...base, lean: drift * strength, tilt: 1.6 * drift * strength, drop: strength })
      if (t >= 8 && t < 86) {
        const flap = Math.abs(2 - t % 4)
        const wing = t < 10 || t >= 84 ? ["j"] : wings[flap]!
        stamp(-1 + 9 * drift, -16 + drift ** 2 * 7 + wave(t, 13), wing)
      }
      break
    }
    case "pant": {
      const breath = wave(t, 15)
      sit(stamp, { ...base, drop: strength * (0.6 - 0.7 * breath),
        mouth: strength < 0.25 ? "smile" : breath > 0 ? "pant" : "tongue",
        eyes: t >= 30 && t <= 63 ? "happy" : base.eyes })
      break
    }
    case "paw": {
      const wavePaw = pose(t, 8, 22, 67, 82)
      sit(stamp, { ...base, lean: wavePaw, tilt: 0.65 * wavePaw,
        left: { lift: wavePaw * (4 + wave(t, 18)), reach: wavePaw * (4 + wave(t + 4, 18)) },
        mouth: wavePaw > 0.4 ? "tongue" : "smile" })
      float(stamp, -7, -11, t - 25, heart)
      float(stamp, -7, -11, t - 51, heart)
      break
    }
    case "beg": {
      const lift = pose(t, 6, 20, 77, 90) * (4 + wave(t, 19))
      const paw = { lift, reach: Math.min(lift, 2) }
      sit(stamp, { ...base, left: paw, right: paw, drop: strength - lift / 3,
        eyes: lift > 3.5 ? "happy" : base.eyes, mouth: lift > 1 ? "tongue" : "smile" })
      break
    }
    case "chew": {
      const bite = pose(t, 9, 22, 72, 86)
      const jaw = wave(t, 12) * bite
      sit(stamp, { ...base, drop: bite + jaw * 0.75, lean: sway, eyes: jaw > 0.4 ? "happy" : base.eyes })
      if (bite) chew(stamp, 1 - 6 * bite + jaw, sway * 0.62)
      break
    }
    case "lick": {
      const age = (t - 10) % 22
      const lick = t < 76 ? pose(age, 0, 5, 10, 15) : 0
      sit(stamp, { ...base, eyes: lick > 0.5 ? "happy" : base.eyes })
      if (lick) {
        const tip = 1.5 * Math.sin((age - 7) * Math.PI / 12)
        const y = -4 + Math.round(base.drop)
        stamp(0, y - 1, ["p", "p"])
        stamp(tip * lick, y - 2 * lick, ["pp", "pp"])
      }
      break
    }
    case "listen": {
      const left = pose(t, 6, 13, 30, 38)
      const right = pose(t, 44, 51, 72, 82)
      sit(stamp, { ...base, lean: right - left, tilt: 0.7 * (right - left),
        rightEar: Math.round(2 * left), leftEar: Math.round(2 * right) })
      float(stamp, -8, -10, t - 5, note)
      float(stamp, 8, -10, t - 43, note)
      break
    }
    case "hop": {
      const spring = arc(t, 19, 35) + arc(t, 54, 72)
      const squat = arc(t, 7, 19) + arc(t, 35, 45) + arc(t, 46, 54) + arc(t, 72, 85)
      const airborne: Stamp = (x, y, art, slope) => stamp(x, y - 4 * spring, art, slope)
      sit(airborne, { ...base, drop: 2 * squat, spread: spring,
        eyes: spring > 0.2 ? "happy" : base.eyes, mouth: spring ? "tongue" : "smile",
        leftEar: Math.round(2 * squat), rightEar: Math.round(2 * squat) })
      const age = t < 43 ? t - 7 : t - 43
      if (age >= 0 && age < 18) stamp(-10 + age / 6, -17 + age / 8, bubble)
      if (age >= 18 && age < 24) stamp(-7, -17, glint)
      break
    }
    case "shake": {
      const shake = pose(t, 9, 17, 34, 42) + pose(t, 49, 57, 70, 80)
      const turn = wave(t, 8) * shake
      sit(stamp, { ...base, lean: 1.6 * turn, tilt: -1.2 * turn, eyes: shake > 0.4 ? "closed" : base.eyes,
        leftEar: Math.round(shake - turn), rightEar: Math.round(shake + turn) })
      if (shake > 0.4) scatter(stamp, t % 16 < 8 ? -7 : 7, -9, t % 8, "j")
      break
    }
    case "scratch": {
      const raise = pose(t, 7, 22, 68, 83)
      const kick = wave(t, 9) * raise
      sit(stamp, { ...base, lean: -raise, tilt: 0.8 * raise, drop: raise + kick * 0.7,
        right: { lift: 5 * raise + kick, reach: 4 * raise },
        eyes: raise > 0.5 ? "closed" : base.eyes, rightEar: Math.round(raise + kick) })
      break
    }
    case "spin": {
      const angle = spin(t) * Math.PI * 2
      const away = Math.max(0, -Math.cos(angle))
      const turn = Math.min(1, 1 - Math.cos(angle) + 0.65 * Math.abs(Math.sin(angle)))
      const tuck = pose(t, 35, 41, 44, 50) + pose(t, 83, 89, 92, 95)
      stand(stamp, { turn, away, wag, tuck,
        gait: angle / Math.PI, pace: turn * 0.6 })
      travel = -0.12 * Math.sin(angle)
      break
    }
    case "dance": {
      const step = wave(t, 24) * strength
      const lift = strength * 2.5
      sit(stamp, { ...base, lean: step, tilt: -0.8 * step,
        left: { lift: lift + step * 2.5, reach: strength * 2 }, right: { lift: lift - step * 2.5, reach: strength * 2 },
        eyes: strength > 0.5 ? "happy" : base.eyes, mouth: strength > 0.3 ? "tongue" : "smile" })
      float(stamp, -8, -9, t - 11, note)
      float(stamp, 8, -11, t - 35, note)
      float(stamp, -8, -9, t - 59, note)
      travel = step * 0.075
      break
    }
    case "bark": {
      const bark = arc(t, 14, 23) + arc(t, 29, 38) + arc(t, 62, 75)
      const ear = Math.round(2 * bark)
      sit(stamp, { ...base, leftEar: ear, rightEar: ear, drop: -1.5 * bark,
        mouth: bark > 0.45 ? "open" : "smile", eyes: bark > 0.8 ? "happy" : base.eyes })
      if (bark > 0.3) {
        const x = Math.round(6 + 2 * bark)
        stamp(x, -9, [" y", "y ", "  ", "y ", " y"])
        stamp(-x - 2, -9, ["y ", " y", "  ", " y", "y "])
      }
      break
    }
    case "howl": {
      const howl = pose(t, 17, 30, 66, 79) * (0.93 + 0.07 * wave(t, 20))
      stand(stamp, { turn: pose(t, 3, 16, 80, 93), wag, howl })
      float(stamp, -8, -11, t - 28, note)
      float(stamp, -6, -11, t - 47, note)
      break
    }
    case "dig": {
      const lower = pose(t, 13, 24, 70, 80)
      const dig = 2 * Math.PI * t / 9
      stand(stamp, { turn: pose(t, 4, 16, 79, 92), wag, bow: lower * (0.52 + 0.13 * Math.sin(dig)),
        dig: lower > 0.5 ? dig : undefined })
      if (lower > 0.5) scatter(stamp, -7, -1, t % 9, "d")
      break
    }
    case "peek": {
      const dip = pose(t, 7, 24, 68, 88)
      const look = pose(t, 28, 37, 58, 67)
      const lean = look * 1.5 * wave(t, 26)
      sit(stamp, { ...base, sink: dip * 11 - look * 6, tuck: dip, lean,
        leftEar: lean < -0.5 ? 1 : 0, rightEar: lean > 0.5 ? 1 : 0 })
      break
    }
    case "belly": {
      const progress = pose(t, 6, 31, 65, 90)
      const kick = Math.round(pose(t, 28, 36, 60, 68) * wave(t, 11))
      roll(stamp, progress, kick, wag, progress > 0.15 && (progress < 1 || kick < 0) ? "happy" : base.eyes)
      break
    }
    case "yawn": {
      const yawn = pose(t, 17, 36, 51, 68)
      const nod = pose(t, 11, 25, 68, 89)
      sit(stamp, { ...base, drop: nod * 2 - yawn * 3, tilt: nod * 0.42,
        eyes: nod > 0.46 ? "closed" : nod > 0.18 ? "sleepy" : base.eyes,
        mouth: yawn > 0.45 ? "open" : yawn > 0.12 ? "tongue" : "smile" })
      break
    }
    case "nap": {
      const down = pose(t, 2, 22, 74, 94)
      const lid = Math.round(3 * pose(t, 20, 32, 66, 76))
      lie(stamp, down, lid, Math.round(0.5 + 0.5 * wave(t - 7, 32)), t === 52 || t === 53)
      float(stamp, -4, -12, t - 29, sleep)
      float(stamp, -2, -12, t - 49, sleep)
      break
    }
    case "bow": {
      const bow = pose(t, 15, 33, 62, 80) - 0.25 * arc(t, 35, 49)
      stand(stamp, { wag: strength * wave(t, 14), turn: pose(t, 3, 15, 81, 93), bow })
      break
    }
  }
  return { sprite: pixels.join(""), travel: travel || 0 }
}
