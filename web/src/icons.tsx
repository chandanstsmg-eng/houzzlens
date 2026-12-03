/** Line icons drawn on a 20px grid, 1.6 stroke, so they sit on the text baseline at 14px type. */
const P: Record<string, React.ReactNode> = {
  dashboard: <><rect x="3" y="3" width="6" height="8" rx="1.2" /><rect x="11" y="3" width="6" height="4.5" rx="1.2" /><rect x="11" y="9.5" width="6" height="7.5" rx="1.2" /><rect x="3" y="13" width="6" height="4" rx="1.2" /></>,
  billing: <><path d="M5 2.75h10v14.5l-1.9-1.1-1.6 1.1-1.5-1.1-1.5 1.1-1.6-1.1L5 17.25z" /><path d="M7.75 6.75h4.5M7.75 9.5h4.5M7.75 12.25h2.5" /></>,
  returns: <><path d="M7.5 4.5 4 8l3.5 3.5" /><path d="M4 8h8.25a4 4 0 0 1 0 8H9" /></>,
  bills: <><path d="M5.25 2.75h6.5l3 3v11.5h-9.5z" /><path d="M11.5 2.75V6h3.25M7.75 10h4.5M7.75 13h4.5" /></>,
  inventory: <><path d="M3 6.25 10 3l7 3.25v7.5L10 17l-7-3.25z" /><path d="M3 6.25 10 9.5l7-3.25M10 9.5V17" /></>,
  stockin: <><path d="M10 3v8.5M6.75 8.25 10 11.5l3.25-3.25" /><path d="M3 11.5v4.75h14V11.5" /></>,
  suppliers: <><path d="M2.75 5.25h9v8.5h-9zM11.75 8.25h3l2.5 2.75v2.75h-5.5" /><circle cx="6" cy="14.75" r="1.6" /><circle cx="14.25" cy="14.75" r="1.6" /></>,
  products: <><path d="M3 3h6.25L17 10.75 10.75 17 3 9.25z" /><circle cx="6.5" cy="6.5" r="1.1" /></>,
  prices: <><path d="M6 4h8M6 7.5h8M8.5 4a3.5 3.5 0 0 1 0 7H6l6.25 5.5" /></>,
  expenses: <><rect x="2.75" y="5.25" width="14.5" height="11" rx="1.6" /><path d="M2.75 8.25h14.5M4.5 5.25l8.5-2.5.75 2.5" /><circle cx="13.75" cy="12" r=".9" /></>,
  reports: <><path d="M3 17h14M5.5 14V9.5M10 14V5M14.5 14v-6.5" /></>,
  staff: <><circle cx="7.75" cy="6.75" r="2.75" /><path d="M2.75 16.5a5 5 0 0 1 10 0" /><path d="M13 4.25a2.6 2.6 0 0 1 0 5M14.75 12a4.6 4.6 0 0 1 2.5 4.5" /></>,
  shop: <><path d="M3.25 7.75 4.5 3.5h11l1.25 4.25" /><path d="M3.25 7.75a2.25 2.25 0 0 0 4.5 0 2.25 2.25 0 0 0 4.5 0 2.25 2.25 0 0 0 4.5 0" /><path d="M4.5 10v6.75h11V10M8.25 16.75v-4h3.5v4" /></>,
  bell: <><path d="M5.25 8.25a4.75 4.75 0 0 1 9.5 0c0 4.25 1.75 5.5 1.75 5.5h-13s1.75-1.25 1.75-5.5" /><path d="M8.5 16.5a1.6 1.6 0 0 0 3 0" /></>,
  lock: <><rect x="4" y="8.75" width="12" height="8.5" rx="1.6" /><path d="M6.75 8.75V6.5a3.25 3.25 0 0 1 6.5 0v2.25" /></>,
  search: <><circle cx="8.75" cy="8.75" r="5.25" /><path d="m12.75 12.75 4 4" /></>,
  x: <path d="m5.5 5.5 9 9m0-9-9 9" />,
  minus: <path d="M5 10h10" />,
  plus: <path d="M10 5v10M5 10h10" />,
  trash: <><path d="M3.75 5.5h12.5M8 5.5V3.75h4V5.5M5.5 5.5l.75 11h7.5l.75-11" /></>,
  arrow: <path d="M4 10h12m-4.5-4.5L16 10l-4.5 4.5" />,
  menu: <path d="M3.5 5.5h13M3.5 10h13M3.5 14.5h13" />,
  railClose: <><rect x="2.75" y="3.25" width="14.5" height="13.5" rx="2" /><path d="M7.75 3.25v13.5M13.25 8 11.25 10l2 2" /></>,
  fullscreen: <path d="M3.25 7.5V3.25H7.5M12.5 3.25h4.25V7.5M16.75 12.5v4.25H12.5M7.5 16.75H3.25V12.5" />,
  fullscreenExit: <path d="M7.5 3.25V7.5H3.25M16.75 7.5H12.5V3.25M12.5 16.75V12.5h4.25M3.25 12.5H7.5v4.25" />,
  railOpen: <><rect x="2.75" y="3.25" width="14.5" height="13.5" rx="2" /><path d="M7.75 3.25v13.5M11.25 8l2 2-2 2" /></>,
};

export type IconName = keyof typeof P;

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={'ic' + (className ? ' ' + className : '')} width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {P[name]}
    </svg>
  );
}
