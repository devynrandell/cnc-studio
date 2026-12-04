/** Line icons for the HUD theme (stroke = currentColor). Decorative: the label next to each icon names the action. */
type P = { size?: number };
const S = ({ size = 22, children }: P & { children: React.ReactNode }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
export const IconHome = (p: P) => <S {...p}><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></S>;
export const IconDesign = (p: P) => <S {...p}><path d="M4 8l8-4 8 4-8 4z" /><path d="M4 8v8l8 4 8-4V8" /><path d="M12 12v8" /></S>;
export const IconMake = (p: P) => <S {...p}><path d="M4 18c3-6 5-10 8-10s3 6 8 0" /><circle cx="20" cy="8" r="1.6" /><path d="M3 21h18" /></S>;
export const IconMachine = (p: P) => <S {...p}><rect x="3" y="4" width="18" height="12" /><path d="M12 4v6M9 10h6M7 20h10M12 16v4" /></S>;
export const IconTools = (p: P) => <S {...p}><path d="M10 3h4v5h-4z" /><path d="M10 8h4v8l-2 5-2-5z" /><path d="M10 11l4 2M10 14l4 2" /></S>;
export const IconProjects = (p: P) => <S {...p}><path d="M3 6h7l2 2h9v11H3z" /><path d="M3 10h18" /></S>;
export const IconSettings = (p: P) => <S {...p}><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1" /></S>;
export const IconMachines = (p: P) => <S {...p}><rect x="3" y="4" width="8" height="7" /><rect x="13" y="4" width="8" height="7" /><rect x="3" y="13" width="8" height="7" /><path d="M17 14v6M14 17h6" /></S>;
export const IconMic = (p: P) => <S {...p}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></S>;
export const IconDraw = (p: P) => <S {...p}><path d="M4 20l4-1 11-11-3-3L5 16z" /><path d="M14 6l3 3" /></S>;
export const IconPhoto = (p: P) => <S {...p}><rect x="3" y="7" width="18" height="13" /><circle cx="12" cy="13.5" r="3.5" /><path d="M8 7l2-3h4l2 3" /></S>;
export const IconBack = (p: P) => <S {...p}><path d="M15 5l-7 7 7 7" /></S>;
export const Logo = ({ size = 30 }: P) => (
  <svg width={size} height={size} viewBox="0 0 30 30" aria-hidden="true"><polygon points="15,2 27,9 27,21 15,28 3,21 3,9" fill="none" stroke="#3fe0ff" strokeWidth="1.6" /><circle cx="15" cy="15" r="4" fill="#3fe0ff" /></svg>
);
export const IconCad3D = (p: P) => <S {...p}><path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" /><path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" /><circle cx="12" cy="12" r="1.5" /></S>;
