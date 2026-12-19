import { iconMask } from "./agent-icons"

// Original 16px silhouettes for a single text row. The first column of a
// fallback stays blank so the percentages align with the two-cell images.
export const usageGlyphs = {
  claude: [" ✳"],
  antigravity: [" ∧"],
  openai: [" ◎"],
  copilot: [" ⚇"],
}
export type UsageIcon = keyof typeof usageGlyphs

export function usageIcon(title: string): UsageIcon | undefined {
  if (/\b(?:claude|anthropic)\b/i.test(title)) return "claude"
  if (/\b(?:antigravity|gemini)\b/i.test(title)) return "antigravity"
  if (/\b(?:openai|codex)\b/i.test(title)) return "openai"
  if (/\bcopilot\b/i.test(title)) return "copilot"
}

export function isUsageIcon(name: string): name is UsageIcon {
  return Object.hasOwn(usageGlyphs, name)
}

const shapes = {
  claude: [
    "........#.......",
    "....#...#...#...",
    ".....#..#..#....",
    ".#...#..#.##....",
    "..##..#.#.#...#.",
    "...##.####..##..",
    ".....#######....",
    "###########.....",
    ".....###########",
    "....#######.....",
    "..##..####.##...",
    ".#...#.#.#..##..",
    "....##.#..#...#.",
    "....#..#..#.....",
    "...#...#...#....",
    ".......#........",
  ],
  antigravity: [
    "................",
    ".......##.......",
    "......####......",
    ".....######.....",
    ".....######.....",
    "....########....",
    "....########....",
    "...##########...",
    "...##########...",
    "...####..####...",
    "..####....####..",
    "..###......###..",
    ".###........###.",
    ".##..........##.",
    "##............##",
    "................",
  ],
  openai: [
    ".....#####......",
    "....##...#####..",
    "...##..###..###.",
    ".####.##..##..#.",
    ".#.##...##..#.##",
    "##.##.##.##.##.#",
    "#..####...####.#",
    "##.##......##.##",
    "##.##......##.##",
    "#.####...####..#",
    "#.##.##.##.##.##",
    "##.#..##...##.#.",
    ".#..##..##.####.",
    ".###..###..##...",
    "..#####...##....",
    "......#####.....",
  ],
  copilot: [
    "................",
    "....########....",
    "..############..",
    "..##...##...##..",
    "..#....##....#..",
    "..##..####..##..",
    "..############..",
    ".####......####.",
    "####........####",
    "###..##..##..###",
    "###..##..##..###",
    ".##..........##.",
    "..###......###..",
    "...##########...",
    ".....######.....",
    "................",
  ],
}

export const usageMask = (name: UsageIcon) => iconMask(shapes[name])
