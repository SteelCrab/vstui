import { expect, test } from "bun:test"
import { iconMask, iconPrompt, iconResponse, iconSlots, iconText, parseIcons } from "../src/agent-icons"

const left = Array<string>(16).fill("########........")
const chat = JSON.stringify({ chat: left })

test("icon prompts request one strictly bounded object for the selected slot", () => {
  const description = 'rounded "ears"\nno whiskers'
  for (const slot of iconSlots) {
    const prompt = iconPrompt(slot, description)
    expect(prompt).toContain(JSON.stringify(description))
    expect(prompt).toContain(JSON.stringify(slot))
    expect(prompt).toContain("16 strings")
    expect(prompt).toContain("Do not use tools")
  }
})

test("an icon response accepts JSON and one fenced JSON block, with no alternate slots or executable data", () => {
  expect(iconResponse("chat", chat)).toEqual(left)
  expect(iconResponse("chat", "Here it is\n```json\n" + chat + "\n```\n")).toEqual(left)
  expect(iconResponse("chat", "```\r\n" + chat + "\r\n```")).toEqual(left)
  for (const invalid of [
    "", "null", "{}", "[]", "<svg/>", "file:///tmp/icon.png", " ".repeat(8192) + chat,
    JSON.stringify({ git: left }), JSON.stringify({ chat: left, menu: left }), JSON.stringify({ chat: left, path: "a" }),
    "```sh\n" + chat + "\n```", "```json\n" + chat + "\n```\n```json\n" + chat + "\n```",
  ]) expect(iconResponse("chat", invalid)).toBeNull()
})

test("theme icons reject invalid slots, dimensions, colors or empty artwork without affecting valid siblings", () => {
  const invalid: string[] = []
  const icons = parseIcons({ new: left, mark: left, unknown: left, chat: "/tmp/cat.png" }, key => invalid.push(key))
  expect(icons).toEqual({ new: left, mark: left })
  expect(invalid).toEqual(["unknown", "chat"])
  for (const bad of [
    left.slice(1), [...left, left[0]], [...left.slice(1), "##"], [...left.slice(1), "...............#."],
    [...left.slice(1), "################\n"], [...left.slice(1), "............... "],
    new Array(16), Array(16).fill("#".repeat(16)), Array(16).fill(".".repeat(16)),
  ]) expect(parseIcons({ chat: bad })).toEqual({})
  expect(parseIcons(JSON.parse('{"__proto__":' + JSON.stringify(left) + '}'))).toEqual({})
})

test("mask, text preview and reduced text fallback use the same orientation and bounds", () => {
  const mask = iconMask(left)
  expect(mask.alpha[0]).toBe(255)
  expect(mask.alpha[mask.width / 2 - 1]).toBe(255)
  expect(mask.alpha[mask.width / 2]).toBe(0)
  expect(mask.alpha[mask.width * mask.height - 1]).toBe(0)
  expect(iconText(left)).toEqual(Array(8).fill("████████        "))
  expect(iconText(left, 6, 3)).toEqual(Array(3).fill("███   "))
  expect(iconText(left, 12, 5)).toEqual(Array(5).fill("██████      "))
  const stripes = Array.from({ length: 16 }, (_, y) => (y % 2 ? "." : "#").repeat(16))
  expect(iconText(stripes)).toEqual(Array(8).fill("▀".repeat(16)))
})
