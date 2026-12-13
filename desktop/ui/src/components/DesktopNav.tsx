import { PAGE_TITLES } from "../copy";
import { type Page, toHash } from "../route";

const marks: Partial<Record<Page, string>> = {
  workspaces: "M3 6h7l2 2h9v12H3z M3 11h18",
  agents: "M4 5h16v14H4z M7 9l3 3-3 3 M13 15h4",
  now: "M2 12h5l3-8 4 16 3-8h5",
  jobs: "M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1",
  approvals: "M21 12a9 9 0 1 1-9-9 M8 11l4 4 9-10",
  activity: "M4 11a8 8 0 1 1 2 7 M4 5v6h6 M12 7v6l3 2",
  governance: "M12 3l8 3v5q0 6-8 10-8-4-8-10V6z",
  portfolio: "M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v5H3zM14 15h7v5h-7z",
  helpers: "M15 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4 20a7 6 0 0 1 14 0",
  schedules: "M4 6h16v14H4z M8 3v5M16 3v5M4 11h16M8 15h2",
  plugins: "M9 3v5m6-5v5M6 8h12v4a6 6 0 0 1-12 0zM12 18v3",
  machine: "M3 4h18v13H3zM12 17v4M8 21h8",
  cockpit: "M4 5h16v14H4zM12 5v14M12 12h8",
  settings: "M3 7h5m4 0h9M3 17h10m4 0h4M8 5h4v4H8zM13 15h4v4h-4z",
  connections: "M10 14l4-4M8 10l-3 3a4 4 0 0 0 6 6l3-3M10 8l3-3a4 4 0 0 1 6 6l-3 3",
};
const groups: [string, Page[]][] = [
  ["", ["workspaces", "agents", "schedules", "connections", "settings"]],
  ["Operations", ["now","jobs","approvals","activity","governance"]],
  ["Resources", ["portfolio","helpers","plugins","machine","cockpit"]],
];
export function DesktopNav({ pages, current }: { pages: Page[]; current: Page }) {
  return groups.map(([label, items]) => <div className="nav-group" key={label}>
    {label && <span>{label}</span>}
    {items.filter(page => pages.includes(page)).map(page =>
      <a key={page} href={toHash({page, jobId:null})} aria-current={page === current ? "page" : undefined}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={marks[page]} /></svg>
        {PAGE_TITLES[page]}
      </a>)}
  </div>);
}
