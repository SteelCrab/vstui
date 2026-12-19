import { spriteGrid } from "./pixel-mascot"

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
  sleepy: [["nn  ", " nnn"], ["  nn", "nnn "]],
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

// The snout moves toward the nearer cheek before the dog turns into profile.
const quarter = [
  "                uu      ",
  "     uu        uiwu     ",
  "    uiwu  uuu uwiihu    ",
  "    uwiuuhihhiuieehhu   ",
  "   uihihhhihhhwiedhhi   ",
  "  uihhihghhhghhddhhiu   ",
  "  uhhgghhhhhhhggghiihu  ",
  " uihdghihhhggggggghiih  ",
  " uhdghiihigddddgghhiihu ",
  "uihanhhwiighhigdhhiiiihu",
  "uhhdiiwwwiiiihdgiiiwwiiu",
  "uwhiwwvvwwwwiihiiwwwvwiu",
  "uiwwvvvvvwwwwwwivvwwwiwu",
  "uiwwvwvvwvvvwvvwwwvviihu",
  " uwwvwvwvvvwwwvwvwwwihu ",
  " uiwwwwwwwvwvwwvwiwwiu  ",
  "  uiiwwwwwwwwwvwiiwiiu  ",
  "    uttiwwwvvwwviwiuu   ",
  "       uttiiiwittuu     ",
  "           ittui        ",
]
const quarterEyes = {
  open: [["nk ", "kvk", "kkk", "nn "], [" nkn", "kvkk", "nkkk", " nn "]],
  happy: [[" nn", "n  "], [" nn ", "n  n"]],
  sleepy: [["n  ", " nn"], ["nn  ", " nnn"]],
  closed: [["n  ", " nn"], ["n  n", " nn "]],
} as const

type Eyes = keyof typeof eyeShapes
type Mouth = keyof typeof mouths
type Face = {
  lean?: number
  drop?: number
  tilt?: number
  leftEar?: number
  rightEar?: number
  eyes?: Eyes
  mouth?: Mouth
  back?: boolean
}

function head(stamp: Stamp, expression: Face) {
  const { lean = 0, drop = 1, tilt = 0, leftEar = 0, rightEar = 0 } = expression
  const x = Math.round(lean)
  const top = -27 + Math.round(drop)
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

function frontLeg(stamp: Stamp, side: -1 | 1, height: number, reach: number) {
  const x = side < 0 ? -7 : 1
  const lift = Math.round(height)
  if (lift <= 0) {
    stamp(x, -4, side < 0 ? paw : rightPaw)
    return
  }
  const at = x + side * Math.round(reach)
  for (let y = -lift; y < -4; y++) {
    const elbow = Math.min(2, y + lift, -y - 4)
    stamp(at + side * elbow, y, [side < 0 ? "ughiwiu" : "uiwihgu"])
  }
  stamp(at, -7 - lift, pads)
}

function swish(stamp: Stamp, wag: number, tuck = 0, rise = 0) {
  const x = Math.round(6 + 1.5 * wag - 12 * tuck)
  const y = Math.round(-16 + 1.25 * wag - rise)
  stamp(x, y, tail, wag * 0.32)
}

type Sit = Face & {
  wag?: number
  tuck?: number
  left?: number
  right?: number
  reach?: number
}

export function sit(stamp: Stamp, pose: Sit) {
  swish(stamp, pose.wag ?? 0, pose.tuck)
  stamp(-11, -13, chest)
  head(stamp, pose)
  frontLeg(stamp, -1, pose.left ?? 0, pose.reach ?? 2)
  frontLeg(stamp, 1, pose.right ?? 0, pose.reach ?? 2)
}

export function scratch(stamp: Stamp, height: number) {
  const lift = Math.round(height)
  if (lift <= 0) return
  const x = 5 + Math.min(lift, 4)
  stamp(x, -4 - Math.min(lift, 5), [" ughiu", "uiwhiu", "uiwhiu", "uiihhu", " ugdu "])
  stamp(x, -Math.min(7, lift * 2) - lift, pads)
}

export function chew(stamp: Stamp, y: number, tilt: number) {
  stamp(-10, Math.round(y), biscuit, tilt)
}

export function peep(stamp: Stamp, below: number, gaze: number, eyes: Eyes) {
  const sink = Math.round(below)
  const lowered: Stamp = (x, y, rows, slope) => stamp(x, y + sink, rows, slope)
  swish(lowered, 0, Math.min(1, sink / 10))
  lowered(-11, -13, chest)
  head(lowered, { lean: gaze, rightEar: gaze > 0 ? 1 : 0, leftEar: gaze < 0 ? 1 : 0, eyes })
  stamp(-7 - Math.min(5, sink), -4, paw)
  stamp(1 + Math.min(5, sink), -4, rightPaw)
}

function quarterHead(stamp: Stamp, x: number, y: number, eyes: Eyes, tilt = 0) {
  stamp(x, y, quarter, tilt)
  const [far, near] = quarterEyes[eyes]
  stamp(x + 2, y + 9, far, tilt)
  stamp(x + 11, y + 9, near, tilt)
  stamp(x + 4, y + 12, ["nkkk", "kkkn", " k "], tilt)
  stamp(x + 3, y + 14, ["n k    n", " uu uun"], tilt)
}

function leg(stamp: Stamp, x: number, floor: number, reach: number, lift: number, far = false) {
  for (let y = 0; y <= 4; y++) {
    stamp(x + Math.round(reach * y / 4), floor - 8 + y - lift, [far ? " udttu" : " uiihu"])
  }
  stamp(x + reach, floor - (far ? 3 : 4) - lift, far ? farFoot : foot)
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
  const { turn, wag, tuck = 0, eyes = "open", gait = 0, pace = 0, howl = 0, away = 0 } = pose
  if (!turn) return sit(stamp, { eyes, wag, tuck })
  const bow = pose.bow ?? 0
  const phase = gait * 2 * Math.PI
  const running = pose.leap !== undefined
  const stride = Math.round((running ? 5 : 3) * Math.cos(phase) * pace)
  const spring = pose.leap ?? Math.round(Math.sin(phase) ** 2 * pace)
  const lift = -Math.round((running ? 3 : 2) * Math.sin(phase) * pace)
  const floor = -(pose.leap ?? 0)
  const rear = Math.round(2 + 7 * turn)
  const front = Math.round(-7 - 2 * turn)
  if (away > 0.4) {
    const side = Math.round(10 * (1 - away))
    head(stamp, { back: true, lean: -side })
    stamp(-12 + side, -18, sideBody)
    leg(stamp, -9 + side, 0, stride, Math.max(0, -lift))
    leg(stamp, 3 + side, 0, -stride, Math.max(0, lift))
    stamp(-7 + 2 * side, -21 + Math.round(2 * wag), tail)
    return
  }
  if (pace > 0) {
    // A walk alternates diagonal pairs. At a gallop the far legs trail slightly.
    const farStride = running ? Math.round(5 * Math.cos(phase - 0.8) * pace) : -stride
    const farLift = running ? -Math.round(3 * Math.sin(phase - 0.8) * pace) : -lift
    leg(stamp, rear - 1, floor - 1, -farStride, Math.max(0, farLift), true)
    leg(stamp, front + 1, floor - 1, farStride, Math.max(0, -farLift), true)
  }
  if (turn < 0.58) swish(stamp, wag, tuck, turn * 12)
  stamp(-11 + Math.round(5 * turn), -13 - Math.round(5 * turn) - spring, sideBody, -bow * 0.6)
  if (turn >= 0.58) {
    stamp(3 + 2 * wag, -21 - 5 * turn - 2 * bow + 1.6 * wag - spring, plume)
  }
  leg(stamp, rear, floor, -stride, Math.max(0, lift))
  leg(stamp, front, floor, stride - Math.round(4 * bow), Math.max(0, -lift))
  if (turn < 0.5) {
    stamp(-11 - Math.round(turn * 6), -13, chest)
    stamp(-7 - Math.round(4 * turn), -4, paw)
    stamp(1, -4, rightPaw)
  } else {
    stamp(-13, -15 - spring + Math.round(2 * bow), ruff)
  }
  if (turn < 0.24) {
    head(stamp, { lean: -turn * 10, eyes })
  } else if (turn < 0.76) {
    quarterHead(stamp, -13 - Math.round(6 * turn), -26, eyes)
  } else if (howl > 0.76) {
    stamp(-17, -27, raised)
    if (howl > 0.92) stamp(-13, -18, ["#kn", "p#kn", "wp#u"])
  } else {
    const drop = Math.round(Math.max(2.4 * bow, 3.4 * (pose.sniff ?? 0)))
    const x = -19 + Math.round(4 * (1 - turn) + 6 * away)
    const y = -25 - spring + drop - Math.round(howl)
    const tilt = howl * 2.5 - drop / 4
    stamp(x, y, profile, tilt)
    const blink = eyes !== "open" || bow > 0.7 || howl > 0.48
    stamp(x + 7, y + 10, blink ? ["    n", " nnn "] : [" nkn", "kvkk", "nkkk", " nng"], tilt)
    stamp(x + 3, y + 15, pose.pant ? tongue : ["      n", "   uun ", "nnn    "], tilt)
  }
  if (bow > 0.32 && pose.dig === undefined) {
    const reach = Math.round(8 * bow)
    stamp(-7 - reach, -3, ["uiwiihh", "uiiwiii", "uiwiiit", " uuuuuu"])
    stamp(-11 - reach, -3, flatFoot)
  }
  if (pose.dig !== undefined) {
    const reach = Math.round(3 * Math.cos(pose.dig))
    stamp(-14 - reach, -3 - Math.max(0, Math.round(2 * Math.sin(pose.dig))), farFoot)
    stamp(-14 + reach, -3 - Math.max(0, Math.round(-2 * Math.sin(pose.dig))), flatFoot)
  }
}

/** Settle onto both forepaws, keeping the nose on the rim as the chest rises. */
export function lie(stamp: Stamp, down: number, lid: number, breath: number, twitch: boolean) {
  if (down < 0.24) {
    sit(stamp, { lean: -9 * down, drop: 1 + 12 * down, tuck: down, eyes: lid > 1 ? "sleepy" : "open" })
    return
  }
  const rise = Math.round(5 * (1 - down))
  stamp(-9 - rise, -25 + breath + rise, restingCoat)
  stamp(-7, -12 + breath, restingChest)
  stamp(0, -4, restingLeg)
  stamp(-13, -5, foldedPaws)
  if (down < 0.56) {
    quarterHead(stamp, -14 - Math.round(down * 5), -23 + Math.round(down * 3), "sleepy", -down)
  } else if (down < 0.77) {
    stamp(-18, -22, profile, -down)
    stamp(-11, -12, ["  nn", "nkkk", " nn "], -down)
  } else {
    const lift = Math.round((1 - down) * 6)
    stamp(-18, -22 - lift, restingHead)
    stamp(-12, -14 - lift, sleepyEyes[lid]!)
    if (lid >= 2) stamp(-17, -9 - lift, ["unt"])
    if (twitch) stamp(-14, -23, [" uu", "uiwu", "uiiiu"])
  }
}

// Rotate the head independently of the paws as the dog rolls onto its back.
function rollHeads() {
  const grid = spriteGrid({ x: 12, y: 27, width: 25, height: 20 })
  head(grid.stamp, { eyes: "happy", mouth: "tongue", drop: 0 })
  return Array.from({ length: 15 }, (_, frame) => {
    const angle = (frame + 1) * Math.PI / 16
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)
    const rows: string[] = []
    for (let y = -16; y <= 16; y++) {
      let row = ""
      for (let x = -16; x <= 16; x++) {
        const u = Math.round(12 + x * cos - y * sin)
        const v = Math.round(9.5 + x * sin + y * cos)
        row += u < 0 || u >= 25 ? " " : grid.pixels[v * 25 + u] ?? " "
      }
      rows.push(row)
    }
    return rows
  })
}
let rolling: string[][] | undefined

export function roll(stamp: Stamp, progress: number, kick: number, wag: number, eyes: Eyes) {
  const angle = Math.round(16 * progress)
  if (!angle) return sit(stamp, { wag, eyes })
  swish(stamp, wag)
  const rise = Math.round(10 * progress)
  stamp(-5, -11, belly)
  if (progress < 0.64) stamp(-11, -13, chest)
  stamp(5, -4 - rise - kick, [" uhiwu", " uiwiwu", " uwwiiu", " uiwwiu", " uititu"])
  stamp(5, -9 - rise - kick, pads)
  stamp(10, -7 - rise + kick, pads)
  if (angle < 16) {
    rolling ??= rollHeads()
    stamp(-16 - Math.round(progress * 5), -32 + Math.round(progress * 5), rolling[angle - 1]!)
  } else {
    const inverted: Stamp = (x, y, art) => stamp(x - 5, -26 - y - art.length, [...art].reverse())
    head(inverted, { drop: 0, mouth: "tongue", eyes })
  }
}
