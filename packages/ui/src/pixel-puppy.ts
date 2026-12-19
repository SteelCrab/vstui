import { mascotFrames, mascotRows, mascotWidth, spriteGrid } from "./pixel-mascot"

export const puppyMotions = [
  "wag", "tilt", "pant", "bark", "listen",
  "paw", "beg", "shake", "peek", "lick",
  "hop", "dance", "spin", "fetch", "chew",
  "walk", "run", "sniff", "bow", "dig",
  "howl", "scratch", "belly", "nap", "yawn",
] as const
export type PuppyMotion = typeof puppyMotions[number]

type Stamp = ReturnType<typeof spriteGrid>["stamp"]

function mirror(rows: string[]) {
  return rows.map(row => [...row].reverse().join(""))
}

function paired(left: string[]) {
  return left.map(row => row + [...row].slice(0, -1).reverse().join(""))
}

const forehead = [
  "           uu",
  "       uuuuhi",
  "     uughhiii",
  "    uighihhhh",
  "   uigghhhhhh",
]
const face = paired([
  ...forehead,
  "  uihggggghhg",
  " uihgdgddghhh",
  " uhggdhihhghi",
  "uwhhgdahghhiw",
  " ihhgaddhiwww",
  "uiihhdgiiwwvv",
  " uwiihhiwwvvv",
  "uiwwiiwwwwvvv",
  " uiwwwvvvvwvv",
  "  uiwwvvviwww",
  "  uitwwwwwwwi",
  "    itwwwwwww",
  "       iittii",
])
const nape = paired([
  ...forehead,
  "  uihggghhhih",
  " uihghhihhhhh",
  " uhggghhhgghh",
  "uwhihhhghhhgh",
  " ihihihgghghh",
  "uiiihhhhihhhh",
  " uwhiihhhhghh",
  "uiwiiihhiihih",
  " uiiihihihhih",
  "  uiihhihihhi",
  "  uitihhiihih",
  "    ithhihhhi",
  "       iihhii",
])
const ears = [
  [
    "   uu   ",
    "  uiwu  ",
    "  uwihu ",
    " uwiiehi",
    " uiieegh",
    " uihedgh",
    "uihhddhh",
    "uighghhi",
    " hihhhgg",
  ],
  [
    " uu     ",
    " uiwu   ",
    " uwiwu  ",
    "uiweitwu",
    "uiieedih",
    "uihedggh",
    "uihhhdhh",
    " uighhhi",
    " hihhhgg",
  ],
  [
    "        ",
    "        ",
    "   uuu  ",
    " uuhiwu ",
    "uiwwwiih",
    "uihieegh",
    "uigdedhh",
    "uhihghhi",
    " hihhhgg",
  ],
]
const rightEars = ears.map(mirror)
const eyeShapes = {
  open: [[" nkn", "kvkk", "nkkk"], ["nkn ", "kvkk", "kkkn"]],
  happy: [[" nnn", "n  n"], ["nnn ", "n  n"]],
  closed: [["n  n", " nnn"], ["n  n", "nnn "]],
} as const
const mouths = {
  smile: ["    k    ", " n  n  n ", "  uu uu  "],
  tongue: ["n   k   n", " nk#k#kn ", "  #ppp#  ", "   #p#   "],
  pant: ["n   k   n", " nk#k#kn ", "  #ppp#  ", "  #prp#  ", "   pp#   "],
  open: ["   kn    ", "  nkkkn  ", " n#kkk#  ", "  #rpp#  ", "   #p#   "],
}
const tail = [
  "      uuuu    ",
  "    uuihiiu   ",
  "   uiiwwiiuu  ",
  "  uiwwwiihwiu ",
  " uiwwhhgddhiuu",
  " uwwhgddghhiwu",
  "uiwhgdugihhiwu",
  "uhhhgu uwiihiu",
  "uiggu  iwwiiwu",
  "uihhuwwvwiihiu",
  " uiiwwwwwihhtu",
  " ugihwwiihhtu ",
  "  uhhiihgttu  ",
  "   uittttuu   ",
  "     uuuu     ",
]
const chest = paired([
  "    uiiwwwww",
  "   uiiwwwwww",
  "  uiwwwvvwvv",
  " uiiwvvvwvvv",
  "uhwwvivvvvvv",
  " uiwwwvvivvv",
  "uighwivvvvwv",
  "uhghiwvwvwwv",
  "uhhhiwwviwvw",
  " ughhiwiwwvw",
  " ughhhitiwwi",
  "  udghttitit",
  "   uaahtdtdt",
  "      uauuuu",
])
const paw = [" uiwiu ", "uwwvwwu", "uwvwvwu", " uititu", "  uuuu "]
const rightPaw = mirror(paw)
const pads = [
  "  uuu  ",
  " uwiwu ",
  "uwewewu",
  "uiwpwiu",
  "uwpepwu",
  "uiipiiu",
  " uiiiu ",
  "  uuu  ",
]

type Expression = {
  x?: number
  drop?: number
  tilt?: number
  leftEar?: number
  rightEar?: number
  eyes?: keyof typeof eyeShapes
  mouth?: keyof typeof mouths
  back?: boolean
}

function head(stamp: Stamp, expression: Expression) {
  const { x: lean = 0, drop = 0, tilt = 0, leftEar = 0, rightEar = 0 } = expression
  const x = lean * 2
  const top = -27 + 2 * drop
  stamp(x - 12, top + 2, expression.back ? nape : face, tilt)
  stamp(x - 10, top, ears[leftEar]!, tilt)
  stamp(x + 3, top, rightEars[rightEar]!, tilt)
  if (expression.back) return
  const [left, right] = eyeShapes[expression.eyes ?? "open"]
  stamp(x - 8, top + 10, left, tilt)
  stamp(x + 4, top + 10, right, tilt)
  stamp(x - 2, top + 13, ["nkkk", "kkkk", " kk "], tilt)
  stamp(x - 4, top + 15, mouths[expression.mouth ?? "smile"], tilt)
}

function sitting(stamp: Stamp, wag: number, expression: Expression, left = 0, right = 0) {
  stamp(5 + Math.min(2, wag), -18 + wag, tail, (wag - 1.5) * 0.18)
  stamp(-11, -13, chest)
  head(stamp, expression)
  for (const side of [-1, 1]) {
    const lift = side < 0 ? left : right
    const x = side < 0 ? -7 : 1
    if (!lift) {
      stamp(x, -4, side < 0 ? paw : rightPaw)
      continue
    }
    const at = x + (lift >= 5 ? 1 : 2) * side
    for (let y = -lift * 2; y < -4; y++) {
      const elbow = Math.min(2, y + lift * 2, -y - 4)
      stamp(at + side * elbow, y, [side < 0 ? "ughiwiu" : "uiwihgu"])
    }
    stamp(at, -6 - lift * 2, pads)
  }
}

const sideBody = [
  "    uuihihuhuuuuuuuu    ",
  "  uuiiwiihhhhgghgghhuu  ",
  " uihwwhihhhhghhhggggghu ",
  "uiwwihihhhihhhhhhhihggdu",
  "uihwiihihhhhhhhhhiihhghu",
  "uiiwiiihiihihhhghhhhhghu",
  "uiiwiwwiwihiiihiiihhihhu",
  "uiiwwvwwiiihhiiiiihihgdu",
  "uiwwwiwwiiihiiiiiiihhhtu",
  "uiwwvvwiwiitihhtiiiihdu ",
  " uiwvwwwtiwiithtihihgtu ",
  " uiiwwviitiiitthhtggdu  ",
  "  utiiwwititttddtgtau   ",
  "    uttuuuttduuuuuuu    ",
]
const ruff = [
  "  iiwwiiwiihhii  ",
  " uiwwvvwiiwwwihi ",
  " uwwvvvwwwiwwiih ",
  "uiwwvvvwvwwihwhh ",
  " uiwvvvvwvwwiihih",
  "uiwwvvwviwwvwhii ",
  " uiwwvvwwwvwwiht ",
  " uiwivvvwvwiwiht ",
  "  uiwvwvwiwiiit  ",
  "   uiwiwwiwtiu   ",
  "     uitwitau    ",
  "       utuu      ",
]
const profile = [
  "               uu     ",
  "              uiwu    ",
  "         uu  uiwiu    ",
  "        uihwuuiwieiu  ",
  "        uiihiiwiheiu  ",
  "      uuhiihhgddhiihu ",
  "     uiihhhgghagggghu ",
  "    uiihhgghhhhghhhiiu",
  "    uihhghhggghhhhiihu",
  "   uihhigggdddhhiiiwii",
  "   uiihihddddghhiiwiwi",
  "  uihhiighgiihhiwwiivw",
  " uiwiiiiiiiiwwwwiivvww",
  "nniwwwwwwwwwvvwiwwvvwi",
  "kkkwwwwvwwvvwvwwivwwwi",
  "kkkwiwiwwiwwwwvvwiiwih",
  " unhttiwiihtwwwwiwiiii",
  "  uuaaiiiwwwvvvwwiihhi",
  "    uiwwwwwvvvvwwiihhi",
  "     uttiwwwvwwiihiit ",
]
const plume = [
  "     uuu uuu     ",
  "   uuivwuiiiu    ",
  "  uiwiwwwwwiiuu  ",
  " uihiwiiihiwwiiu ",
  "uiwiihhtthhhwwiu ",
  "uiihtgdaaiihhhiiu",
  "uitgaauuiwihighiu",
  "uitgu  uiwwhiwiuu",
  " utu   uwvwwwwiu ",
  "  u   uiwwwvwiuu ",
  "       uiwvwwiu  ",
  "       uwwiwiu   ",
  "       uiwiih    ",
  "        uiiih    ",
]
const foot = ["  uiii ", " uwiwtu", "uwwvwtu", "uwwiitu", " uuuuu "]
const flatFoot = foot.slice(1)
const farFoot = ["  udttu", " udtttu", "udtttau", " uuuuu "]
const raised = [
  "            uu       ",
  "          uuiuu uu   ",
  "         uihhhuuiwu  ",
  "       uuhghhhiitwiu ",
  "  nkkiihhggghgihteiu ",
  "  kkkiiiihhgggghdeiu ",
  "  nkiwwiihgddghhihhwu",
  "   uiwwwiihhhddghiihu",
  "    nnnwiiihgdddghihu",
  "    u#knwinnihihhihii",
  "   uin#knwwinnnghiwiu",
  "  uiwiuuiwwiihihhiwii",
  "   uiwwwwwwwihhiwiwwi",
  "  uwiwwvvwwwiwwiwwiwi",
  "  uiwwvvvwwiiwiwwiwwi",
  " uwiwwvwvvwwwiwivwwii",
  "  uwiwvvwwwwiwiwwiwhi",
  " uwiwwwwvvwwwiwiihii ",
  " uiiwwivwwwiwwihith  ",
  "  uiiwviwiiwiwiitu   ",
  "   utiwwiwiwitiiu    ",
]
const tongue = ["      n", "   n## ", "nn#ppp ", "  #pp# ", "   pp  "]
const ball = ["  ####  ", " #rmrr# ", "#rvvmrr#", "#rmrrrr#", "#rrrrrr#", "#rrrrrr#", " #rrrr# ", "  ####  "]

function leg(stamp: Stamp, x: number, floor: number, reach: number, lift: number, far = false) {
  for (let y = 0; y <= 4; y++) {
    stamp(x + Math.round(reach * y / 4), floor - 8 + y - lift, [far ? " udttu" : " uiihu"])
  }
  stamp(x + reach, floor - (far ? 3 : 4) - lift, far ? farFoot : foot)
}

function standing(stamp: Stamp, motion: PuppyMotion, t: number, wag: number) {
  const step = t % 8
  const walk = motion === "walk" || motion === "fetch"
  const run = motion === "run"
  const dig = motion === "dig"
  const bow = motion === "bow" ? Math.round(2 - 2 * Math.cos(t * Math.PI / 16)) : 0
  const sniff = motion === "sniff" ? [1, 2, 3, 3, 2, 3, 3, 2][step]! : 0
  const bounce = run ? [0, 1, 2, 2, 1, 0, 0, 0][step]! : walk && step % 4 === 2 ? 1 : 0
  const stride = run ? [2, -1, -4, -5, -3, 1, 3, 4][step]! : walk ? Math.round((2 - Math.abs(step - 4)) * 1.5) : 0
  const floor = run ? -bounce : 0
  if (walk || run) {
    leg(stamp, 8, floor - 1, stride, step > 4 ? 1 : 0, true)
    leg(stamp, -8, floor - 1, -stride, step > 0 && step < 4 ? 1 : 0, true)
  }
  stamp(-6, -18 - bounce, sideBody, -bow / 6)
  stamp(3, -26 + Math.max(-1, wag - 2 - bounce), plume)
  leg(stamp, 9, floor, -stride, walk && step > 0 && step < 4 ? 1 : 0)
  leg(stamp, -9, floor, stride - bow, walk && step > 4 ? 1 : 0)
  stamp(-13, -15 - bounce + Math.min(bow, 2), ruff)
  if (motion === "howl" && t >= 6 && t < 25) {
    stamp(-17, -27, raised)
    if (step < 4) stamp(-13, -18, ["#kn", "p#kn", "wp#u"])
    return
  }
  const drop = dig ? [1, 2, 3, 2][step % 4]! : Math.min(3, bow + sniff)
  const lift = motion === "howl" ? Math.max(0, Math.min(t - 2, 28 - t)) : 0
  const y = -25 - bounce + drop - Math.round(lift / 3)
  const x = sniff && t % 16 < 8 ? -18 : -19
  const tilt = lift / 2 - drop / 4
  stamp(x, y, profile, tilt)
  stamp(x + 7, y + 10, bow > 2 || sniff === 3 ? ["    n", " nnn "] : [" nkn", "kvkk", "nkkk", " nng"], tilt)
  if (motion === "fetch") stamp(x, y + 15, ball)
  else stamp(x + 3, y + 15, walk || run ? tongue : ["      n", "   uun ", "nnn    "], tilt)
  if (bow > 1) stamp(-11 - bow, -3, flatFoot)
  if (dig) {
    const reach = [-4, -6, -3, 0][step % 4]!
    stamp(-17 - reach, -3, farFoot)
    stamp(-11 + reach, -3 - (step % 4 === 0 ? 1 : 0), flatFoot)
  }
}

const restingCoat = [
  "                 uuuuuu       ",
  "             uuuuiiuuuiiuu    ",
  "          uuuhiwihhiihiiiwu   ",
  "        uuihhiihhiihhhihhiiu  ",
  "     uuuhhiiihhhiiihhhhhhhiiu ",
  "    uhhiiwiihhhihhhhhhhhhhiiu ",
  "   uihhiihihihhhggggggghhihiwu",
  "  uihhiiihhhhhiihhhigggghihiiu",
  " uihihhihhiihhhihhhhhgghhhiiu ",
  "uhihhhhiiihhihhhhhhihggghhiiu ",
  "uiiihhhihihhhihhhhhhhggghgggu ",
  "uiwiihhihihhihihhggghhhhggghu ",
  "uiwwiiihiiihhhhhgdgghhiihhggu ",
  "uiiwwwiiiiihhihigggghiiihhggu ",
  "uiwwwvwiwihttthhhhihiiihhgdu  ",
  "uiwwvwvwwihtgghihiiiiiihhgdu  ",
  "uiwvvwwwihtigggihihiiihggdau  ",
  "uwwwvvwiihtdhghttiihhhgdauu   ",
  "uiwwwwiithgdhittdhhddauuu     ",
  " utiiiittddgdtddauauuu        ",
  "   utttatahhgttuu             ",
]
const restingLeg = ["uihhitu", "uiihitiu", "uiiwwiu", " uttiwu", "   uuu "]
const restingChest = [
  "  hihiiiihi    ",
  " ihiiwiwiihi   ",
  "hiwiwiwivwiih  ",
  "iwwwviwwwvwiih ",
  "ivwviwwvwwiwiht",
  "wvvwwivwvwiwiti",
  "wvvvvwwwvwwiith",
  "wiwwwvwvwwitht ",
  "iwvwwvwwiwtti  ",
  " iwiwwiwitutu  ",
  "  itiittuu     ",
]
const restingHead = [
  "     uu             ",
  "    uiwu uuuuu      ",
  "    uwiuuwwiwiiii   ",
  "   uwiiteahhhihii   ",
  "   uwiheagghhihihi  ",
  "  uiiwihhhggghghhi  ",
  " uiiihhhiiihhgddgii ",
  " uiihhhhhhgggadghhi ",
  "uihiihhhgdaddghiwiwi",
  "uiihihgdaddgihiwiwww",
  "uiihhihtghhiwiwwwvvv",
  " uihhiwihiwwwwwwvvww",
  " uihtiwwiiwwvwvvwwiw",
  " uagiiwwwwvvvwwvwwiw",
  " unhiwwwwwviwwvwvwii",
  " uiwwwwwiiwiiiwwwwvw",
  "  nkkniwiiitnhtwwwwv",
  " unkkkiittanuiwwvwiw",
  "  ukkkknaauiiwwwwvww",
  "   unknuuuiwwvwiiwiw",
  "        utiiiwiittti",
  "          uuttiittui",
]
const foldedPaws = [
  "  uiiiwwiu     ",
  " uiwwvvvwiu    ",
  "uiwwvwwvwiitu  ",
  "uiwtwwtwitiiiut",
  " utttttttiiuitu",
  "   uuuuuu  uu  ",
]
const sleepyEyes = [
  ["   nn", " nkkk", "kvkk ", "nkkg"],
  ["    n", "  kkn", " kkkg", " nng "],
  ["    n", "  nku", "nkkd "],
  ["    n", " nnn ", "nn   "],
]

function resting(stamp: Stamp, t: number) {
  const breath = t >= 6 && t < 20 ? 0 : 1
  stamp(10, 2 + breath, restingCoat)
  stamp(12, 15 + breath, restingChest)
  stamp(19, 23, restingLeg)
  stamp(6, 22, foldedPaws)
  stamp(1, 5, restingHead)
  const lid = [0, 0, 1, 2, 3, 3, 3, 3, 3, 3, 3, 3, 3, 2, 1, 0][Math.floor(t / 2)]!
  stamp(7, 13, sleepyEyes[lid]!)
  if (lid >= 2) stamp(2, 18, ["unt"])
  if (t === 14 || t === 15) stamp(5, 4, [" uu", "uiwu", "uiiiu"])
}

const biscuit = [
  "  uuu           uuu  ",
  " ugihu         uhigu ",
  "ughgguuuuuuuuuuugghgu",
  " udhhhhhghhhhghhhhdu ",
  "uggdddddddddddddddggu",
  " ugdduuuuuuuuuuudggu ",
  "  uuu           uuu  ",
]
const belly = [
  "    uuuuuuuuuuuuuuuuuu  ",
  "  uuiwwwwwvvvvvvvvvwwiu ",
  " uiwwwvvvvvwvvvvvvvvwwiu",
  "uiwwvvvviwvvvwvvwwvvwwiu",
  "uiwwwwwwvvvvvvvvvvwwiwhu",
  "uiiwvvvwwwwvvvwwwwwiiihu",
  " uhhiiwwwvwwwwwwwiiihhgu",
  " uhgghiiiiiiiiiiiihhhgu ",
  "  ughhhhggghghhhhhhggdu ",
  "   uddgdgddddggddgdduu  ",
  "     uuuuuuuuuuuuuuu    ",
]

function onBack(stamp: Stamp, step: number, calm: number) {
  stamp(7, -17 + calm, tail)
  stamp(-5, -11, belly)
  stamp(5, -14 - step, [" uhiwu", " uiwiwu", " uwwiiu", " uiwwiu", " uititu"])
  stamp(5, -19 - step, pads)
  stamp(12, -16 + step, pads)
  const inverted: Stamp = (x, y, art) => stamp(x - 5, -26 - y - art.length, [...art].reverse())
  head(inverted, { mouth: "tongue", eyes: step < 0 ? "happy" : "open" })
}

/** Reduce four dots to one text pixel, keeping fine eyelids and the gap above the nose. */
function cellInk(a: string, b: string, c: string, d: string): string {
  if (a === b && a === c && a === d) return a
  const block = a + b + c + d
  const dark = block.replace(/[^nk#]/g, "")
  if (dark.length >= 3 || dark === "nn") return dark.includes("k") ? "k" : dark[0]!
  if (block.includes("p")) return "p"
  if (block.includes(" ") && block.includes("u")) return "u"
  if (dark) return block.replace(/[nk#]/g, "")[0]!
  if (a === b || a === c || a === d) return a
  return b === c || b === d ? b : d
}

function cellSprite(pixels: string[]) {
  const width = mascotWidth * 2
  let sprite = ""
  for (let y = 0; y < mascotRows * 4; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const i = y * width + x
      sprite += cellInk(pixels[i]!, pixels[i + 1]!, pixels[i + width]!, pixels[i + width + 1]!)
    }
  }
  return sprite
}

const profiles: readonly PuppyMotion[] = ["run", "walk", "spin", "fetch", "sniff", "bow", "dig", "howl"]

/** Double-density artwork keeps the small face legible in a 12 by 5 cell welcome tile. */
export function puppySprite(motion: PuppyMotion, frame: number, density: 1 | 2 = 1): string {
  const t = frame % mascotFrames
  const beat = Math.floor(t / 2)
  const sway = Math.sin(t * Math.PI / 16)
  const stride = Math.sin(t * Math.PI / 4)
  const step = Math.round(stride)
  const wag = Math.round(1.5 + 1.5 * stride)
  const calm = Math.round(1 + sway)
  const flip = motion === "run" || (motion === "spin" && t >= 16 && t < 26) || (motion === "walk" && t >= 18 && t < 30)
  const jump = motion === "hop" ? Math.max(0, Math.min(2, 3 - Math.abs(t % 16 - 8))) : 0
  const side = profiles.includes(motion)
  const x = motion === "nap" ? 0 : flip ? 20 : side ? 19 : 17
  const y = motion === "nap" ? 0 : 27 - 2 * jump
  const { pixels, stamp } = spriteGrid({ x, y, flip, density: 2 })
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
      const tongue = ["", "", "   pp", "   pp", "  pp ", " pp  ", "pp   ", ""][beat % 8]!
      if (tongue) stamp(-2, -13, [tongue, tongue, " pp ", " pp "], sway)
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
        stamp(-11, -13, chest)
        head(stamp, { back: true, drop: 1 })
        stamp(-7 + step, -15, tail)
      } else if (beat >= 3 && beat <= 12) standing(stamp, motion, t, wag)
      else sitting(stamp, wag, { eyes, mouth: "tongue" })
      break
    case "walk":
      if (t % 16 < 2 || t % 16 >= 14) {
        sitting(stamp, wag, { eyes, mouth: "tongue" }, step < 0 ? 1 : 0, step > 0 ? 1 : 0)
      } else standing(stamp, motion, t, wag)
      break
    case "fetch":
    case "run":
    case "sniff":
    case "bow":
    case "dig":
    case "howl":
      standing(stamp, motion, t, wag)
      break
    case "chew":
      sitting(stamp, calm, { eyes: step > 0 ? "closed" : "open", drop: 1 + step })
      stamp(-10, -11 + 2 * step, biscuit, sway * 0.6)
      break
    case "scratch": {
      const scratch = t >= 4 && t < 26
      sitting(stamp, wag, { x: -1, eyes: scratch ? "closed" : "open", rightEar: scratch && step > 0 ? 2 : 0 })
      if (scratch) {
        stamp(8, -9, [" ughiu", "uiwhiu", "uiwhiu", "uiihhu", " ugdu "])
        stamp(8, -15 - 2 * step, pads)
      }
      break
    }
    case "belly":
      onBack(stamp, step, calm)
      break
    case "nap":
      resting(stamp, t)
      break
    case "yawn": {
      const wide = beat >= 5 && beat <= 10
      const drop = Math.round(1 + Math.cos(t * Math.PI / 16))
      sitting(stamp, calm, { eyes: beat >= 3 && beat <= 12 ? "closed" : "open", mouth: wide ? "open" : "smile", drop })
      break
    }
  }
  return density === 2 ? pixels.join("") : cellSprite(pixels)
}
