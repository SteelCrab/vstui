import { maskOf, type Mask } from "./activity-icons"
import type { IconSlot } from "./agent-icons"
import { graphics } from "./workspace-graphic"
import type { IconStyle } from "./workspace-layout"

// Each terminal drawing stays within its two, three or four row button.
// The middle of the frame holds the action, even at four cells wide.
const frames = {
  penguin: {
    2: ["▗▀▀▖", "◖@▾◗"],
    3: [" ▟▀▀▙ ", "◖@@@ ◗", " ▀▄▄▀ "],
    4: ["  ▄██▄  ", " ▟▀  ▀▙ ", "◖ @@@  ◗", " ▀▄  ▄▀ "],
    mark: ["   ▄████▄   ", "  ██▀  ▀██  ", " ▟█ ●  ● █▙ ", "◢█   ▾    █◣", "  ▀▄▄  ▄▄▀  "],
  },
  crab: {
    2: ["⋎••⋎", "╱@─╲"],
    3: ["⋎ •• ⋎", "╞@@@═╡", "╱╱  ╲╲"],
    4: ["⋎  ••  ⋎", " ╰┬──┬╯ ", "╞ @@@  ╡", "╱╱    ╲╲"],
    mark: ["◥◤        ◥◤", " ╰╮ ●  ● ╭╯ ", " ╭┴──────┴╮ ", "═╡   ▿    ╞═", "╱╱▀▀▀▀▀▀▀▀╲╲"],
  },
  monkey: {
    2: ["◉▀▀◉", "╰@─╯"],
    3: ["◉╭──╮◉", "╰@@@─╯", " ╰──╯ "],
    4: ["  ▄▀▀▄  ", "◉╭────╮◉", " │@@@ │ ", " ╰────╯ "],
    mark: ["   ▄▀▀▀▀▄   ", " ▄█▀    ▀█▄ ", "◉█  ●  ●  █◉", "  ▌  ▪▪  ▐  ", "   ▀▄▄▄▄▀   "],
  },
  snowman: {
    2: ["▗▟▙●", "◖@ ◗"],
    3: [" ▟█▙● ", "◖@@@ ◗", " ▀▄▄▀ "],
    4: ["  ▟██▙● ", " ◖@@@ ◗ ", "╾▟ ▪  ▙╼", " ▀▄▄▄▄▀ "],
    mark: ["    ▟██▙●   ", "   ▐●  ●▌   ", "╲  ▝▙▾▾▟▘  ╱", " ╲▟█ ▪▪ █▙╱ ", "  ▀▄▄▄▄▄▄▀  "],
  },
}

type Style = keyof typeof frames
export function hasMascotFrame(style: IconStyle): style is Style {
  return Object.hasOwn(frames, style)
}

const compact = { new: "+", chats: "◷", chat: "●", git: "⑂", host: "▣", menu: "…" }
const symbols = { new: " ┼ ", chats: " ◷ ", chat: "•▿•", git: " ⑂ ", host: " ▣ ", menu: "•••" }

export function mascotText(style: Style, slot: IconSlot, rows: number): string[] {
  if (slot === "mark") return frames[style].mark
  const height = rows === 2 || rows === 4 ? rows : 3
  const symbol = height === 2 ? compact[slot] : symbols[slot]
  return frames[style][height].map(line => line.replace(/@+/, symbol))
}

/** Rasterize only on a style change. The alpha channel carries both the
 * full-strength strokes and the softer body tint through palette changes. */
export function mascotMask(style: Style, slot: IconSlot): Mask | null {
  const canvas = graphics()
  if (!canvas) return null
  const image = canvas.createCanvas(128, 128)
  const ctx = image.getContext("2d")
  ctx.scale(4, 4)
  ctx.lineCap = ctx.lineJoin = "round"
  ctx.fillStyle = ctx.strokeStyle = "#FFFFFF"
  const fill = (d: string, alpha = 1) => {
    ctx.globalAlpha = alpha
    ctx.fill(new canvas.Path2D(d))
    ctx.globalAlpha = 1
  }
  const stroke = (d: string, width = 2) => {
    ctx.lineWidth = width
    ctx.stroke(new canvas.Path2D(d))
  }
  const inset = (d: string) => {
    ctx.globalCompositeOperation = "destination-out"
    fill(d)
    ctx.globalCompositeOperation = "source-over"
    fill(d, 0.16)
  }
  const dot = (x: number, y: number, r: number) => {
    ctx.beginPath()
    ctx.arc(x, y, r, 0, 2 * Math.PI)
    ctx.fill()
  }
  const face = slot === "chat" || slot === "mark"
  const welcome = slot === "mark"
  switch (style) {
    case "penguin":
      fill("M4 14C4 4 11 2 16 2C23 2 28 7 28 15Q35 24 27 22Q26 29 16 29Q6 29 5 22Q-3 24 4 14Z")
      fill("M7 29Q9 25 15 28L14 31H7ZM25 29Q23 25 17 28L18 31H25Z", 0.7)
      inset("M7 17Q7 4 16 9Q25 4 25 17Q27 27 16 27Q5 27 7 17Z")
      if (face) {
        stroke("M11.5 14v1.5M20.5 14v1.5", 2.5)
        fill("M12.5 18Q16 15 19.5 18L16 21Z")
        if (welcome) {
          stroke("M15 3Q17 0 20 1.5", 1.4)
          fill("M8.5 17h3v2h-3zM20.5 17h3v2h-3z", 0.33)
        }
      }
      ctx.translate(16, 17.5)
      break
    case "crab":
      fill("M1 4L5 7L7 3C11 6 9 12 5 12Q-1 12 1 4ZM31 4L27 7L25 3C21 6 23 12 27 12Q33 12 31 4Z")
      stroke("M5 11L8 16M27 11L24 16M6 19L1 18M7 22L2 24M10 25L7 29M26 19L31 18M25 22L30 24M22 25L25 29", 2.25)
      fill("M5 19Q5 10 16 10Q27 10 27 19Q27 28 16 28Q5 28 5 19Z", 0.34)
      dot(12.5, 8, 2.1)
      if (welcome) stroke("M17.5 8Q19.5 5 21.5 8", 1.9)
      else dot(19.5, 8, 2.1)
      if (face) {
        stroke("M12 17Q16 22 20 17", 2.1)
        if (welcome) fill("M7 15h4v2H7zM21 15h4v2h-4z", 0.5)
      }
      ctx.translate(16, 19)
      break
    case "monkey":
      dot(5, 17, 4.9)
      dot(27, 17, 4.9)
      inset("M2.5 17a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M24.5 17a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0")
      fill("M5 15Q5 6 14 4Q12 2 10 2Q16 0 18 4Q27 5 27 15Q28 29 16 29Q4 29 5 15Z")
      inset("M7 14C7 9 12 7 16 11C20 7 25 9 25 14L24 18Q28 27 16 27Q4 27 8 18Z")
      if (face) {
        stroke(welcome ? "M11 15v1.3M19 16Q20.5 14 22 16" : "M11 15v1.3M21 15v1.3", 2.35)
        dot(15, 18, 0.8)
        dot(17, 18, 0.8)
        stroke("M12.5 21Q16 25 19.5 21", 1.65)
      }
      ctx.translate(16, 18)
      break
    case "snowman":
      stroke("M5 23L1 17M1 17V14.5M27 23L31 17M31 17V14.5", 1.8)
      if (welcome) {
        fill("M5 25.5Q5 19 16 19Q27 19 27 25.5Q27 31 16 31Q5 31 5 25.5Z")
        inset("M7 25.5Q7 21 16 21Q25 21 25 25.5Q25 29 16 29Q7 29 7 25.5Z")
        dot(16, 27.3, 1.1)
      }
      fill(welcome ? "M7.5 14A8.5 7.5 0 1 0 24.5 14A8.5 7.5 0 1 0 7.5 14Z" : "M4 20A12 11 0 1 0 28 20A12 11 0 1 0 4 20Z")
      inset(welcome ? "M9.5 14A6.5 5.7 0 1 0 22.5 14A6.5 5.7 0 1 0 9.5 14Z" : "M6 20A10 9 0 1 0 26 20A10 9 0 1 0 6 20Z")
      fill("M7 10Q8 1 17 1Q25 1 27 8L24 10Z")
      dot(27, 9, 2.4)
      if (face) {
        const eye = welcome ? 13 : 17
        stroke(`M12.5 ${eye}v1.2M19.5 ${eye}v1.2`, 2.1)
        fill(`M15 ${eye + 2}L20.5 ${eye + 3.3}L15 ${eye + 4.4}Z`)
        if (welcome) fill("M8.5 19.5Q16 23.5 23.5 19.5V22.5Q16 26 8.5 22.5Z", 0.7)
        else stroke("M12.5 24.5Q16 27 19.5 24.5", 1.6)
      }
      ctx.translate(16, 20.5)
      break
  }
  switch (slot) {
    case "new":
      stroke("M-5 0H5M0 -5V5", 2.6)
      break
    case "chats":
      stroke("M-5 -2A5.5 5.5 0 1 1 -5 2M-5 -5V-1H-1M0 -3V0L2 1.5", 1.7)
      break
    case "git":
      stroke("M-3.5 -4V4M3.5 -3Q4 0 0 0Q-3.5 0 -3.5 3", 1.8)
      dot(-3.5, -4, 1.9)
      dot(-3.5, 4, 1.9)
      dot(3.5, -3, 1.9)
      break
    case "host":
      stroke("M-5.5 -4.5H5.5V2.5H-5.5ZM0 2.5V5M-2.5 5H2.5", 1.65)
      break
    case "menu":
      for (const x of [-5, 0, 5]) dot(x, 0, 1.6)
      break
  }
  return maskOf({ data: image.data(), width: image.width, height: image.height, stride: image.width * 4 })
}
