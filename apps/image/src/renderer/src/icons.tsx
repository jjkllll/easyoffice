import type { IconKey } from './ribbon'

/** One 24×24 path per ribbon icon; stroked with currentColor by the caller. */
const PATHS: Record<IconKey, string> = {
  open: 'M4 5h6l2 2h8v12H4z',
  saveDown: 'M12 3v12m0 0 4-4m-4 4-4-4M4 19h16',
  undo: 'M4 10h9a5 5 0 1 1 0 10H9M4 10l4-4M4 10l4 4',
  redo: 'M20 10h-9a5 5 0 1 0 0 10h4M20 10l-4-4M20 10l-4 4',
  crop: 'M6 2v16h16M2 6h16v16',
  rotateCw: 'M20 12a8 8 0 1 1-8-8M20 12l-3-3M20 12l-3 3',
  rotateCcw: 'M4 12a8 8 0 1 0 8-8M4 12l3-3M4 12l3 3',
  flipH: 'M12 3v18M7 8 3 12l4 4M17 8l4 4-4 4',
  flipV: 'M3 12h18M8 7l4-4 4 4M8 17l4 4 4-4',
  resize: 'M4 4h10v10H4zM14 14h6v6h-6M4 20h6M20 4v6',
  actual: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  fit: 'M9 3H3v6M15 3h6v6M9 21H3v-6M15 21h6v-6',
  zoomIn: 'M11 8v6M8 11h6M20 20l-4.5-4.5',
  zoomOut: 'M8 11h6M20 20l-4.5-4.5',
  // the same printer outline docs/slides use (a narrower one looked off next to them)
  print: 'M6 9V3.5h12V9M6 17.5H4.5A1.5 1.5 0 0 1 3 16v-5.5A1.5 1.5 0 0 1 4.5 9h15A1.5 1.5 0 0 1 21 10.5V16a1.5 1.5 0 0 1-1.5 1.5H18M6 14h12v6.5H6z',
  adjust: 'M4 6h16M4 12h16M4 18h16M9 4v4M15 10v4M7 16v4',
  brush: 'M4 20c3 1 5-1 5-3M14 4l6 6-8 8-6-6z',
  palette: 'M12 3a9 9 0 1 0 0 18c1.2 0 1.8-.9 1.8-1.8 0-1.6 1.1-2.7 2.7-2.7H18a3 3 0 0 0 3-3A9 9 0 0 0 12 3ZM7.5 9h.01M11 7h.01M15.5 9h.01',
  canvas: 'M3 3h18v18H3zM8 8h8v8H8z',
  layers: 'M12 3 3 8l9 5 9-5-9-5ZM3 13l9 5 9-5',
  compress: 'M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6',
  help: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9.5 9a2.6 2.6 0 1 1 3.4 2.5c-.6.2-.9.8-.9 1.5M12 17h.01',
  trash: 'M4 6h16M9 6V4h6v2M6 6l1 15h10l1-15',
  magic: 'm3 21 9-9M12 3v3M18 6l2-2M21 12h-3M12 21v-3',
  view: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z',
  ai: 'M12 3l2 5 5 2-5 2-2 5-2-5-5-2 5-2z',
}

export function Icon({ name, size = 20 }: { name: IconKey; size?: number }): React.JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d={PATHS[name]}
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
