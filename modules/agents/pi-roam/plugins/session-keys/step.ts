// Read the live list on demand: pinned rows, open projects, loaded pages and current sort order.
// Opening the existing link follows exactly the route Pi generated for that row.
export function step(marker: HTMLElement | null, direction: 1 | -1) {
  const rail = marker?.closest("[data-coding-rail]");
  if (!rail) return;
  // Skip hidden links (inline rename) and hidden items inside the rail, not a collapsed rail or closed drawer.
  const item = ':is([data-coding-pinned-item], [data-coding-item-of="session"])';
  const rows = Array.from(rail.querySelectorAll<HTMLAnchorElement>(
    `${item} a[data-coding-row][href]:not([hidden], :scope [hidden] *)`,
  ));
  if (!rows.length) return;
  const selected = rail.querySelector('[aria-current="page"]')?.closest(item);
  const index = rows.findIndex(row => row.closest(item) === selected);
  const start = index < 0 && direction < 0 ? 0 : index;
  const target = rows[(start + direction + rows.length) % rows.length];
  if (!target || target === rows[index]) return;
  target.scrollIntoView({ block: "nearest", inline: "nearest" });
  target.click();
}
