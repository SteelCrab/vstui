import { mascotFrames, mascotWidth, spriteGrid } from "./pixel-mascot"

export const catMotions = [
  "blink", "look", "ears", "meow", "yawn",
  "wave", "wash", "lick", "scratch", "tail",
  "knead", "stretch", "nap", "tilt", "hop",
  "pounce", "walk", "run", "sneak", "dance",
  "spin", "roll", "peek", "flop", "beg",
] as const
export type CatMotion = typeof catMotions[number]

const face = [
  "  #       #  ",
  "  #o#   #o#  ",
  "  #po###op#  ",
  " #ppososopp# ",
  " #sooooooos# ",
  "#ooooowooooo#",
  "#ppowwwwwopp#",
  " #wwwwwwwww# ",
  "  ##wwwww##  ",
  "    #####    ",
]
const back = [
  "  #       #  ",
  "  #o#   #o#  ",
  "  #oo###oo#  ",
  " #ooososooo# ",
  " #ooososooo# ",
  "#sooooooooos#",
  "#osoooooooso#",
  " #ooooooooo# ",
  "  #########  ",
]
const chest = ["  #####  ", " #owwwo# ", " #owwwo# ", "#sowwwos#", "#soowwos#", " ####### "]
const side = ["  #######  ", " #oososoo# ", "#ooososooo#", "#sooooooos#", " #cccccos# ", "  #######  "]
const paw = [" # ", "#w#", " # "]
const raised = [" ## ", "#ww#", "#pp#", " ## "]
const tails = [
  ["  ##  ", " #ww# ", " #oo# ", "  #s# ", "  #o# ", " #oo# ", " ###  "],
  ["    # ", "   #w#", "   #w#", "   #s#", "  #so#", " #oo# ", " ###  "],
  ["      ", "      ", "     #", "    #w#", "  ##sw#", " #oo##", " ###  "],
  ["      ", "      ", "      ", "    ##", " ###ww#", "#ooss##", " ####"],
]
const mouths = [
  [" p ", "# #", " # "],
  [" p ", "#p#", " # "],
  [" # ", "#p#", "#p#", " # "],
]
const curled = ["      ## ", " #####oo#", "#wwossoo#", " ####### "]

function catPose(motion: CatMotion, frame: number) {
  const phase = frame % mascotFrames
  const beat = Math.floor(phase / 2)
  const wave = Math.sin(phase * Math.PI / 16)
  const step = Math.round(Math.sin(phase * Math.PI / 4))
  let x = 9, y = 13
  let headX = 0, headY = -12, bodyX = 0
  let flip = false, turns = 0, away = false
  let eyes: "open" | "closed" | "happy" = beat === 13 ? "closed" : "open"
  let gaze = 0, ears = 0, mouth = 0
  let left = 0, right = 0, stride = 0
  let tail = Math.round(1 + wave)
  let curl = false
  let frontPaw: [number, number] | undefined

  switch (motion) {
    case "blink":
      eyes = [3, 4, 7, 12, 13].includes(beat) ? "closed" : "open"
      headY += eyes === "closed" ? 1 : 0
      break
    case "look":
      gaze = Math.round(wave)
      headX = gaze
      headY -= Math.abs(gaze)
      break
    case "ears":
      ears = [3, 5].includes(beat) ? -1 : [9, 11].includes(beat) ? 1 : 0
      gaze = ears
      break
    case "meow":
      if ([3, 4, 9, 10, 11].includes(beat)) {
        mouth = 1
        headY--
        eyes = "happy"
      }
      break
    case "yawn":
      if (beat >= 3 && beat <= 12) {
        eyes = "closed"
        mouth = beat >= 5 && beat <= 10 ? 2 : 1
        headY -= mouth - 1
        ears = mouth === 2 ? 2 : 0
      }
      break
    case "wave":
      if (beat >= 2 && beat <= 13) {
        const lift = Math.min(3, beat - 1, 14 - beat)
        frontPaw = [3 + lift + step, -2 - lift * 2]
        eyes = "happy"
      }
      break
    case "wash":
      if (beat >= 2 && beat < 14) {
        frontPaw = [-4 + step, -5 + step * 2]
        eyes = "closed"
        headX = -1
      }
      break
    case "lick":
      if (beat >= 2 && beat <= 13) {
        headY -= step < 0 ? 1 : 0
        mouth = step > 0 ? 1 : 0
        eyes = "closed"
        frontPaw = [0, -2 - Math.max(0, step)]
      }
      break
    case "scratch":
      if (beat >= 3 && beat < 13) {
        headX = 1
        frontPaw = [7, -8 + (phase % 4 < 2 ? 2 : 0)]
        eyes = "closed"
        ears = 1
      }
      break
    case "tail":
      tail = Math.round(1.5 + 1.5 * wave)
      curl = tail === 3
      gaze = 1
      break
    case "knead":
      eyes = "closed"
      headX = step
      headY += Math.abs(step)
      left = Math.max(0, step) * 2
      right = Math.max(0, -step) * 2
      break
    case "stretch":
      headX = -2
      bodyX = 2
      headY += Math.round(1.5 - 1.5 * Math.cos(phase * Math.PI / 16))
      eyes = headY > -11 ? "closed" : "open"
      stride = -Math.max(0, headY + 12)
      tail = Math.round(0.5 + 0.5 * wave)
      break
    case "nap":
      headX = -2
      bodyX = 2
      headY = wave > 0 ? -10 : -9
      eyes = "closed"
      ears = beat < 2 ? -1 : 0
      curl = true
      break
    case "tilt":
      headX = Math.round(2 * wave)
      headY += 1
      gaze = -Math.round(wave)
      break
    case "hop":
      y -= [0, 1, 2, 3, 3, 2, 1, 0][beat - 4] ?? 0
      if (beat >= 3 && beat <= 12) headY = -10
      if (y < 13) eyes = "happy"
      break
    case "pounce":
      x += [1, 1, 1, 1, 1, 1, 0, -2, -2, -2, -2, -1, 0, 1, 1, 1][beat]!
      headX = -1
      headY = beat < 5 || beat === 8 ? -9 : -11
      bodyX = 1
      gaze = -1
      if (beat >= 5 && beat < 8) {
        y -= 2
        stride = -3
      }
      break
    case "walk":
    case "run":
    case "sneak":
      flip = phase >= 16
      x += Math.round(2 * Math.cos(phase * Math.PI / 16))
      if (flip) x++
      bodyX = 1
      headX = -1
      gaze = -1
      stride = step
      if (motion === "sneak") {
        headY = -9
        tail = 3
        ears = -1
      } else if (motion === "run") {
        y -= phase % 4 < 2 ? 2 : 0
        headY = -10
        stride = phase % 4 < 2 ? -2 : 1
        tail = 2
      } else headY += Math.abs(step)
      break
    case "dance":
      x += step
      headX = step
      eyes = "happy"
      left = 3 + 2 * step
      right = 3 - 2 * step
      break
    case "spin":
      away = beat >= 5 && beat <= 10
      flip = beat >= 8
      headX = -Math.round(2 * Math.abs(wave))
      gaze = -Math.round(Math.abs(wave))
      break
    case "roll":
      turns = Math.floor(phase / 4) % 4
      x += Math.round(wave * 2)
      headY = -11
      eyes = "happy"
      tail = 0
      break
    case "peek":
      y += Math.round(5 + 5 * Math.cos(phase * Math.PI / 16))
      gaze = Math.round(wave)
      break
    case "flop":
      if (beat >= 3 && beat < 13) {
        turns = 1
        tail = 0
        eyes = "closed"
        left = Math.max(0, step)
        right = Math.max(0, -step)
      } else headY += 1
      break
    case "beg":
      eyes = "happy"
      headY = -13 + Math.round(1 + wave)
      left = right = 2 + step
      break
  }

  return {
    x, y, flip, turns, bodyX, tail, curl, left, right, stride, frontPaw,
    headX, headY, away, eyes, gaze, ears, mouth, tilt: motion === "tilt" ? wave : 0,
  }
}

export function catSprite(motion: CatMotion, frame: number): string {
  const {
    x, y, flip, turns, bodyX, tail, curl, left, right, stride, frontPaw,
    headX, headY, away, eyes, gaze, ears, mouth, tilt,
  } = catPose(motion, frame)
  const { pixels, stamp } = spriteGrid({ x, y, flip, turns, headX })
  if (!curl && !turns && !away) {
    const tailX = Math.min(3, (flip ? x : mascotWidth - 1 - x) - 6)
    stamp(tailX, -6, tails[tail]!)
  }
  stamp(bodyX - (bodyX ? 5 : 4), -5, bodyX ? side : chest)
  stamp(headX - 6, headY, away ? back : face, tilt)
  if (ears) {
    if (ears < 0 || ears === 2) stamp(headX - 6, headY, ["  .", " ##..", "#po##", " #oo"])
    if (ears > 0) stamp(headX + 1, headY, ["   .", " ..##", " ##op#", "  oo#"])
  }
  if (!away) {
    for (const eye of [-3, 3]) {
      const at = headX + eye + gaze
      if (eyes === "open") stamp(at, headY + 5, ["#", "#"], tilt)
      else stamp(at - 1, headY + 5, eyes === "happy" ? [" # ", "# #"] : ["   ", " ##"], tilt)
    }
    stamp(headX - 1, headY + 6, mouths[mouth]!, tilt)
  }
  if (away) stamp(-1, -5, [" # ", "#w#", "#o#", "#s#", "#o#"])
  else if (curl) stamp(-2, -3, curled)
  else {
    const pawY = motion === "peek" ? 11 - y : -2
    const spread = motion === "dance" ? 3 : motion === "beg" ? 0 : 1
    if (!frontPaw || frontPaw[0] >= 0) stamp(-3 + stride - (left > 1 ? spread : 0), pawY - left, paw)
    if (!frontPaw || frontPaw[0] <= 0) stamp(1 - stride + (right > 1 ? spread : 0), pawY - right, paw)
  }
  if (frontPaw) {
    const [px, py] = frontPaw
    if (Math.abs(px) >= 5) {
      for (let i = py + 2; i <= -2; i++) {
        stamp(px - Math.sign(px) * Math.floor((i - py) / 3) - 1, i, ["#o#"])
      }
    }
    stamp(px - 1, py - 1, raised)
  }
  return pixels.join("")
}
