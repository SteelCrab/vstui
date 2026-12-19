import type { PickerItem } from "./picker"

export interface MenuHost {
  pick(title: string, items: PickerItem[], accept: (index: number) => Promise<void>): void
  input(title: string, accept: (value: string) => Promise<void>): void
}

export type Item = { label: string; detail?: string; keys?: string; run(): void | Promise<void> }

export function pickMenu(host: MenuHost, title: string, items: Item[]): void {
  const choices = items.map(({ label, detail, keys }, i) => ({ id: String(i), label, detail, keys, labelMatches: [] }))
  host.pick(title, choices, async index => { await items[index]?.run() })
}
