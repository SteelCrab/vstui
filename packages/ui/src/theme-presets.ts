import type { themeTemplate } from "./color-theme"
import type { Appearance, IconStyle } from "./workspace-layout"

type Palette = [
  background: string, panel: string, composer: string, bubble: string, border: string,
  foreground: string, muted: string, accent: string, secondary: string,
]

type Preset = {
  name?: string
  glass?: { light: string; dark: string }
  iconStyle: IconStyle
  layout: Partial<Appearance>
  light: Palette
  dark: Palette
}

const presets: Preset[] = [
  {
    iconStyle: "cat",
    layout: { toolbar: "top", chatWidth: 84, messagePadding: 2, composerPadding: 3 },
    light: ["#fffbf5", "#f7eee3", "#f4ebdf", "#fbe1cd", "#ddcab7", "#37291f", "#695344", "#a63c1e", "#25635c"],
    dark: ["#221d1b", "#1a1615", "#322925", "#493127", "#55443a", "#fff1e5", "#cab4a5", "#ffa979", "#88d9cd"],
  },
  {
    iconStyle: "folded",
    layout: { toolbar: "center", chatWidth: 76, chatPadding: 6, composerMargin: 2 },
    light: ["#fcf9ff", "#f2ecfa", "#f0eaf7", "#e8defb", "#d7c8e6", "#30253e", "#655476", "#6d3aa2", "#943b68"],
    dark: ["#1d1926", "#181421", "#2d263b", "#413259", "#514360", "#f5eeff", "#c1b2d9", "#c9a3ff", "#ffa7d0"],
  },
  {
    iconStyle: "puppy",
    layout: { toolbar: "bottom", chatWidth: 88, chatPadding: 5, userAlign: "left" },
    light: ["#fafcf4", "#eaf2e3", "#e8f0df", "#deedce", "#c8d6b8", "#233326", "#4d624c", "#256739", "#875311"],
    dark: ["#151f1a", "#101812", "#23342a", "#2b4432", "#405847", "#e9f6e5", "#b2c7b0", "#88d699", "#ffd080"],
  },
  {
    iconStyle: "line",
    layout: { toolbar: "top", chatWidth: 96, chatAlign: "left", userBubble: false, headerHeight: 2 },
    light: ["#ffffff", "#f5f6f7", "#f0f2f4", "#e1e8ed", "#c7cfd7", "#1e2429", "#515d66", "#234c6c", "#3f5364"],
    dark: ["#161819", "#101213", "#232729", "#30373c", "#424b52", "#f0f3f5", "#b1bbc3", "#acd3f3", "#c4d4df"],
  },
  {
    iconStyle: "duo",
    layout: { iconGap: 2, toolbar: "top", chatWidth: 90, chatPadding: 3, composerPadding: 4 },
    light: ["#f6fcfd", "#e3f2f4", "#e3f1f3", "#ceebf0", "#b7d6da", "#17333c", "#40606b", "#006272", "#ac352f"],
    dark: ["#0e1c25", "#09171e", "#19303d", "#214252", "#325565", "#e0f5fc", "#a4c6d4", "#63dcd9", "#ff9a89"],
  },
  {
    iconStyle: "solid",
    layout: { toolbar: "center", chatWidth: 80, messagePadding: 3, composerMargin: 0 },
    light: ["#fafbff", "#e9edff", "#e6ebff", "#dce4ff", "#becdf6", "#18274c", "#40527a", "#1d3db1", "#643a9d"],
    dark: ["#10172e", "#0a1126", "#1c294a", "#273963", "#3a5081", "#edf1ff", "#b2c2e5", "#96b5ff", "#ceadff"],
  },
  {
    iconStyle: "coffee",
    layout: { toolbar: "center", chatWidth: 86, chatPadding: 5, composerPadding: 4, composerMargin: 2 },
    light: ["#faf6ef", "#eee3d4", "#f1e8d9", "#ecd7bd", "#d2bda4", "#332419", "#674f3e", "#784523", "#355f52"],
    dark: ["#211913", "#18120e", "#31251c", "#48321f", "#5a4431", "#fff2dc", "#d4bda4", "#efb77b", "#97d8ba"],
  },
  {
    iconStyle: "penguin",
    layout: { toolbar: "top", chatWidth: 100, iconGap: 2, messagePadding: 2, chatPadding: 5 },
    light: ["#f5fbff", "#e3eff7", "#e8f2f9", "#d4e9f8", "#b7cfdf", "#102739", "#405c70", "#145f88", "#915017"],
    dark: ["#101d2a", "#0b1420", "#1a3044", "#213f58", "#37516a", "#edf8ff", "#aec8dc", "#8fd6ff", "#ffc478"],
  },
  {
    iconStyle: "crab",
    layout: { toolbar: "bottom", chatWidth: 82, iconGap: 2, messagePadding: 2, composerMargin: 0 },
    light: ["#fff9f6", "#fce9e3", "#fbe9e5", "#ffdbd1", "#e6c1b7", "#3c2422", "#734e48", "#ab3025", "#006066"],
    dark: ["#27191a", "#1c1214", "#3a2525", "#552b29", "#66403c", "#fff0ea", "#d7b7b0", "#ff9480", "#71ded4"],
  },
  {
    iconStyle: "monkey",
    layout: { toolbar: "center", chatWidth: 78, messagePadding: 3, composerPadding: 2 },
    light: ["#fffcee", "#f5efcf", "#f8f0d5", "#f6e5ab", "#d6c78f", "#302c18", "#605934", "#386226", "#85470b"],
    dark: ["#1c2014", "#14170f", "#30341d", "#444422", "#51572e", "#fff9d7", "#c9c79e", "#b6da77", "#ffcf68"],
  },
  {
    name: "Liquid Glass",
    glass: { light: "#ffffff", dark: "#c2e4ff" },
    iconStyle: "line",
    layout: { toolbar: "dock", chatWidth: 88, chatPadding: 6, composerPadding: 4, composerMargin: 2 },
    light: ["#e8eef7", "#f4f7fc", "#f9fbff", "#d1e3ff", "#c1cde2", "#151a2a", "#495771", "#0063d8", "#324466"],
    dark: ["#10131f", "#1f263a", "#242b40", "#263e67", "#425072", "#f5f7ff", "#b3bfd7", "#72bcff", "#d8e6ff"],
  },
  {
    iconStyle: "bear",
    layout: { toolbar: "dock", chatWidth: 86, dockGap: 1, chatPadding: 4, composerPadding: 3 },
    light: ["#fff9f1", "#f7e9d9", "#f5e7d7", "#f9ddbf", "#d9bfa7", "#39241c", "#74513f", "#924613", "#963f4b"],
    dark: ["#231a19", "#191313", "#362623", "#533628", "#6a4d3f", "#fff4e3", "#dbbcac", "#ffc282", "#ffa7ad"],
  },
  {
    iconStyle: "sheep",
    layout: { toolbar: "dock", chatWidth: 90, dockGap: 2, chatPadding: 5, composerPadding: 3 },
    light: ["#fbfbf2", "#eaf0df", "#edf1e3", "#d6e9d2", "#b7ceb6", "#203330", "#486158", "#1d674e", "#4c5285"],
    dark: ["#15221f", "#101a19", "#233834", "#304c40", "#47665d", "#fffcef", "#b9d2c8", "#9fe1b2", "#b5c4ff"],
  },
]

function paletteColors(values: Palette, type: "light" | "dark", glass?: string) {
  const [bg, panel, input, bubble, border, fg, muted, accent, secondary] = values
  const error = type === "light" ? "#aa2440" : "#ff99ad"
  return {
    "editor.background": bg,
    "editor.foreground": fg,
    "sideBar.background": panel,
    "sideBar.border": border,
    "descriptionForeground": muted,
    "input.background": input,
    "input.foreground": fg,
    "vstui.accent": accent,
    "vstui.border": border,
    ...(glass && { "vstui.glass": glass }),
    "vstui.sidebar.background": panel,
    "vstui.sidebar.icon": muted,
    "vstui.sidebar.hoverBackground": bubble,
    "vstui.sidebar.hoverIcon": fg,
    "vstui.sidebar.badge": secondary,
    "vstui.header.background": bg,
    "vstui.header.foreground": fg,
    "vstui.header.branch": muted,
    "vstui.header.running": secondary,
    "vstui.header.usage": fg,
    "vstui.header.refresh": muted,
    "vstui.chat.background": bg,
    "vstui.chat.foreground": fg,
    "vstui.chat.agent": accent,
    "vstui.chat.tool": secondary,
    "vstui.chat.context": muted,
    "vstui.chat.note": muted,
    "vstui.chat.error": error,
    "vstui.chat.userBackground": bubble,
    "vstui.chat.userForeground": fg,
    "vstui.composer.background": input,
    "vstui.composer.foreground": fg,
    "vstui.composer.placeholder": muted,
    "vstui.composer.provider": secondary,
    "vstui.composer.context": muted,
    "vstui.composer.stop": error,
    "vstui.git.background": panel,
    "vstui.git.foreground": fg,
    "vstui.git.header": fg,
    "vstui.git.branch": secondary,
    "vstui.git.selectionBackground": bubble,
    "vstui.git.selectionForeground": fg,
    "vstui.git.buttonBackground": accent,
    "vstui.git.buttonForeground": bg,
    "vstui.git.inputBackground": bg,
    "vstui.git.inputForeground": fg,
    "vstui.git.placeholder": muted,
  }
}

/** Presets become ordinary local theme files, with all colors and layout
 * choices stored in the file so they can be edited independently. */
export function themePresets(type: "light" | "dark") {
  const light = type === "light"
  return presets.map((preset) => {
    const style = preset.iconStyle
    return {
      name: (preset.name ?? style[0]!.toUpperCase() + style.slice(1)) + (light ? " Light" : " Dark"),
      type,
      appearance: { ...preset.layout, iconStyle: style },
      colors: paletteColors(preset[type], type, preset.glass?.[type]),
    }
  })
}

// Reuse the matching light/dark palettes without copying their layouts.
const paletteNames: Record<IconStyle, string> = {
  cat: "Apricot", folded: "Lilac", puppy: "Forest", line: "Slate", duo: "Lagoon",
  solid: "Indigo", coffee: "Mocha", penguin: "Sky", crab: "Coral", monkey: "Lime",
  bear: "Honey", sheep: "Meadow",
}

const palettes: { name: string; light: Palette; dark: Palette }[] = [
  ...presets.filter(p => !p.glass).map(p => ({ name: paletteNames[p.iconStyle], light: p.light, dark: p.dark })),
  {
    name: "Gray",
    light: ["#f3f3f3", "#e9e9e9", "#e0e0e0", "#d1d1d1", "#7e7e7e", "#252525", "#535353", "#414141", "#595959"],
    dark: ["#272727", "#202020", "#333333", "#414141", "#7a7a7a", "#f4f4f4", "#c5c5c5", "#e2e2e2", "#bdbdbd"],
  },
  {
    name: "Black",
    light: ["#fefefe", "#f4f4f4", "#ececec", "#dcdcdc", "#838383", "#0b0b0b", "#505050", "#000000", "#303030"],
    dark: ["#000000", "#101010", "#171717", "#282828", "#656565", "#f8f8f8", "#b6b6b6", "#ffffff", "#c5c5c5"],
  },
]

export function themeVariants(base: ReturnType<typeof themeTemplate>, fallbackStyle: IconStyle) {
  const type: "light" | "dark" = base.type === "light" ? "light" : "dark"
  const appearance = "appearance" in base ? base.appearance : {}
  // Changing colors repeatedly should not keep lengthening the theme name.
  const suffix = palettes.find(palette => base.name.endsWith(" · " + palette.name))
  const title = suffix ? base.name.slice(0, -suffix.name.length - 3) : base.name
  return palettes.map(palette => {
    const colors = paletteColors(palette[type], type)
    const accent = colors["vstui.accent"]
    return {
      ...base, type, name: title + " · " + palette.name,
      appearance: {
        ...appearance, iconStyle: appearance.iconStyle ?? fallbackStyle,
        ...(appearance.accent && { accent }),
      },
      colors: {
        ...base.colors, ...colors,
        "vstui.sidebar.activeIcon": accent,
        "vstui.chat.mark": accent,
        "vstui.composer.send": accent,
        "vstui.git.border": colors["vstui.border"],
      },
    }
  })
}
