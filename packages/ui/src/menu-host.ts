import type { PickerItem } from "./picker"

export interface MenuHost {
  pick(title: string, items: PickerItem[], accept: (index: number) => Promise<void>): void
  input(title: string, accept: (value: string) => Promise<void>): void
}

export type Item = Pick<PickerItem, "label" | "detail" | "keys" | "account" | "projectMark" | "projectLabel" | "projectColumns"> & { run(): void | Promise<void> }

export function pickMenu(host: MenuHost, title: string, items: Item[]): void {
  const choices = items.map(({ run, ...item }, i) => ({ ...item, id: String(i), labelMatches: [] }))
  host.pick(title, choices, async index => { await items[index]?.run() })
}
