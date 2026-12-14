export function line(mark: string, label: string, detail: string, width: number): string {
  return `${mark}  ${label.padEnd(width)}  ${detail}`;
}

export function formatWhen(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeZone: "UTC",
  }).format(date);
}
