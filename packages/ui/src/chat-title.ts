/** Chat titles are visible in a single line in the sidebar, tab bar and picker. */
export function isChatTitle(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && value.trim() === value &&
    !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value) && [...value].length <= 256
}
