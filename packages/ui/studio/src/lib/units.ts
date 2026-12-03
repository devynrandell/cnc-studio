/** Unit and time formatting shared by the screens (mm and inches are always shown together). */
export const MM_PER_IN = 25.4;

export function mmToInchString(mm: number): string {
  const sixteenths = Math.round((mm / MM_PER_IN) * 16);
  if (sixteenths > 0 && Math.abs((mm / MM_PER_IN) * 16 - sixteenths) < 0.04) {
    const whole = Math.floor(sixteenths / 16), rem = sixteenths % 16;
    if (rem === 0) return `${whole} in`;
    let n = rem, d = 16;
    while (n % 2 === 0) { n /= 2; d /= 2; }
    return `${whole ? whole + " " : ""}${n}/${d} in`;
  }
  return `${(mm / MM_PER_IN).toFixed(2)} in`;
}
export const fmtMm = (mm: number) => (Math.abs(mm - Math.round(mm)) > 0.05 ? `${mm.toFixed(1)} mm` : `${Math.round(mm)} mm`);
/** '152.4 mm (6 in)' */
export const fmtDual = (mm: number) => `${fmtMm(mm)} (${mmToInchString(mm)})`;

export function fmtTime(s: number): string {
  if (s < 90) return `${Math.round(s)} sec`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  const h = Math.floor(s / 3600);
  return `${h} h ${Math.round((s % 3600) / 60)} min`;
}
