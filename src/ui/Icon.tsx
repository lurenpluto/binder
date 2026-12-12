const paths: Record<string, string> = {
  'align-left': 'M4 5h16M4 10h10M4 15h16M4 20h10',
  'align-center': 'M4 5h16M7 10h10M4 15h16M7 20h10',
  'align-right': 'M4 5h16M10 10h10M4 15h16M10 20h10',
  'align-top': 'M3 4h18M12 20V8m-5 5 5-5 5 5',
  'align-middle': 'M3 12h18M12 2v6m-3-3 3 3 3-3M12 22v-6m-3 3 3-3 3 3',
  'align-bottom': 'M3 20h18M12 4v12m-5-5 5 5 5-5',
  table: 'M3 5a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 9h18M3 14h18M9 9v11M15 9v11',
  plus: 'M12 5v14M5 12h14', search: 'm20 20-5-5M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
  text: 'M5 5h14M12 5v15M8 20h8M5 5v3M19 5v3', image: 'M4 4h16v16H4zM4 16l5-6 5 6 3-3 3 4M16 8h.01',
  more: 'M5 12h.01M12 12h.01M19 12h.01', chevron: 'm8 10 4 4 4-4', close: 'm6 6 12 12M6 18 18 6',
  trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2', check: 'm5 12 4 4L19 6',
  link: 'm10 14 4-4M8 15l-1 1a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0M16 9l1-1a3 3 0 0 1 4 4l-4 4a3 3 0 0 1-4 0',
  undo: 'M5 8h9a6 6 0 0 1 0 12h-3M5 8l4-4M5 8l4 4', redo: 'M19 8h-9a6 6 0 0 0 0 12h3M19 8l-4-4M19 8l-4 4',
  move: 'M12 3v18M3 12h18m-12-6 3-3 3 3m-6 12 3 3 3-3m-9-9-3 3 3 3m12-6 3 3-3 3',
  resize: 'm9 19 10-10m-5 10 5-5', book: 'M5 3h14v18H5zM9 3v18M3 7h4M3 12h4M3 17h4',
  'resize-width': 'M3 12h18m-14-4-4 4 4 4m10-8 4 4-4 4',
  page: 'M6 3h9l4 4v14H6zM14 3v5h5M9 12h7M9 16h5', download: 'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 16v5h16v-5', cloud: 'M7 18a5 5 0 0 1-1-10 6 6 0 0 1 11-1 5 5 0 0 1 0 11M9 13l3 3 5-5',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01', arrow: 'm9 5 7 7-7 7',
}
export function Icon({ name, size = 18 }: { name: string; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] ?? paths.page} /></svg>
}
