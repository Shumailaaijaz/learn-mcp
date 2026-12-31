/** Numbers and months as the widgets write them. English, like the rest of the screen. */
export const amount = (value: number) => value.toLocaleString("en", { maximumFractionDigits: 2 });
export const short = (value: number) => value.toLocaleString("en", { notation: "compact", maximumFractionDigits: 1 });
export const counted = (count: number, thing: string) => `${amount(count)} ${thing}${count === 1 ? "" : "s"}`;

/** "2026-11" as "Nov 2026" or, where there is little room, "Nov". */
export const monthName = (month: string, withYear = true) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en", { month: "short", timeZone: "UTC", ...(withYear ? { year: "numeric" } : {}) });
