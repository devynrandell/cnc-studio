/** The machine's work area in mm, from the machine profile (Settings → Machine). Screens read it when they draw. */
export const bed = { w: 610, h: 460 };
export function setBed(travel: number[] | undefined) {
  if (travel && travel.length >= 2 && travel[0]! > 0 && travel[1]! > 0) { bed.w = travel[0]!; bed.h = travel[1]!; }
}
