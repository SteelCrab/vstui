import type { Appearance, IconStyle } from "./workspace-layout"

type Palette = [
  background: string, panel: string, composer: string, bubble: string, border: string,
  foreground: string, muted: string, accent: string, secondary: string,
]

type Preset = {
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
]

/** Presets become ordinary local theme files, with all colors and layout
 * choices stored in the file so they can be edited independently. */
export function themePresets(type: "light" | "dark") {
  const light = type === "light"
  return presets.map((preset) => {
    const [bg, panel, input, bubble, border, fg, muted, accent, secondary] = preset[type]
    const error = light ? "#aa2440" : "#ff99ad"
    const style = preset.iconStyle
    return {
      name: style[0]!.toUpperCase() + style.slice(1) + (light ? " Light" : " Dark"),
      type,
      appearance: { ...preset.layout, iconStyle: style },
      colors: {
        "editor.background": bg,
        "editor.foreground": fg,
        "sideBar.background": panel,
        "sideBar.border": border,
        "descriptionForeground": muted,
        "input.background": input,
        "input.foreground": fg,
        "vstui.accent": accent,
        "vstui.border": border,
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
      },
    }
  })
}
