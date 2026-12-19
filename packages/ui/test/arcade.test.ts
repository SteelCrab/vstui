import { expect, test } from "bun:test"
import { createTestRenderer, ManualClock } from "@opentui/core/testing"
import { GemRally, NovaPatrol, SkySprint, SkyStack, StarCatch } from "../src/arcade/action"
import { directions, fps, type Direction, type Round } from "../src/arcade/game"
import { library } from "../src/arcade/library"
import { EchoKeys, Fireflies, Trail, TwinTiles } from "../src/arcade/puzzles"
import { ArcadeView } from "../src/arcade/view"
import { loadTheme, userTheme } from "../src/color-theme"
import { applyTheme, currentTheme } from "../src/theme"
import { themePresets } from "../src/theme-presets"

function play(game: Round, beforeTick?: () => void): void {
  for (let i = 0; i < 600 && !game.result; i++) {
    beforeTick?.()
    if (!game.result) game.tick?.()
  }
}

test("Star Catch rewards stars, penalizes rocks and missed stars, and stays in five lanes", () => {
  const game = new StarCatch()
  for (let i = 0; i < 6; i++) game.input("left")
  expect(game.lane).toBe(0)
  for (let i = 0; i < 6; i++) game.input("right")
  expect(game.lane).toBe(4)
  play(game, () => {
    const drop = game.drops[0]
    if (drop) game.tap(((drop.lane + Number(drop.bomb)) % 5) * 11 + 5)
  })
  expect(game).toMatchObject({ result: "won", lives: 3, score: 12 })

  const lost = new StarCatch()
  play(lost, () => {
    const drop = lost.drops[0]
    if (drop) lost.tap(((drop.lane + Number(!drop.bomb)) % 5) * 11 + 5)
  })
  expect(lost).toMatchObject({ result: "lost", lives: 0, score: 0 })
})

test("Sky Sprint clears ten bushes with timed jumps and takes one hit per missed jump", () => {
  const game = new SkySprint()
  play(game, () => {
    if (game.hurdle <= 21 && game.hurdle > 15) game.input("action")
  })
  expect(game).toMatchObject({ result: "won", lives: 3, score: 10 })
  const idle = new SkySprint()
  for (let i = 0; i < 24; i++) idle.tick()
  expect(idle.lives).toBe(2)
  play(idle)
  expect(idle.result).toBe("lost")
})

test("Gem Rally can reach all eight gems using only the keyboard and ends after three missed balls", () => {
  const game = new GemRally()
  play(game, () => {
    if (game.x > game.paddle + 2) game.input("right")
    else if (game.x < game.paddle - 2) game.input("left")
  })
  expect(game).toMatchObject({ result: "won", lives: 3, score: 8, gems: [] })
  const missed = new GemRally()
  missed.tap(0)
  play(missed)
  expect(missed).toMatchObject({ result: "lost", lives: 0 })
})

test("Nova Patrol rate limits shots and ends at fifteen hits or three escaped meteors", () => {
  const game = new NovaPatrol()
  game.input("action")
  game.input("action")
  expect(game.shots).toHaveLength(1)
  play(game, () => {
    const rock = game.rocks[0]
    if (rock) game.tap(rock.lane * 8 + 4)
  })
  expect(game).toMatchObject({ result: "won", lives: 3, score: 15 })
  const idle = new NovaPatrol()
  play(idle)
  expect(idle).toMatchObject({ result: "lost", lives: 0, score: 0 })
})

test("Sky Stack trims each floor to the overlap and a complete miss ends the round", () => {
  const game = new SkyStack()
  game.tap()
  expect(game.floors.at(-1)).toEqual({ x: 17, width: 5 })
  game.tap()
  expect(game.result).toBe("lost")
  const tower = new SkyStack()
  play(tower, () => {
    if (Math.abs(tower.x - tower.floors.at(-1)!.x) <= 1) tower.input("action")
  })
  expect(tower.result).toBe("won")
  expect(tower.floors).toHaveLength(11)
  for (const [i, floor] of tower.floors.slice(1).entries()) {
    const below = tower.floors[i]!
    expect(floor.x).toBeGreaterThanOrEqual(below.x)
    expect(floor.x + floor.width).toBeLessThanOrEqual(below.x + below.width)
  }
})

test("Twin Tiles protects a revealed mismatch, then allows all six pairs to be found", () => {
  const game = new TwinTiles()
  const flip = (i: number) => game.tap(8 + i % 4 * 13, 4 + Math.floor(i / 4) * 9)
  game.input("action")
  game.input("action")
  expect(game.open).toEqual([0])
  const wrong = game.deck.findIndex(x => x !== game.deck[0])
  flip(wrong)
  flip(game.deck.lastIndexOf(game.deck[0]!))
  expect(game.open).toEqual([0, wrong])
  expect(game.ticking).toBe(true)
  for (let i = 0; i < 10; i++) game.tick()
  expect(game.open).toEqual([])
  expect(game.lives).toBe(9)
  expect(game.ticking).toBe(false)
  for (let i = 0; i < 6; i++) {
    flip(game.deck.indexOf(i))
    flip(game.deck.lastIndexOf(i))
  }
  expect(game.pairs.size).toBe(12)
  expect(game.result).toBe("won")
})

test("Fireflies switches only direct neighbors, can reverse a move and has three solvable boards", () => {
  const game = new Fireflies()
  const original = [...game.lights]
  game.tap(7, 4)
  expect(game.lights.flatMap((on, i) => on !== original[i] ? [i] : [])).toEqual([0, 1, 5])
  game.input("action")
  expect(game.lights).toEqual(original)
  for (const moves of [[6, 8], [0, 7, 11, 14], [1, 4, 5, 7, 9, 13]]) {
    for (const i of moves) game.tap(7 + i % 5 * 10, 4 + Math.floor(i / 5) * 9)
  }
  expect(game).toMatchObject({ result: "won", score: 3 })
  expect(game.lights.every(Boolean)).toBe(true)
})

const steps: Record<string, Direction> = { U: "up", D: "down", L: "left", R: "right" }
for (const [mode, paths] of [
  ["garden", ["RRRRR", "ULLDLLURDDR", "URRURRDULLDRRRDDLLURLU"]],
  ["ice", ["DLRUL", "DLULDRULDU", "URULDLURDRURLDLURU"]],
] as const) {
  test(mode + " restores positions on undo and every stage can be solved using arrows", () => {
    const game = new Trail(mode)
    const start = { player: game.player, items: [...game.items] }
    for (const letter of paths[0].slice(0, 3)) game.input(steps[letter]!)
    expect(game.items).not.toEqual(start.items)
    for (let i = 0; i < 4; i++) game.input("undo")
    expect(game).toMatchObject(start)
    for (const [level, path] of paths.entries()) {
      for (const letter of path) game.input(steps[letter]!)
      expect(game.score).toBe(level + 1)
      if (!game.result) {
        const position = game.player
        game.input("undo")
        expect(game.player).toBe(position)
      }
    }
    expect(game.result).toBe("won")
  })
}

test("Echo Keys plays a growing sequence, ignores early guesses and replays after mistakes", () => {
  const game = new EchoKeys()
  const watch = (round: EchoKeys) => {
    for (let i = 0; i < 80 && round.showing; i++) round.tick()
    expect(round.ticking).toBe(false)
  }
  for (let length = 2; length <= 7; length++) {
    expect(game.pattern).toHaveLength(length)
    game.input(directions[game.pattern[0]!]!)
    expect(game.index).toBe(0)
    watch(game)
    for (const key of [...game.pattern]) game.input(directions[key]!)
  }
  expect(game).toMatchObject({ result: "won", lives: 3, score: 6 })
  const wrong = new EchoKeys()
  const pattern = [...wrong.pattern]
  for (let i = 0; i < 3; i++) {
    watch(wrong)
    wrong.input(directions[(pattern[0]! + 1) % 4]!)
    expect(wrong.pattern).toEqual(pattern)
  }
  expect(wrong).toMatchObject({ result: "lost", lives: 0 })
})

async function screenTest(mode: "light" | "dark", run: (ui: Awaited<ReturnType<typeof screen>>) => Promise<void>) {
  const previous = currentTheme()
  const ui = await screen()
  try {
    const preset = themePresets(mode).find(p => p.appearance.showGames)!
    applyTheme(loadTheme(userTheme("", preset)))
    ui.view.open()
    await ui.frame()
    await run(ui)
  } finally {
    await ui.t.dispose()
    applyTheme(previous)
  }
}

async function screen() {
  const clock = new ManualClock()
  const t = await createTestRenderer({ width: 80, height: 24, kittyKeyboard: true, clock })
  const view = new ArcadeView(t.renderer, () => view.close())
  t.renderer.root.add(view)
  t.renderer.keyInput.on("keypress", k => view.key(k))
  let ticks = 0
  async function frame(advance = 0) {
    for (let i = 0; i < advance; i++) {
      clock.setTime(++ticks * 1000 / fps)
      await t.renderOnce()
    }
    await t.renderOnce()
    return t.captureCharFrame()
  }
  return { t, view, frame, input: t.mockInput }
}

test("the gallery opens all ten games by number with no idle animation", () => screenTest("light", async ({ view, input, frame }) => {
  const games = library()
  expect(games).toHaveLength(10)
  for (const [i, info] of games.entries()) {
    expect(await frame()).toContain(info.name)
    expect(view.animationFps).toBeUndefined()
    input.pressKey(String((i + 1) % 10))
    const opened = await frame()
    expect(opened).toContain(info.name)
    expect(opened).toContain(info.goal)
    expect(opened).toContain("0 / " + info.create().goal)
    expect(view.animationFps).toBeUndefined()
    input.pressEscape()
  }
  expect(await frame()).toContain("Mini Games")
  input.pressEscape()
  expect(view.visible).toBe(false)
}))

test("play pauses on focus loss and resize, resumes on demand and stops on exit", () => screenTest("dark", async ({ t, input, view, frame }) => {
  input.pressEnter()
  expect(await frame()).toContain("Star Catch")
  input.pressEnter()
  expect(view.animationFps).toBe(fps)
  expect(await frame(15)).toContain("1 / 12")
  t.renderer.emit("blur")
  const paused = await frame()
  expect(paused).toContain("Paused")
  expect(view.animationFps).toBeUndefined()
  input.pressArrow("left")
  expect(await frame(24)).toBe(paused)
  input.pressKey("p")
  expect(view.animationFps).toBe(fps)
  t.resize(55, 18)
  expect(await frame()).toContain("Resize to at least 56 x 19")
  expect(view.animationFps).toBeUndefined()
  t.resize(56, 19)
  expect(await frame()).toContain("Paused")
  input.pressEnter()
  expect((await frame()).trimEnd()).toContain("P Pause")
  input.pressKey("r")
  expect(await frame()).toContain("0 / 12")
  expect(view.animationFps).toBe(fps)
  input.pressKey("F2")
  expect(view.visible).toBe(false)
  expect(view.animationFps).toBeUndefined()
}))

test("arrow selection, win, restart and mouse navigation work at both board scales", () => screenTest("dark", async ({ t, input, view, frame }) => {
  for (const [width, height, scale] of [[80, 24, 1], [120, 38, 2]] as const) {
    t.resize(width, height)
    const gallery = await frame()
    const lines = gallery.split("\n")
    const y = lines.findIndex(line => line.includes("Fireflies"))
    await t.mockMouse.click(lines[y]!.indexOf("Fireflies") + 2, y)
    expect(await frame()).toContain("0 / 3")
    const left = (width - 56 * scale) / 2
    const top = (height - 14 * scale) / 2
    for (const i of [6, 8, 0, 7, 11, 14, 1, 4, 5, 7, 9, 13]) {
      await t.mockMouse.click(left + (7 + i % 5 * 10) * scale, top + Math.floor((4 + Math.floor(i / 5) * 9) * scale / 2))
      await frame()
    }
    expect(await frame()).toContain("You win!")
    expect(view.animationFps).toBeUndefined()
    input.pressEnter()
    expect(await frame()).toContain("0 / 3")
    input.pressEscape()
    input.pressArrow("right")
    expect(await frame()).toContain("Push the crates")
    input.pressEnter()
    expect(await frame()).toContain("Box Garden")
    input.pressEscape()
  }
}))

test("a timed loss freezes the board until a single replay action", () => screenTest("light", async ({ input, frame, view }) => {
  input.pressKey("5")
  await frame()
  input.pressEnter()
  input.pressKey(" ")
  input.pressKey(" ")
  expect(await frame()).toContain("Game over")
  expect(view.animationFps).toBeUndefined()
  input.pressEnter()
  const restart = await frame()
  expect(restart).toContain("0 / 10")
  expect(restart).not.toContain("Enter  Play")
  expect(view.animationFps).toBe(fps)
}))

test("the shortest playable window fits both gallery rows and switches to a two-column list when narrow", () => screenTest("dark", async ({ t, input, frame }) => {
  t.resize(80, 19)
  const gallery = await frame()
  expect(gallery).toContain("▀")
  expect(gallery).toContain("Enter  Play")
  for (const game of library()) expect(gallery).toContain(game.name)
  t.resize(56, 19)
  const compact = await frame()
  for (const game of library()) expect(compact).toContain(game.name)
  input.pressArrow("down")
  expect(await frame()).toContain("Bounce the ball")
  input.pressArrow("up")
  input.pressTab({ shift: true })
  expect(await frame()).toContain("Watch the arrows")
  input.pressEnter()
  expect(await frame()).toContain("Echo Keys")
  input.pressEnter()
  expect(await frame()).toContain("Remember the arrows")
  expect(await frame(25)).toContain("Your turn")
}))
