const number = new Intl.NumberFormat("en");

export const formatNumber = (value: number): string => number.format(value);

export function formatSize(bytes: number): string {
  if (bytes < 10_000) return `${formatNumber(bytes)} bytes`;
  if (bytes < 10_000_000) return `${formatNumber(Math.round(bytes / 1000))} kB`;
  return `${formatNumber(Math.round(bytes / 1_000_000))} MB`;
}

/** Minutes and seconds, rounded first so that the seconds never show as 60. */
export function formatTime(seconds: number, digits = 3): string {
  const scale = 10 ** digits;
  const units = Math.round(seconds * scale);
  const minutes = Math.floor(units / (60 * scale));
  const rest = ((units - minutes * 60 * scale) / scale).toFixed(digits);
  return `${minutes}:${rest.padStart(digits ? digits + 3 : 2, "0")}`;
}

export const formatCount = (count: number, noun: string): string =>
  `${formatNumber(count)} ${noun}${count === 1 ? "" : "s"}`;
