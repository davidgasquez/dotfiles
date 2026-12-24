// Read the live list on demand: pinned rows, open projects, loaded pages and current sort order.
// Opening the existing link follows exactly the route Pi generated for that row.
export function step(marker: HTMLElement | null, direction: 1 | -1) {
  const rail = marker?.closest("[data-coding-rail]");
  if (!rail) return;
  const rows = Array.from(rail.querySelectorAll<HTMLAnchorElement>(
    '[data-coding-pinned-item] a[data-coding-row][href], [data-coding-item-of="session"] a[data-coding-row][href]',
  ));
  if (!rows.length) return;
  const selected = rail.querySelector('[aria-current="page"]')?.closest('[data-coding-item-of="session"], [data-coding-pinned-item]');
  const index = rows.findIndex(row => row.closest('[data-coding-item-of="session"], [data-coding-pinned-item]') === selected);
  const start = index < 0 && direction < 0 ? 0 : index;
  const target = rows[(start + direction + rows.length) % rows.length];
  if (!target || target === rows[index]) return;
  target.scrollIntoView({ block: "nearest", inline: "nearest" });
  target.click();
}
