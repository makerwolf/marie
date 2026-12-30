/** A small set of line icons drawn for this app (24 px grid, 1.75 stroke). They are decoration: always hidden from assistive technology, the text next to them says it. */

const PATHS = {
  overview: 'M4 5h7v7H4z M13 5h7v4h-7z M13 11h7v8h-7z M4 14h7v5H4z',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3z M9 8h6 M9 12h6',
  approvals: 'M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z M9 12l2 2 4-4',
  inquiry: 'M4 5h16v11H10l-4 4v-4H4V5z M8 9h8 M8 12h5',
  journal: 'M5 4h14v16H5z M5 9h14 M5 14h14 M10 4v16',
  private: 'M4 8h16v11H4z M4 8l3-4h10l3 4 M15 13.5h5',
  assets: 'M4 8l8-4 8 4-8 4-8-4z M4 12l8 4 8-4 M4 16l8 4 8-4',
  yearEnd: 'M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4 M9 15l2 2 4-4',
  vat: 'M6 18L18 6 M8 8.5a1.5 1.5 0 1 0 0-.01 M16 15.5a1.5 1.5 0 1 0 0-.01',
  bank: 'M3 9l9-5 9 5z M5 9v8 M9.5 9v8 M14.5 9v8 M19 9v8 M3 20h18 M4 17h16',
  invoice: 'M6 3h12v18H6z M9 8h6 M9 12h6 M9 16h3 M15 16h.01',
  estimate: 'M6 3h12v18H6z M9 8h6 M9 12h6 M9 17c1.5-2.2 2.5-2.2 3 0s1.5 1.5 3-.5',
  calculator: 'M6 3h12v18H6z M9 6h6v3H9z M9 13h.01 M12 13h.01 M15 13h.01 M9 17h.01 M12 17h.01 M15 17h.01',
  contacts: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z M3 20c0-3.5 2.7-5.5 6-5.5s6 2 6 5.5 M17 8h4 M17 12h4',
  items: 'M4 8l8-4 8 4v8l-8 4-8-4V8z M4 8l8 4 8-4 M12 12v8',
  agents: 'M5 8h14v11H5z M12 4v4 M9 13h.01 M15 13h.01 M9.5 16.5h5 M3 12v3 M21 12v3',
  settings: 'M4 7h9 M17 7h3 M4 17h3 M11 17h9 M15 4v6 M9 14v6',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M16.5 16.5L21 21',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 11v5 M12 8h.01',
  warning: 'M12 3l10 18H2L12 3z M12 10v5 M12 18h.01',
  error: 'M8 3h8l5 5v8l-5 5H8l-5-5V8l5-5z M12 8v5 M12 16h.01',
  check: 'M4 12.5l5 5L20 6.5',
  copy: 'M8 8h12v12H8z M16 8V4H4v12h4',
  download: 'M12 4v11 M7 11l5 5 5-5 M5 20h14',
  eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  eyeOff: 'M3 3l18 18 M10.6 6.2A9.6 9.6 0 0 1 12 6c6 0 10 6 10 6a17 17 0 0 1-3.2 3.7 M6.4 7.4A16 16 0 0 0 2 12s4 7 10 7c1.6 0 3-.4 4.3-1 M9.9 9.9a3 3 0 0 0 4.2 4.2',
  chevronDown: 'M6 9l6 6 6-6',
  chevronUp: 'M6 15l6-6 6 6',
  signOut: 'M10 4H5v16h5 M15 8l4 4-4 4 M9 12h10',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M12 2v2 M12 20v2 M2 12h2 M20 12h2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M3 12h18 M12 3c3 3 3 15 0 18 M12 3c-3 3-3 15 0 18',
  command: 'M9 6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6z',
  keyboard: 'M3 6h18v12H3z M7 10h.01 M11 10h.01 M15 10h.01 M7 14h10',
  user: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M4 20c0-4 4-6 8-6s8 2 8 6',
  building: 'M5 21V4h9v17 M14 9h5v12 M8 8h3 M8 12h3 M8 16h3 M5 21h14',
  arrowRight: 'M5 12h14 M13 6l6 6-6 6',
  more: 'M5 12h.01 M12 12h.01 M19 12h.01',
  chevronRight: 'M9 6l6 6-6 6',
  chevronLeft: 'M15 6l-6 6 6 6',
  chevronsLeft: 'M12 6l-6 6 6 6 M18 6l-6 6 6 6',
  chevronsRight: 'M6 6l6 6-6 6 M12 6l6 6-6 6',
  calendar: 'M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4',
  layout: 'M4 4h16v16H4z M4 9h16 M9 9v11',
  tag: 'M3 12V4h8l10 10-8 8L3 12z M7.5 8h.01',
  car: 'M4 17v-5l2-5h12l2 5v5H4z M4 12h16 M7 17v2 M17 17v2',
  refresh: 'M20 12a8 8 0 0 1-14 5.3 M4 12a8 8 0 0 1 14-5.3 M18 3v4h-4 M6 21v-4h4',
  scan: 'M4 8V4h4 M16 4h4v4 M20 16v4h-4 M8 20H4v-4 M7 12h10',
  mail: 'M3 6h18v12H3z M3 7l9 6 9-6',
  inbox: 'M4 13l3-8h10l3 8v6H4v-6z M4 13h5l1 2h4l1-2h5',
  scale: 'M12 4v16 M6 20h12 M5 8h14 M5 8l-2 6a3 3 0 0 0 4 0L5 8z M19 8l-2 6a3 3 0 0 0 4 0l-2-6z',
  archive: 'M3 5h18v4H3z M5 9v10h14V9 M10 13h4',
  database: 'M5 6c0-1.7 3.1-3 7-3s7 1.3 7 3-3.1 3-7 3-7-1.3-7-3z M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6 M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3',
  lock: 'M6 11h12v9H6z M8 11V8a4 4 0 0 1 8 0v3 M12 15v2',
  devices: 'M3 5h14v10H3z M7 19h6 M10 15v4 M19 9h3v10h-3z',
  palette: 'M12 3a9 9 0 1 0 0 18c1.5 0 2-1 1.5-2s0-2 1.5-2h2a4 4 0 0 0 4-4c0-5-4.5-10-9-10z M7.5 11h.01 M10 7.5h.01 M15 7.5h.01',
  list: 'M9 6h11 M9 12h11 M9 18h11 M4 6h.01 M4 12h.01 M4 18h.01',
  note: 'M5 4h14v11l-5 5H5z M14 20v-5h5 M8 9h8 M8 12h5',
  history: 'M3 12a9 9 0 1 0 3-6.7 M3 4v5h5 M12 8v4l3 2',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
