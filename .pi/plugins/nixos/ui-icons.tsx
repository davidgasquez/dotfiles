const drawings = {
  overview: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  agents: "M5 6h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z M12 2v4 M8 11v3 M16 11v3",
  fleet: "M4 3h16v6H4z M4 15h16v6H4z M7 6h1 M7 18h1",
  schedule: "M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Z M12 7v5l3 2",
  warning: "M12 3 2 21h20L12 3Z M12 10v4m0 3v.2",

  cpu: "M5 5h14v14H5z M9 9h6v6H9z M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3",
  memory: "M2 6h20v11H2z M6 10v3m4-3v3m4-3v3m4-3v3M5 17v2m4-2v2m6-2v2m4-2v2",
  gpu: "M2 4v15M2 6h20v11H2M6 17v3h9v-3 M10 11.5a3 3 0 1 1-6 0 3 3 0 1 1 6 0 M14 10h4m-4 3h4",
  storage: "M2 14l4-9h12l4 9v5H2z M2 14h20m-5 2.5h1",
  update: "M4 13v6h16v-6 M12 14V3m-5 5 5-5 5 5",
  health: "M2 12h5l3-9 4 18 3-9h5",
  performance: "M4 18a10 10 0 1 1 16 0H4 M12 14l5-6 M12 14v.1",
  review: "M8 7l-6 5 6 5m8-10 6 5-6 5M14 4l-4 16",
  audit: "M12 2l8 3v6q0 7-8 11-8-4-8-11V5z M8 12l3 3 5-6",
  refresh: "M20 5v6h-6 M20 11a8 8 0 1 0-1 5",
  arrow: "M5 19 19 5M6 5h13v13",
  inbox: "M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5z",
  history: "M3 4v6h6M3 10a9 9 0 1 1 2 8 M12 7v5l3 2",
};
export function Icon({ name }: { name: keyof typeof drawings }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width="1.15em"
      height="1.15em"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={drawings[name]} />
    </svg>
  );
}
