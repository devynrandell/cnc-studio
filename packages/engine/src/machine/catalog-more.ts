// More machines, from hobby kits to industrial production equipment, researched 4 December 2026 from makers' spec pages,
// Easel's partner-machine pages (one page per brand with work area and controller) and dealers' spec sheets. Anything a
// source didn't give falls back to the type's starting profile and is listed in `check`. Also: "Generic" setups by
// controller, so a machine that isn't listed still gets the right G-code dialect and connection in one pick.
import { machinePreset, type ConnMethod, type LaserSettings, type MachineKind, type MachineProfile, type PrinterSettings } from '../library'
import type { CatalogModel } from './catalog'

const inch = (v: number) => Math.round(v * 25.4)
const ft = (v: number) => Math.round(v * 304.8)
const pz = (k: MachineKind) => machinePreset(k).travel_mm[2]!
const EASEL = (brand: string) => `https://easel.com/partners/${brand}/`

// ------------------------------------------------------------------ controllers → how CNC Studio talks to them
type Ctl = 'grbl' | 'fluidnc' | 'masso' | 'mach' | 'uccnc' | 'centroid' | 'wincnc' | 'linuxcnc' | 'fanuc' | 'easel' | 'proprietary'
const CTL: Record<Ctl, { name: string; conn: ConnMethod; post: string; how: string; check?: string }> = {
  grbl: { name: 'GRBL', conn: 'usb-grbl', post: 'grbl', how: 'Connect over USB from the Control screen (GRBL streaming). Works in Chrome or Edge.' },
  fluidnc: { name: 'FluidNC', conn: 'wifi-fluidnc', post: 'grbl', how: 'Sends over Wi-Fi to FluidNC through the CNC Studio Wi-Fi bridge, or connect over USB.' },
  masso: { name: 'MASSO', conn: 'file', post: 'masso', how: 'Download the G-code here (MASSO format) and load it on the MASSO controller from a USB stick or over Wi-Fi.' },
  mach: { name: 'Mach3 / Mach4', conn: 'file', post: 'mach3', how: 'Download the .tap here and open it in Mach3 / Mach4 on the machine\'s PC.' },
  uccnc: { name: 'UCCNC', conn: 'file', post: 'uccnc', how: 'Download the G-code here and open it in UCCNC on the machine\'s PC.' },
  centroid: { name: 'Centroid', conn: 'file', post: 'centroid', how: 'Download the G-code here and load it in Centroid CNC12.' },
  wincnc: { name: 'WinCNC', conn: 'file', post: 'grbl', how: 'Download the G-code here and open it in WinCNC on the machine\'s PC.', check: 'controller dialect (WinCNC reads standard G-code; test in the air first)' },
  linuxcnc: { name: 'LinuxCNC', conn: 'file', post: 'linuxcnc', how: 'Download the .ngc here and open it in LinuxCNC on the machine\'s PC.' },
  fanuc: { name: 'Fanuc-style ISO', conn: 'file', post: 'fanuc', how: 'Download the .nc here (Fanuc-style ISO G-code) and load it on the control from USB or the network. Set tool and work offsets on the machine.' },
  easel: { name: 'Easel (Inventables)', conn: 'file', post: 'grbl', how: 'Download the G-code here and import it into Easel to carve.' },
  proprietary: { name: 'Maker\'s software', conn: 'file', post: 'grbl', how: 'Download the G-code here and load it in the machine\'s own control software.', check: 'controller dialect' },
}

// ------------------------------------------------------------------ CNC routers
type R = [brand: string, model: string, x: number, y: number, z: number | null, specs: string[], ctl: Ctl, current: boolean, source: string, rpm?: [number, number]]
const ROUTER_ROWS: R[] = [
  // SainSmart Genmitsu (Easel partner page)
  ['SainSmart', 'Genmitsu 3018-PROVer', 260, 155, 35, ['775 spindle', 'Desktop'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu 3018-PROVer V2', 290, 180, 40, ['775 spindle', 'Desktop'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu 3020-PRO MAX V2', 300, 205, 78, ['300 W spindle'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu 3020-PRO Ultra', 300, 205, 78, ['710 W trim router'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu 3030-PROVer MAX', 300, 300, 78, ['Desktop'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu 4040 RENO', 400, 400, 76, ['Desktop'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu 4040-PRO', 400, 400, 78, ['75 W spindle'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu 4040-PRO MAX', 400, 400, 78, ['710 W trim router'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu Cubiko', 150, 110, 40, ['75 W spindle', 'Enclosed mini'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu PROVerXL 2x2', 679, 679, 113, ['710 W trim router'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu PROVerXL 4030 V2', 400, 300, 110, ['Linear rails + ball screws'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu PROVerXL 4030S', 400, 300, 120, ['710 W trim router'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu PROVerXL 6060 (4030 expansion)', 600, 600, 110, ['Expansion kit'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu PROVerXL 6050 Plus', 600, 500, 115, ['Linear rails + ball screws'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu PROVerXL 4x4', 1300, 1300, 118, ['Full 4×4 ft'], 'grbl', true, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu 1810-PRO', 180, 100, 45, ['775 spindle'], 'grbl', false, EASEL('sainsmart')],
  ['SainSmart', 'Genmitsu 3020-PRO MAX', 300, 200, 72, ['300 W spindle'], 'grbl', false, EASEL('sainsmart')],
  // FoxAlien
  ['FoxAlien', 'Masuter Pro', 400, 400, 60, ['775 spindle, 10,000 rpm', 'Linear rails'], 'grbl', true, 'https://www.foxalien.com/en-ca/products/cnc-router-masuter-pro', [1000, 10000]],
  ['FoxAlien', 'Masuter 3', 400, 400, null, ['775 spindle, 10,000 rpm'], 'grbl', true, EASEL('fox-alien'), [1000, 10000]],
  ['FoxAlien', 'Masuter 3S', 400, 400, null, ['400 W spindle'], 'grbl', true, EASEL('fox-alien')],
  ['FoxAlien', 'Vasto', 400, 400, null, ['400 W spindle'], 'grbl', true, EASEL('fox-alien')],
  ['FoxAlien', 'Vasto XL', 600, 600, null, ['400 W spindle'], 'grbl', true, EASEL('fox-alien')],
  ['FoxAlien', 'Vasto XXL', 1000, 1000, null, ['400 W spindle'], 'grbl', true, EASEL('fox-alien')],
  ['FoxAlien', 'XE-PRO', 400, 400, null, ['400 W spindle'], 'grbl', true, EASEL('fox-alien')],
  ['FoxAlien', 'XE-Ultra', 840, 840, null, ['Desktop / benchtop'], 'grbl', true, EASEL('fox-alien')],
  ['FoxAlien', 'XE-Ultra Core', 440, 440, null, ['Desktop'], 'grbl', true, EASEL('fox-alien')],
  ['FoxAlien', 'CL-4x4', 1220, 1220, null, ['400 W spindle'], 'grbl', true, EASEL('fox-alien')],
  ['FoxAlien', '4040-XE', 400, 400, 55, ['300 W spindle, NEMA 23'], 'grbl', false, EASEL('fox-alien')],
  ['FoxAlien', '3018-SE V2', 278, 157, null, ['60 W 775 spindle, 8,000 rpm'], 'grbl', false, EASEL('fox-alien'), [1000, 8000]],
  ['FoxAlien', 'Masuter 4040', 400, 380, null, ['775 spindle, 10,000 rpm'], 'grbl', false, EASEL('fox-alien'), [1000, 10000]],
  // MillRight
  ['MillRight CNC', 'Carve King 2', inch(17.25), inch(17.25), inch(4), ['Makita router mount'], 'grbl', true, EASEL('millright-cnc')],
  ['MillRight CNC', 'Mega V Pro', 494, 500, 152, ['MASSO G3 Touch controller'], 'masso', true, EASEL('millright-cnc')],
  ['MillRight CNC', 'Mega V2', inch(19), inch(19), inch(5.25), ['GRBL or MASSO controller'], 'grbl', true, EASEL('millright-cnc')],
  ['MillRight CNC', 'Mega V2 Full Sheet', inch(97), inch(50), inch(5.25), ['GRBL or MASSO controller', 'Full 4×8 sheet'], 'grbl', true, EASEL('millright-cnc')],
  ['MillRight CNC', 'Power Route Max', 1275, 1275, 158, ['GRBL or MASSO controller'], 'grbl', true, EASEL('millright-cnc')],
  ['MillRight CNC', 'Power Route Plus', 630, 630, 120, ['GRBL or MASSO controller'], 'grbl', true, EASEL('millright-cnc')],
  ['MillRight CNC', 'Carve King', inch(17), inch(17), inch(4), ['Desktop'], 'grbl', false, EASEL('millright-cnc')],
  ['MillRight CNC', 'Carve King 2 Mini', inch(8), inch(9), inch(4), ['Makita router'], 'grbl', false, EASEL('millright-cnc')],
  ['MillRight CNC', 'M3', 260, 260, 50, ['Makita router'], 'grbl', false, EASEL('millright-cnc')],
  ['MillRight CNC', 'Mega V / Mega V XL', 485, 500, 95, ['1.25 HP Makita RT0701C'], 'grbl', false, EASEL('millright-cnc')],
  ['MillRight CNC', 'Mega V XXL', 1270, 1270, 95, ['1.25 HP Makita RT0701C'], 'grbl', false, EASEL('millright-cnc')],
  ['MillRight CNC', 'Power Route', inch(25), inch(25), inch(5), ['2.25 HP DeWalt DWP618'], 'grbl', false, EASEL('millright-cnc')],
  ['MillRight CNC', 'Power Route XL', 1300, 1275, 128, ['2.25 HP DeWalt DWP618'], 'grbl', false, EASEL('millright-cnc')],
  // OpenBuilds (BlackBox runs grblHAL)
  ['OpenBuilds', 'C-Beam Machine Compact', 300, 280, 32, ['BlackBox controller', 'Bring your own router'], 'grbl', false, EASEL('openbuilds')],
  ['OpenBuilds', 'C-Beam Machine XLarge', 750, 330, null, ['BlackBox controller'], 'grbl', false, EASEL('openbuilds')],
  ['OpenBuilds', 'LEAD CNC 1010', 730, 810, 100, ['BlackBox X32 controller'], 'grbl', false, EASEL('openbuilds')],
  ['OpenBuilds', 'LEAD CNC 1515', 1170, 1250, 90, ['BlackBox X32 controller'], 'grbl', false, EASEL('openbuilds')],
  ['OpenBuilds', 'MiniMill', 120, 180, 80, ['BlackBox controller'], 'grbl', false, EASEL('openbuilds')],
  ['OpenBuilds', 'Sphinx 1050', 884, 325, 85, ['BlackBox controller'], 'grbl', false, EASEL('openbuilds')],
  ['OpenBuilds', 'Sphinx 55', 333, 325, 85, ['BlackBox controller'], 'grbl', false, EASEL('openbuilds')],
  ['OpenBuilds', 'WorkBee 1010', 824, 780, 122, ['BlackBox controller'], 'grbl', false, EASEL('openbuilds')],
  ['OpenBuilds', 'WorkBee 1050', 325, 760, 122, ['BlackBox controller'], 'grbl', false, EASEL('openbuilds')],
  ['OpenBuilds', 'WorkBee 1510', 824, 1280, 76, ['BlackBox controller'], 'grbl', false, EASEL('openbuilds')],
  // Bob's CNC
  ['Bob\'s CNC', 'KL733', 915, 915, 127, ['Benchtop'], 'grbl', true, EASEL('bobs-cnc')],
  ['Bob\'s CNC', 'KL744', 1219, 1219, 127, ['Benchtop, 4×4 ft'], 'grbl', true, EASEL('bobs-cnc')],
  ['Bob\'s CNC', 'Quantum', 610, 610, 98, ['Makita router'], 'grbl', true, EASEL('bobs-cnc')],
  ['Bob\'s CNC', 'Quantum Max', 1283, 610, 98, ['Benchtop'], 'grbl', true, EASEL('bobs-cnc')],
  ['Bob\'s CNC', 'Quantum Mini', 407, 407, 98, ['Makita router'], 'grbl', true, EASEL('bobs-cnc')],
  ['Bob\'s CNC', 'Evolution 3', 457, 406, 85, ['Makita router'], 'grbl', false, EASEL('bobs-cnc')],
  ['Bob\'s CNC', 'Evolution 4', 610, 610, 85, ['Benchtop'], 'grbl', false, EASEL('bobs-cnc')],
  // CNC4Newbie
  ['CNC4Newbie', 'C4N4824TK', inch(50), inch(26), inch(6), ['GeckoDrive G540'], 'uccnc', true, EASEL('cnc4newbies')],
  ['CNC4Newbie', 'C4N4836TK', inch(50), inch(38), inch(6), ['GeckoDrive G540'], 'uccnc', true, EASEL('cnc4newbies')],
  ['CNC4Newbie', 'C4N4848TK', inch(50), inch(50), inch(6), ['GeckoDrive G540'], 'uccnc', true, EASEL('cnc4newbies')],
  ['CNC4Newbie', 'HSNC 2424', inch(26), inch(26), inch(7), ['UC100 / UCCNC or MASSO'], 'uccnc', true, EASEL('cnc4newbies')],
  ['CNC4Newbie', 'New-Carve 500', inch(15.75), inch(14.5), inch(7), ['GRBL'], 'grbl', true, EASEL('cnc4newbies')],
  ['CNC4Newbie', 'PRO 60120RP', inch(62), inch(122), inch(8), ['Gecko G540 or other controller'], 'uccnc', true, EASEL('cnc4newbies')],
  ['CNC4Newbie', 'PRO4848BL', inch(50), inch(50), inch(6), ['GeckoDrive G540'], 'uccnc', true, EASEL('cnc4newbies')],
  ['CNC4Newbie', 'PRO4824RP', inch(50), inch(25), inch(8), ['G540, UC100, UCCNC or MASSO'], 'uccnc', true, EASEL('cnc4newbies')],
  ['CNC4Newbie', 'Upshot Mill 5×8', inch(50), inch(98), null, ['Full sheet'], 'uccnc', true, EASEL('cnc4newbies')],
  ['CNC4Newbie', 'C4NminiTK', inch(11.125), inch(12), inch(7), ['Mini kit'], 'uccnc', false, EASEL('cnc4newbies')],
  // Two Trees, VEVOR, Lunyee, YoraHome, NymoLabs, AnoleX, CRON, BlueCarve, Maslow, Meissa
  ['Two Trees', 'TTC-H40', 1000, 1000, 100, ['Benchtop'], 'grbl', true, EASEL('twotrees')],
  ['Two Trees', 'TTC3018', 300, 180, 40, ['Desktop'], 'grbl', true, EASEL('twotrees')],
  ['Two Trees', 'TTC3018 Pro', 300, 180, 40, ['Desktop'], 'grbl', true, EASEL('twotrees')],
  ['Two Trees', 'TTC450', 460, 460, 80, ['8,000 rpm spindle'], 'grbl', true, EASEL('twotrees'), [1000, 8000]],
  ['Two Trees', 'TTC450 Pro', 460, 460, 80, ['775 spindle'], 'grbl', true, EASEL('twotrees')],
  ['Two Trees', 'TTC450 Ultra', 460, 460, 100, ['500 W spindle'], 'grbl', true, EASEL('twotrees')],
  ['Two Trees', 'TTC6050', 600, 500, 100, ['500 W spindle'], 'grbl', true, EASEL('twotrees')],
  ['VEVOR', '3018 (500 W)', 300, 180, 80, ['500 W spindle'], 'grbl', true, EASEL('vevor')],
  ['VEVOR', '3018 (60 W)', 300, 180, 40, ['60 W spindle'], 'grbl', true, EASEL('vevor')],
  ['VEVOR', '4040 (100 W)', 400, 400, 95, ['100 W spindle'], 'grbl', true, EASEL('vevor')],
  ['VEVOR', '4040 (500 W)', 400, 400, 95, ['500 W spindle'], 'grbl', true, EASEL('vevor')],
  ['VEVOR', 'CNC Router 300 W', 400, 400, 60, ['300 W spindle'], 'grbl', true, EASEL('vevor')],
  ['VEVOR', 'CNC Router 120 W', 300, 200, 72, ['120 W spindle'], 'grbl', false, EASEL('vevor')],
  ['Lunyee', '3018 Pro Max', 300, 180, 80, ['500 W spindle'], 'grbl', true, EASEL('lunyee')],
  ['Lunyee', '3018 Pro Ultra', 300, 180, 80, ['500 W spindle'], 'grbl', true, EASEL('lunyee')],
  ['Lunyee', '4040 Pro', 400, 400, 90, ['100 W spindle'], 'grbl', true, EASEL('lunyee')],
  ['Lunyee', '4040 Turbo', 400, 400, 110, ['500 W spindle'], 'grbl', true, EASEL('lunyee')],
  ['Lunyee', 'CNC 1325 Pro', 1300, 2500, 200, ['Full sheet, Mach3 controller'], 'mach', true, EASEL('lunyee')],
  ['YoraHome', 'CNC Router 3018-Pro', 300, 180, 40, ['775 spindle'], 'grbl', true, EASEL('yorahome')],
  ['YoraHome', 'CrossRiver 6060', 600, 600, null, ['Benchtop'], 'grbl', true, EASEL('yorahome')],
  ['YoraHome', 'SilverBack 1X1M', 1000, 1000, 100, ['500 W spindle'], 'grbl', true, EASEL('yorahome')],
  ['YoraHome', 'SilverBack 6060', 600, 600, 100, ['Benchtop'], 'grbl', true, EASEL('yorahome')],
  ['YoraHome', 'Mandrill 3036', 300, 360, 50, ['300 W spindle'], 'grbl', false, EASEL('yorahome')],
  ['NymoLabs', 'NBS-1290 Ultra', 1238, 928, 118, ['2.2 kW spindle'], 'grbl', true, EASEL('nymolabs')],
  ['NymoLabs', 'NBS-6040', 610, 410, 120, ['710 W trim router'], 'grbl', true, EASEL('nymolabs')],
  ['NymoLabs', 'NBS-6050 PRO', 615, 504, 117, ['710 W trim router'], 'grbl', true, EASEL('nymolabs')],
  ['NymoLabs', 'NBS-6050 Ultra', 615, 504, 117, ['2.2 kW spindle'], 'grbl', true, EASEL('nymolabs')],
  ['NymoLabs', 'NBX-5040', 508, 408, 97, ['710 W trim router'], 'grbl', true, EASEL('nymolabs')],
  ['AnoleX', '3060-Evo Max', 300, 600, 73, ['800 W trim router'], 'grbl', true, EASEL('anolex')],
  ['AnoleX', 'RX6040', 600, 400, 130, ['1.5 kW spindle'], 'grbl', true, EASEL('anolex')],
  ['AnoleX', '3020-Evo', 287, 196, 73, ['300 W spindle'], 'grbl', false, EASEL('anolex')],
  ['AnoleX', '3030-Evo Pro', 287, 300, 73, ['300 W spindle'], 'grbl', false, EASEL('anolex')],
  ['AnoleX', '3060-Evo Pro', 287, 600, 73, ['Benchtop'], 'grbl', false, EASEL('anolex')],
  ['CRON Craft', 'Small', 400, 250, 50, ['Desktop'], 'grbl', true, EASEL('croncraft')],
  ['CRON Craft', 'Medium', 400, 630, 50, ['Desktop'], 'grbl', true, EASEL('croncraft')],
  ['CRON Craft', 'Large', 400, 1000, 50, ['Desktop'], 'grbl', true, EASEL('croncraft')],
  ['BlueCarve', 'Full Sheet Trax', 1500, 3000, null, ['FluidNC controller'], 'fluidnc', true, EASEL('blue-carve')],
  ['BlueCarve', 'Turbo 1000', 1000, 1000, null, ['FluidNC controller', 'Sold in four bed sizes'], 'fluidnc', true, EASEL('blue-carve')],
  ['BlueCarve', 'Bluey v2', 1000, 1000, null, ['GRBL'], 'grbl', false, EASEL('blue-carve')],
  ['Maslow', 'Maslow 4.1', ft(8), ft(4), null, ['Cable-driven, 4×8 ft', 'Bring your own router'], 'fluidnc', true, EASEL('maslow')],
  ['Maslow', 'Maslow M2', ft(8), ft(4), null, ['Vertical, 4×8 ft'], 'grbl', true, EASEL('maslow')],
  ['Maslow', 'Maslow (original kit)', ft(8), ft(4), null, ['Vertical, 4×8 ft'], 'proprietary', false, EASEL('maslow')],
  ['Meissa CNC', 'Meissa 3', inch(20.5), inch(14), inch(2.5), ['Arduino UNO (GRBL)'], 'grbl', true, EASEL('meissa-cnc')],
  // Sienci, Carbide 3D, Inventables extras
  ['Sienci Labs', 'LongMill (original) 12×12', 307, 345, null, ['Lead screws', 'GRBL'], 'grbl', false, EASEL('sienci-labs')],
  ['Sienci Labs', 'LongMill Benchtop MK2.5 12×30', inch(32), inch(14), inch(4.9), ['65 mm router mount'], 'grbl', false, EASEL('sienci-labs')],
  ['Carbide 3D', 'Shapeoko 4 (standard)', inch(17.5), inch(17.5), inch(4), ['Belt drive', 'Carbide Motion (GRBL)'], 'grbl', true, EASEL('carbide-3d')],
  ['Carbide 3D', 'Shapeoko Pro (standard)', inch(17.5), inch(17.5), inch(4), ['Belt drive, linear rails', 'Carbide Motion (GRBL)'], 'grbl', true, EASEL('carbide-3d')],
  ['Carbide 3D', 'Shapeoko HDM V3', 690, 610, 145, ['Ball screws, linear rails', 'Carbide Motion (GRBL)'], 'grbl', true, EASEL('carbide-3d')],
  ['Carbide 3D', 'Shapeoko 3 (standard)', inch(16), inch(16), inch(3), ['Bring your own router', 'Carbide Motion (GRBL)'], 'grbl', false, EASEL('carbide-3d')],
  ['Inventables', 'X-Carve Pro 4×4', inch(48), inch(48), inch(4), ['2 HP (1.5 kW) VFD spindle, ER16', '25 mm ball screws'], 'easel', true, 'https://easel.com/partners/machines/inventables-x-carve-pro', [8000, 24000]],
  ['Inventables', 'X-Carve Pro 4×2', inch(48), inch(24), inch(4), ['2 HP (1.5 kW) VFD spindle, ER16', '25 mm ball screws'], 'easel', true, 'https://easel.com/partners/machines/inventables-x-carve-pro', [8000, 24000]],
  ['Inventables', 'X-Carve (2021)', inch(29.5), inch(29.5), inch(4.5), ['1.25 HP Makita router', 'GRBL'], 'grbl', false, 'https://www.matterhackers.com/store/l/inventables-x-carve-1000/sk/MMY5K70W', [10000, 30000]],
  ['Inventables', 'X-Carve (original)', 250, 250, 65, ['DeWalt router', 'GRBL'], 'grbl', false, EASEL('x-carve-pro')],
  ['Inventables', 'Carvey', 290, 200, 70, ['300 W DC spindle', 'Enclosed, runs from Easel'], 'easel', false, EASEL('x-carve-pro')],
  // Industrial / production routers
  ['Laguna Tools', 'SmartShop M 4×8', inch(49), inch(97), inch(10), ['6 HP HSD spindle, 8-position ATC', 'Up to 600 IPM rapids'], 'proprietary', true, 'https://lagunatools.com/smartshop-series/', [5000, 24000]],
  ['Laguna Tools', 'SmartShop 2 4×8', inch(48), inch(96), inch(10), ['11–12 HP HSD spindle, 8-position ATC', 'Vacuum table'], 'proprietary', true, 'https://www.directindustry.com/prod/laguna-tools/product-116221-1824373.html', [5000, 24000]],
  ['Laguna Tools', 'SmartShop 2 5×10', inch(60), inch(120), inch(9.5), ['11–12 HP HSD spindle, 8-position ATC', 'Vacuum table'], 'proprietary', true, 'https://www.machinetools.com/en/for-sale/751514-laguna-tools-smartshop-ii-routers', [5000, 24000]],
  ['Laguna Tools', 'Swift 4×4', inch(48), inch(48), null, ['3 HP liquid-cooled spindle', '7.5 in gantry height'], 'proprietary', true, 'https://lagunatools.com/cnc/swift-series/standard/', [6000, 24000]],
  ['Laguna Tools', 'Swift 4×8', inch(48), inch(96), null, ['3 HP liquid-cooled spindle', '7.5 in gantry height'], 'proprietary', true, 'https://lagunatools.com/cnc/swift-series/standard/', [6000, 24000]],
  ['Laguna Tools', 'Swift 5×10', inch(60), inch(120), null, ['3 HP liquid-cooled spindle', '7.5 in gantry height'], 'proprietary', true, 'https://lagunatools.com/cnc/swift-series/standard/', [6000, 24000]],
  ['CAMaster', 'Stinger I', inch(25), inch(36), inch(5), ['Benchtop, welded steel', 'WinCNC control'], 'wincnc', true, 'https://en.industryarena.com/forum/camaster-stinger--116062.html'],
  ['CAMaster', 'Stinger II 4×4', inch(49), inch(49), inch(8), ['7 in bridge clearance', 'WinCNC control'], 'wincnc', true, 'https://www.kdmachinery.com/?p=212023'],
  ['CAMaster', 'Stinger III', inch(49), inch(97), null, ['Industrial, 4×8 ft', 'WinCNC control'], 'wincnc', true, 'https://www.plantautomation-technology.com/products/camaster-inc/stinger-series'],
  ['Thermwood', 'Model 63 5×10', ft(5), ft(10), inch(24), ['12 HP HSD spindle, moving gantry', 'Extended Z'], 'fanuc', true, 'https://www.thermwood.com/model-63.htm', [3000, 24000]],
  ['Thermwood', 'Model 63 5×20', ft(5), ft(20), inch(24), ['12 HP HSD spindle, moving gantry', 'Extended Z'], 'fanuc', true, 'https://www.thermwood.com/model-63.htm', [3000, 24000]],
  ['Thermwood', 'Model 63 5×40', ft(5), ft(40), inch(24), ['12 HP HSD spindle, moving gantry', 'Extended Z'], 'fanuc', true, 'https://www.thermwood.com/model-63.htm', [3000, 24000]],
  ['Thermwood', 'Model 67 5×10', ft(5), ft(10), null, ['Single table'], 'fanuc', true, 'https://www.thermwood.com/brochures/one-sheeters/Model67_single%20Flyer.pdf'],
  ['MultiCam', '5000 Series 5×10', ft(5), ft(10), inch(17), ['5.5–20 HP spindle, 3,000 IPM rapids', '8 in Z clearance'], 'fanuc', true, 'https://www.multicam.com/en/testing/cnc-routers/5000-series-new'],
  ['MultiCam', '7000 Series 5×10', ft(5), ft(10), inch(17), ['Heavy-duty, 3,500 IPM slew', '8 in Z clearance'], 'fanuc', true, 'https://wtp.hoechsmann.com/it/lexikon/pdf/muc_7000_series_2020.pdf'],
  ['MultiCam', '3000 Series 4×8', inch(80), inch(122), inch(12), ['Rack & pinion', 'Production router'], 'fanuc', false, 'https://www.machinetools.com/en/for-sale/605099-multicam-3000-series-routers'],
  ['MultiCam', '1000 Series 5×10', ft(5), ft(10), inch(12), ['4 HP spindle, 24,000 rpm'], 'fanuc', true, 'https://www.machinetools.com/en/for-sale/brand_name/MULTICAM', [6000, 24000]],
  ...([[2465, 1260], [3765, 1260], [3100, 1560], [3765, 1560], [3765, 1875], [3100, 2205], [4300, 2205]] as [number, number][]).map(([x, y]): R =>
    ['Biesse', `Rover Multi Go N G ${x}×${y}`, x, y, 200, ['Nesting machining centre, HSD spindle', '200 mm max workpiece clearance'], 'proprietary', true, 'https://www.biesse.com/na/wood/cnc-work-centres/rover-k-ft']),
  // more production routers
  ['Next Wave CNC', 'SHARK HD520', inch(25), inch(50), inch(7), ['Linear rails, 28 × 63 in table', 'Pendant controller, VCarve Pro included'], 'proprietary', true, 'https://www.nextwavecnc.com/shark-hd520'],
  ['ShopSabre', 'RC8', inch(97), inch(51), inch(9), ['8 in Z clearance, 1,500 IPM rapids', 'Closed-loop drives'], 'wincnc', true, 'https://surplusrecord.com/listing/stepcraft-m-1000-cnc-router-38-5-x56-8-x7-6-work-area-2023-1053970/'],
  ['Techno CNC', 'LC Series 3024', inch(30), inch(24), inch(8.9), ['Tabletop, closed-loop servos', '250 IPM max'], 'proprietary', true, 'https://directory.newequipment.com/classified/tabletop-cnc-router-216641.html'],
  ['Techno CNC', 'LC Series 60120', inch(60), inch(120), inch(14.25), ['10–12 HP spindle, 8-position ATC', '12 in gantry clearance'], 'proprietary', true, 'https://www.surplusrecord.com/listing/techno-new-generation-lc-series-60120-cnc-router-60-x-120-y-14-1-4-z-6k-24k-rpm-10-hp-12-gantry-clearance-iso-30-8-tool-796387/', [6000, 24000]],
  ['Techno CNC', 'HD Series 60120', inch(60), inch(120), null, ['HSD 4 HP spindle', 'Hand-held pendant control'], 'proprietary', true, 'https://surplusrecord.com/listing/techno-hd-series-60120-cnc-router-5-x-10-brushless-motor-hsd-4hp-spindle-474570/'],
  ['SCM', 'Morbidelli M100', 3110, 1320, 180, ['Panel machining centre, drilling head', '180 mm over suction cups'], 'proprietary', true, 'https://www.machineseeker.nz/Haendler/71120/devitrum-szczecin'],
  ['SCM', 'Morbidelli M200F', 3710, 1620, null, ['5-axis, 24,000 rpm (CNC Studio cuts 3-axis)'], 'proprietary', true, 'https://www.machineseeker.com/Haendler/3126326/gm-construct-bv-almere', [6000, 24000]],
  ['SCM', 'Morbidelli N100', 2486, 1255, 150, ['Nesting machining centre'], 'proprietary', true, 'https://www.machineseeker.nz/MC-with-flat-or-grid-table/ci-2075?kd=42127'],
  ['SCM', 'Record 125 N', 3400, 1720, 400, ['3-axis machining centre, 18,000 rpm'], 'proprietary', false, 'https://www.machineseeker.co.uk/MC-with-flat-or-grid-table/ci-2075?page=2', [6000, 18000]],
  ['SCM', 'Accord 40 fx', 6360, 1905, 350, ['5-axis machining centre (CNC Studio cuts 3-axis)'], 'proprietary', true, 'https://www.machineseeker.com/MC-with-flat-or-grid-table/ci-2075?page=2'],
]
const router = ([brand, model, x, y, z, specs, ctl, current, source, rpm]: R): CatalogModel => {
  const c = CTL[ctl]
  const check = [...(z === null ? ['Z travel'] : []), ...(rpm ? [] : ['spindle speed range']), ...(c.check ? [c.check] : [])]
  const profile: Partial<MachineProfile> = { spindle_rpm: rpm ?? (specs.some(s => /775|60 W|75 W|100 W|120 W/.test(s)) ? [1000, 10000] : [10000, 30000]) }
  if (ctl === 'proprietary' || ctl === 'fanuc') Object.assign(profile, { max_shank_mm: 12.7 })
  return { id: `${brand}-${model}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), brand, model, kind: 'router', current, travel_mm: [x, y, z ?? pz('router')], specs,
    controller: ctl === 'grbl' && /BlackBox|MASSO|Carbide/.test(specs.join()) ? specs.find(s => /BlackBox|Carbide/.test(s))?.replace(/ controller/, '') ?? c.name : c.name,
    connection: c.conn, post: c.post, how: c.how, profile, check: check.length ? check : undefined, source }
}

// ------------------------------------------------------------------ CNC mills
type M = [brand: string, model: string, t: [number, number, number] | null, specs: string[], ctl: Ctl, rpm: [number, number] | null, source: string, current?: boolean, extra?: string[]]
const MILL_ROWS: M[] = [
  ['Haas', 'VF-2YT', [762, 508, 508], ['8,100 rpm 40-taper, 30 hp', 'Extended Y'], 'fanuc', [100, 8100], 'https://www.haas.co.uk/wp-content/uploads/2026/02/Haas-CNC-Guide-Issue-18.pdf'],
  ['Haas', 'VF-7SS', [2134, 813, 762], ['Super-speed, 12,000 rpm', '30+1 side-mount tool changer'], 'fanuc', [100, 12000], 'https://www.haas.co.uk/wp-content/uploads/2026/02/Haas-CNC-Guide-Issue-18.pdf'],
  ['Haas', 'VF-14', [3810, 1016, 762], ['8,100 rpm 40-taper, 30 hp', 'Largest VF'], 'fanuc', [100, 8100], 'https://haas.co.uk/wp-content/uploads/2025/01/Haas-CNC-Guide-Issue-16-1.pdf'],
  ['Haas', 'DT-1', [508, 406, 394], ['Drill/tap/mill, BT30, 10,000 rpm', '20+1 tool changer'], 'fanuc', [100, 10000], 'https://www.haas.co.uk/wp-content/uploads/2022/01/HAAS-CNC-Guide-Issue-No-9.pdf'],
  ['Haas', 'DT-2', [711, 406, 394], ['Drill/tap/mill, BT30, 10,000 rpm', '20+1 tool changer'], 'fanuc', [100, 10000], 'https://www.haascnc.com/machines/vertical-mills/drill-tap-mill/models/dt-2.html'],
  ['Haas', 'CM-1', [inch(12), inch(10), inch(12)], ['Compact mill, 30,000 rpm, 5 hp'], 'fanuc', [1000, 30000], 'https://www.techspex.com/builders/haas-automation(2501)'],
  ['Tormach', 'PCNC 440', [inch(10), inch(6.25), inch(10)], ['Benchtop, PathPilot'], 'linuxcnc', null, 'https://www.tormach.com/pcnc-440/'],
  ['Langmuir Systems', 'MR-1', [inch(22.8), inch(21.8), inch(6)], ['Gantry mill for steel and aluminum', '+2 in bonus Z travel'], 'proprietary', null, 'https://langmuirsystems.com/mr1'],
  ['Bantam Tools', 'Desktop CNC Milling Machine', [inch(9), inch(7), inch(3.3)], ['28,000 rpm spindle, enclosed', 'Bantam Tools software'], 'proprietary', [2000, 28000], 'https://MatterHackers.com/store/l/bantam-tools-desktop-cnc-milling-machine/sk/MQQTYW01'],
  ['Carbide 3D', 'Nomad 3', [inch(8), inch(8), inch(3)], ['130 W brushless spindle, enclosed', 'Carbide Motion (GRBL)'], 'grbl', null, EASEL('carbide-3d')],
  ['Pocket NC', 'V2 (5-axis)', [inch(4.55), inch(5), inch(3.55)], ['Desktop 5-axis (CNC Studio cuts 3-axis)', 'LinuxCNC'], 'linuxcnc', null, 'https://www.mcmaster.com/products/cnc-mills'],
  ['FANUC', 'ROBODRILL α-D21SiB5 Plus', [300, 300, 330], ['BT30, 10,000 / 24,000 rpm spindle', '21 tools, 54 m/min rapids'], 'fanuc', [100, 10000], 'https://www.fanucamerica.com/products/robodrill/a-d21sib5adv-plus'],
  ['FANUC', 'ROBODRILL α-D21MiB5 Plus', [500, 400, 330], ['BT30, 10,000 / 24,000 rpm spindle', '21 tools, 54 m/min rapids'], 'fanuc', [100, 10000], 'https://www.fanucamerica.com/products/robodrill/a-d21mib5-plus'],
  ['FANUC', 'ROBODRILL α-D21LiB5 Plus', [700, 400, 330], ['BT30, 10,000 / 24,000 rpm spindle', '21 tools'], 'fanuc', [100, 10000], 'https://www.fanucamerica.com/products/robodrill/a-d21lib5-plus'],
  ['Brother', 'SPEEDIO S300Xd2', [300, 450, 300], ['BT30, 12,000 rpm standard', '28-tool magazine'], 'fanuc', [100, 12000], 'https://machinetool.global.brother/all-products/sxd2/s700xd2'],
  ['Brother', 'SPEEDIO S500Xd2', [500, 450, 300], ['BT30, 12,000 rpm standard', '28-tool magazine'], 'fanuc', [100, 12000], 'https://machinetool.global.brother/all-products/sxd2/s700xd2'],
  ['Brother', 'SPEEDIO S700Xd2', [700, 450, 300], ['BT30, 12,000 rpm standard', '28-tool magazine (Z 380 optional)'], 'fanuc', [100, 12000], 'https://machinetool.global.brother/all-products/sxd2/s700xd2'],
  ['Mazak', 'VCN-500', [800, 500, 550], ['40-taper, 15,000 rpm', 'MAZATROL SmoothG (EIA/ISO programs)'], 'fanuc', [100, 15000], 'https://discover.mazak.com/vertical-machining/'],
  ['Mazak', 'VCN-600', null, ['X 1,050 / Y 600 mm', 'MAZATROL SmoothG (EIA/ISO programs)'], 'fanuc', null, 'https://discover.mazak.com/vertical-machining/'],
  ['Okuma', 'GENOS M560-V', [1050, 560, 460], ['CAT40 Big-Plus, 30 hp', 'OSP control'], 'fanuc', null, 'https://www.okuma.com/files/documents/genos_m_e__a___17__300_mar2020.pdf'],
  ['Okuma', 'GENOS M460V-5AX', [762, 460, 460], ['5-axis trunnion, 15,000 rpm (CNC Studio cuts 3-axis)', 'OSP control'], 'fanuc', [100, 15000], 'https://www.okuma.com/genos-m460v-5ax'],
  ['Okuma', 'GENOS M560V-5AX', [inch(41.34), inch(22.05), inch(18.11)], ['5-axis, 15,000 rpm, 30 hp (CNC Studio cuts 3-axis)', 'OSP-P500 control'], 'fanuc', [100, 15000], 'https://www.okuma.com/products/genos-m560v-5ax'],
  ['Hurco', 'VM10i', [660, 406, 508], ['CAT40, 12,000 rpm', 'WinMax control (ISNC G-code)'], 'fanuc', [100, 12000], 'https://hurco.com/products/3-axis-machining-centers/vm/vm10'],
  ['Hurco', 'VM20i', [1016, 508, 508], ['SK40, 10,000–12,000 rpm', 'WinMax control (ISNC G-code)'], 'fanuc', [100, 12000], 'https://www.directindustry.com/prod/hurco-gmbh-werkzeugmaschinen/product-5650-1960314.html'],
  ['Hurco', 'VM30i', [1270, 508, 508], ['CAT40, 12,000 rpm, 20 hp', 'WinMax control (ISNC G-code)'], 'fanuc', [100, 12000], 'https://www.machinetools.com/en/for-sale/753677-hurco-vm30i-vertical-machining-centers'],
  ['DN Solutions', 'DNM 4500', [800, 450, 510], ['BT40, 8,000 or 12,000 rpm', 'Fanuc, Siemens or Heidenhain control'], 'fanuc', [100, 12000], 'https://mmsonline.com/products/vmcs-feature-larger-working-envelope-same-footprint'],
  ['DN Solutions', 'DNM 5700', [1050, 570, 510], ['BT40 Big-Plus, 12,000 rpm, 18.5 kW'], 'fanuc', [100, 12000], 'https://www.machineryhouse.com.au/print?code=m8414'],
  ['DN Solutions', 'DNM 6700', [1300, 670, 625], ['BT40 Big-Plus, 12,000 rpm, 18.5 kW'], 'fanuc', [100, 12000], 'https://www.machineryhouse.com.au/print?code=m8434'],
  ['DN Solutions', 'DEM 4000', [550, 400, 450], ['Compact VMC, 8,000 rpm'], 'fanuc', [100, 8000], 'https://www.millscnc.co.uk/product/dem-4000/'],
  ['Makino', 'PS65', [660, 510, 460], ['CAT40, 14,000 rpm', '30-tool ATC'], 'fanuc', [100, 14000], 'https://www.newequipment.com/home/product/55099337/26901-ps105-and-ps65-are-the-next-generation-of-vmcs', true, ['controller dialect (Makino Pro6 — ISO G-code)']],
  ['Makino', 'PS105', [1050, 510, 460], ['CAT40, 14,000 rpm', '30-tool ATC'], 'fanuc', [100, 14000], 'https://www.newequipment.com/home/product/55099337/26901-ps105-and-ps65-are-the-next-generation-of-vmcs', true, ['controller dialect (Makino Pro6 — ISO G-code)']],
  ['Makino', 'PS95', [inch(36.2), inch(20), inch(18.1)], ['CAT40, 14,000 rpm, 33.5 hp'], 'fanuc', [100, 14000], 'https://mmsonline.com/products/vmcs-increase-productivity-quality', false, ['controller dialect (Makino Pro6 — ISO G-code)']],
  ...([['C 12', [350, 440, 330]], ['C 22', [450, 600, 330]], ['C 32', [650, 650, 500]], ['C 42', [800, 800, 550]], ['C 52', [1000, 1100, 750]], ['C 62', [1200, 1300, 900]], ['C 250', [600, 550, 450]], ['C 650', [1050, 900, 600]]] as [string, [number, number, number]][])
    .map(([m, t]): M => ['Hermle', m, t, ['5-axis machining centre (CNC Studio cuts 3-axis)', 'Heidenhain TNC or Siemens 840D'], 'fanuc', [100, 15000], 'https://hermle.de/en/machining-centres-automation/models/overview', true, ['controller dialect (Heidenhain TNC / Siemens — use ISO mode)', 'spindle option']]),
  ['Kitamura', 'Mycenter-3XiF', [762, 455, 460], ['CAT40, 20,000 rpm', 'Fanuc 16i-MB'], 'fanuc', [100, 20000], 'https://www.asset-trade.de/en/print/pdf/node/1762', false],
  ['Kitamura', 'Mycenter-2XD', [inch(23.6), inch(20.1), inch(20.1)], ['Spark changer, CAT40'], 'fanuc', null, 'https://surplusrecord.com/machinery-equipment/vertical-cnc-machining-centers/kitamura'],
  ['Kitamura', 'Mycenter-4XD', [inch(43), inch(24), inch(24)], ['50 × 25.2 in table'], 'fanuc', null, 'https://fabricatingandmetalworking.com/tag/ai-contour-control/'],
  ['Precision Matthews', 'PM-728VT (CNC kit)', [inch(19), inch(10), inch(16)], ['R8, 1 hp, 75–4,000 rpm', 'Ball-screw kit + Centroid Acorn'], 'centroid', [75, 4000], 'https://eauclaire.craigslist.org/tls/d/altoona-pm-728vt-ultra-precision-bench/7895446496.html'],
  ['Sherline', '5400 CNC', [213, 127, 159], ['12 in deluxe tabletop mill', 'LinuxCNC package'], 'linuxcnc', null, 'https://www.slideshare.net/slideshow/sherline-model-5400-milling-machine/54254571'],
]
const mill = ([brand, model, t, specs, ctl, rpm, source, current, extra]: M): CatalogModel => {
  const c = CTL[ctl]
  const check = [...(t ? [] : ['travel']), ...(rpm ? [] : ['spindle speed range']), ...(c.check ? [c.check] : []), ...(['Okuma', 'Mazak'].includes(brand) ? ['controller dialect (ISO / EIA mode)'] : []), ...(extra ?? [])]
  return { id: `${brand}-${model}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), brand, model, kind: 'mill', current: current ?? true,
    travel_mm: t ?? machinePreset('mill').travel_mm, specs, controller: brand === 'Tormach' ? 'PathPilot' : c.name, connection: c.conn, post: c.post, how: c.how,
    profile: { spindle_rpm: rpm ?? machinePreset('mill').spindle_rpm, max_shank_mm: 20, max_feed_mm_min: 5000, rapid_mm_min: 15000 }, check: check.length ? check : undefined, source }
}

// ------------------------------------------------------------------ plasma tables
type P = [brand: string, model: string, x: number, y: number, z: number | null, specs: string[], controller: string, source: string, check?: string[]]
const PLASMA_ROWS: P[] = [
  ['Swift-Cut', 'Pro 1250', 1250, 1250, null, ['Hypertherm Powermax integration', 'Water or downdraft table'], 'Swift-Cut control', 'https://westermans.com/assets/products/18644/files/8048/swift-cut-pro-6pp-brochure_uk.pdf'],
  ['Swift-Cut', 'Pro 2500', 2500, 1250, null, ['Hypertherm Powermax integration', 'Water or downdraft table'], 'Swift-Cut control', 'https://images.machineryhouse.com.au/products/P9010/PDF/Swift%20Cut%20Brochure.pdf'],
  ['Swift-Cut', 'Pro 3000', 3000, 1500, null, ['Hypertherm Powermax integration', 'Water or downdraft table'], 'Swift-Cut control', 'https://images.machineryhouse.com.au/products/P9023/PDF/Swift%20Cut%20Pro%20Mk5%20SYNC%20Brochure.pdf'],
  ['Swift-Cut', 'Pro 4000', 4000, 2000, null, ['Up to MAXPRO 200', 'Water table'], 'Swift-Cut control', 'https://westermans.com/assets/products/18644/files/8048/swift-cut-pro-6pp-brochure_uk.pdf'],
  ['Baileigh Industrial', 'PT-22', ft(2), ft(2), null, ['110 V, water table'], 'Baileigh control', 'https://www.southern-tool.com/store/Baileigh-PT510HD-plasma-table.php'],
  ['Baileigh Industrial', 'PT-44AH-W', inch(59), inch(59), null, ['Automatic height control', 'Water table, 220 V 1-phase'], 'Baileigh control', 'https://findlight.net/laser-material-processing/laser-cutters/plasma-cutters/pt-44ah-w-cnc-plasma-table'],
  ['Baileigh Industrial', 'PT-105HD-W', ft(5), ft(10), null, ['5×10 ft water table', '220 V'], 'Baileigh control', 'https://www.southern-tool.com/store/Baileigh-PT510HD-plasma-table.php'],
  ['Messer', 'MetalMaster 3.0', ft(5), ft(10), null, ['Hypertherm Powermax 125 standard', 'Plasma + oxyfuel'], 'Messer Global Control', 'https://us.messer-cutting.com/?p=23532'],
  ['Koike Aronson', 'Plate Pro Extreme 8×20', ft(8), ft(20), null, ['Up to 260 A HyDefinition', 'Hypertherm EDGE control'], 'Hypertherm EDGE', 'https://www.surplusrecord.com/listing/koike-plate-pro-extreme-cnc-plasma-cutting-table-8-x-12-water-table-hypertherm-edge-preo-control-hypertherm-hpr260xd-hydefinition-plasma-power-source-floor-mounted-power-track-2016-1042605/'],
  ['MultiCam', '3000 Series Plasma 5×10', inch(120), inch(60), inch(6), ['HyDefinition-ready', 'Rack & pinion'], 'MultiCam control', 'https://www.machinetools.com/en/for-sale/703728-multicam-3000-series-routers/spec_sheet'],
  ['PlasmaCAM', 'DHC (5×5)', ft(5), ft(5), null, ['Design-to-cut software'], 'PlasmaCAM software', 'https://surplusrecord.com/listing/plasma-cam-dhc-cnc-plasma-cutting-table-5-x-5-w-controller-1093925/'],
  ['ESAB', 'Avenger 8×20', ft(8), ft(20), null, ['Industrial plasma table'], 'ESAB Vision control', 'https://www.machinetools.com/en/for-sale/768563-baileigh-industrial-pt-44ah-w-plasma-cutters'],
  ['Machitech', 'Gold-Cut 8×20', ft(8), ft(20), null, ['Hypertherm XPR300, 4 in plate capacity'], 'Hypertherm EDGE Connect', 'https://surplusrecord.com/listing/machitech-cnc-plasma-cutting-system-8-x-20-hypertherm-xpr300-300-amp-3-cut-capacity-hypertherm-edge-connect-cnc-594-hours-2024-1097904/'],
  ['Victory CNC', '8×20 XPR', ft(8), ft(20), null, ['Hypertherm XPR, VWI torch'], 'Hypertherm EDGE', 'https://surplusrecord.com/listing/8-x-10-messer-metalmaster-2-0-plasma-table-hypertherm-hpr-260xd-2017-1040531/'],
  ['Arc Industries', 'Arc Cut Pro 20', ft(6), ft(20), null, ['Hypertherm XPR 300, water table', '1,000 IPM positioning'], 'Hypertherm EDGE', 'https://surplusrecord.com/listing/arc-specialties-industries-arc-cut-pro-20-cnc-plasma-table-with-hypertherm-xpr300-6-x-20-water-table-1089766/'],
  ['Koike Aronson', 'Plate Pro Extreme 8×12', ft(8), ft(12), null, ['Water table, HyDefinition'], 'Hypertherm EDGE Pro', 'https://www.surplusrecord.com/listing/koike-plate-pro-extreme-cnc-plasma-cutting-table-8-x-12-water-table-hypertherm-edge-preo-control-hypertherm-hpr260xd-hydefinition-plasma-power-source-floor-mounted-power-track-2016-1042605/'],
  ['Messer', 'MetalMaster 2.0 8×10', ft(8), ft(10), null, ['HyDefinition HPR260XD'], 'Messer Global Control', 'https://surplusrecord.com/listing/8-x-10-messer-metalmaster-2-0-plasma-table-hypertherm-hpr-260xd-2017-1040531/'],
]
const plasma = ([brand, model, x, y, z, specs, controller, source, check]: P): CatalogModel => {
  const ch = [...(z === null ? ['Z travel'] : []), 'controller dialect', ...(check ?? [])]
  return { id: `${brand}-${model}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), brand, model, kind: 'plasma', current: true, travel_mm: [x, y, z ?? pz('plasma')], specs,
    controller, connection: 'file', post: 'grbl', how: `Download the G-code here and load it on ${controller}.`, check: ch, source }
}

// ------------------------------------------------------------------ lasers
type L = [brand: string, model: string, x: number, y: number, z: number | null, laser: Partial<LaserSettings> & { power_w: number }, speed_mm_s: number | null, specs: string[], app: string, source: string, check?: string[]]
const LASER_ROWS: L[] = [
  ['Glowforge', 'Basic', 495, 279, 50, { source: 'co2', power_w: 40 }, null, ['40 W CO2, Class 1', 'Cameras, autofocus'], 'the Glowforge app', 'https://catalog-ecomm-core-production.glowforge.com/tech-specs'],
  ['Glowforge', 'Plus', 495, 279, 50, { source: 'co2', power_w: 40 }, null, ['40 W CO2, Class 1', 'Engraves 2× faster than Basic'], 'the Glowforge app', 'https://glowforge.com/b/tech-specs/performance'],
  ['Glowforge', 'Pro', 495, 279, 50, { source: 'co2', power_w: 45 }, null, ['45 W CO2, Class 4', 'Passthrough slot for long material'], 'the Glowforge app', 'https://glowforge.com/products/pro'],
  ['Glowforge', 'Plus HD', 495, 279, 50, { source: 'co2', power_w: 40 }, null, ['40 W CO2', 'HD camera, Preview Mode'], 'the Glowforge app', 'https://shop.glowforge.com/products/glowforge-plus-hd'],
  ['Glowforge', 'Pro HD', 495, 279, 50, { source: 'co2', power_w: 45 }, null, ['45 W CO2, fastest Glowforge', 'Passthrough, HD camera'], 'the Glowforge app', 'https://shop.glowforge.com/products/glowforge-pro-hd'],
  ['Glowforge', 'Spark', inch(8.5), inch(11), inch(0.75), { source: 'diode', power_w: 6 }, null, ['6 W craft laser', 'Air cooled'], 'the Glowforge app', 'https://glowforge.com/b/tech-specs/craft'],
  ['xTool', 'D1 Pro 10W', 430, 400, 50, { source: 'diode', power_w: 10 }, 400, ['10 W diode, open frame', 'Expandable to 930 × 430 mm'], 'xTool Creative Space or LightBurn', 'https://www.xtool.eu/nl/products/xtool-d1-pro-20w-desktop-laser-engraver-snijmachine'],
  ['xTool', 'D1 Pro 20W', 430, 390, 50, { source: 'diode', power_w: 20 }, 400, ['20 W diode, open frame', 'Expandable to 920 × 430 mm'], 'xTool Creative Space or LightBurn', 'https://uk.xtool.com/products/xtool-d1-pro-2-in-1-kit-455nm-blue-laser-1064nm-infrared-laser'],
  ['xTool', 'D1 Pro 40W', 430, 390, 50, { source: 'diode', power_w: 40 }, 400, ['40 W diode, open frame'], 'xTool Creative Space or LightBurn', 'https://uk.xtool.com/collections/machine/products/d1-pro-5w-laser-machine-40w-laser-module'],
  ['xTool', 'D1 10W', 432, 406, 50, { source: 'diode', power_w: 10 }, null, ['10 W diode, open frame'], 'xTool Creative Space or LightBurn', 'https://xtool.zendesk.com/hc/en-us/articles/14063343301143-D1-Product-Introduction'],
  ['xTool', 'F1', 115, 115, null, { source: 'diode', power_w: 10, galvo: true }, null, ['10 W diode + 2 W IR, galvo', 'Portable'], 'xTool Creative Space', 'https://xtool.com/pages/shop-xtool-by-your-needs'],
  ['Atomstack', 'A10 Pro', 410, 400, null, { source: 'diode', power_w: 10 }, null, ['10 W diode, 32-bit board', 'Air assist'], 'LightBurn or LaserGRBL', 'https://www.newegg.com/p/288-00CG-00054'],
  ['Sculpfun', 'S9', 410, 400, null, { source: 'diode', power_w: 5.5 }, null, ['5.5 W diode ("90 W effect")', 'Open frame'], 'LightBurn or LaserGRBL', 'https://www.newegg.com/SCULPFUN-3D-Printer-Engraving-Machines/BrandSubCat/ID-220246-3266', ['optical power']],
  ['Sculpfun', 'S9 Pro', 400, 410, null, { source: 'diode', power_w: 10 }, null, ['10 W dual diode'], 'LightBurn or LaserGRBL', 'https://geekbuying.com/item/SCULPFUN-S9-Pro-10W-Laser-Engraver-528374.html'],
  ['Sculpfun', 'S10', 410, 400, null, { source: 'diode', power_w: 10 }, null, ['10 W diode, air assist'], 'LightBurn or LaserGRBL', 'https://www.lazada.com.my/videodetail/?video_id=30088702214'],
  ['Sculpfun', 'S30', 380, 385, null, { source: 'diode', power_w: 5 }, null, ['5 W diode, air assist'], 'LightBurn or LaserGRBL', 'https://clevercreations.org/sculpfun-s30-announcement/', ['optical power']],
  ['Sculpfun', 'S30 Pro', 380, 385, null, { source: 'diode', power_w: 10 }, null, ['10 W diode, air assist'], 'LightBurn or LaserGRBL', 'https://m.geekbuying.com/item/description/SCULPFUN-S30-Pro-10W-Laser-Engraver-Cutter-517374.html'],
  ['Sculpfun', 'S30 Pro Max', 410, 400, null, { source: 'diode', power_w: 20 }, null, ['20 W diode, auto air assist', 'Expandable to 935 × 905 mm'], 'LightBurn or LaserGRBL', 'https://sculpfun.com/products/sculpfun-s30-pro-max-laser-engraver-machine'],
  ['Sculpfun', 'SF-A9 40W', 400, 400, null, { source: 'diode', power_w: 40 }, 600, ['40 W diode', 'Flame and tilt alarms'], 'LightBurn or LaserGRBL', 'https://sculpfun.com/products/sculpfun-sf-a9-40w-laser-engraver-cutting-machine'],
  ['Creality Falcon', 'CR-Laser Falcon 10W', 400, 415, null, { source: 'diode', power_w: 10 }, 167, ['10 W diode, 0.06 × 0.08 mm spot'], 'LightBurn or LaserGRBL', 'https://www.creality.com/products/cr-laser-falcon-laser-engraver-10w'],
  ['Creality Falcon', 'Falcon2 12W', 400, 415, null, { source: 'diode', power_w: 12 }, null, ['12 W diode'], 'LightBurn or LaserGRBL', 'https://www.crealityfalcon.com/collections/laser-engravers?page=4'],
  ['Creality Falcon', 'Falcon2 22W', 400, 415, null, { source: 'diode', power_w: 22 }, null, ['22 W diode'], 'LightBurn or LaserGRBL', 'https://www.crealityfalcon.com/collections/laser-engravers?page=4'],
  ['Creality Falcon', 'Falcon2 40W', 400, 415, null, { source: 'diode', power_w: 40 }, null, ['40 W diode'], 'LightBurn or LaserGRBL', 'https://www.crealityfalcon.com/collections/laser-engravers?page=4'],
  ['Creality Falcon', 'Falcon2 Pro 60W', 400, 400, null, { source: 'diode', power_w: 60 }, null, ['60 W diode, enclosed'], 'LightBurn or Falcon Design Space', 'https://www.crealityfalcon.com/collections/laser-engravers?page=4'],
  ['Creality Falcon', 'Falcon A1 10W', 305, 381, null, { source: 'diode', power_w: 10 }, null, ['10 W diode, enclosed', 'Camera'], 'Falcon Design Space or LightBurn', 'https://www.crealityfalcon.com/collections/laser-engravers?page=4'],
  ['Creality Falcon', 'Falcon A1 Pro 20W', 268, 358, null, { source: 'diode', power_w: 20 }, null, ['20 W diode + optional 2 W IR', 'Enclosed, autofocus'], 'Falcon Design Space or LightBurn', 'https://www.crealityfalcon.com/blogs/product-reviews/creality-falcon-a1-vs-falcon2-pro'],
  ['Creality Falcon', 'Falcon A1C', 150, 150, 148, { source: 'diode', power_w: 10 }, 250, ['Compact enclosed'], 'Falcon Design Space', 'https://wiki.creality.com/en/laser-engraver/falcon-a1c/a1c-faq', ['laser power']],
  ...([['Fusion Maker 12', 610, 305, 178, 40, 'Starter series, 30–40 W CO2'], ['Fusion Maker 24', 610, 610, 254, 40, 'Starter series, 40 W CO2'], ['Fusion Maker 36', 914, 610, 254, 50, 'Starter series, 40–50 W CO2'],
    ['Fusion Edge 12', 610, 305, 178, 60, '50–60 W CO2 (30 W fiber option)'], ['Fusion Edge 24', 610, 610, 254, 60, '50–60 W CO2'], ['Fusion Edge 36', 914, 610, 254, 100, '60–100 W CO2'],
    ['Fusion Pro 24', 610, 610, 229, 120, 'CO2 or dual source, 165 IPS'], ['Fusion Pro 36', 914, 610, 229, 120, '30–120 W CO2 or dual source, 165 IPS'], ['Fusion Pro 48', 1219, 914, 311, 120, 'CO2 or dual source, 165 IPS']] as [string, number, number, number, number, string][])
    .map(([m, x, y, z, w, s]): L => ['Epilog Laser', m, x, y, z, { source: 'co2', power_w: w }, m.startsWith('Fusion Pro') ? 4200 : m.startsWith('Fusion Edge') ? 3000 : null, [s, 'IRIS camera'], 'Epilog Job Manager', 'https://www.epiloglaser.com/graphicsproexpo/', ['laser power of your configuration']]),
  ...([['VLS2.30', 406, 305, 30, 'Desktop'], ['VLS3.50', 610, 305, 50, 'Desktop'], ['VLS3.60', 610, 305, 60, 'Platform (discontinued)'], ['VLS4.60', 610, 457, 60, 'Platform (discontinued)'],
    ['VLS6.60', 813, 457, 60, 'Platform (discontinued)'], ['VLS3.75', 610, 305, 75, 'Platform'], ['VLS4.75', 610, 457, 75, 'Platform'], ['VLS6.75', 813, 457, 75, 'Platform'],
    ['PLS4.75', 610, 457, 75, 'Professional'], ['PLS6.75', 813, 457, 75, 'Professional'], ['PLS6.150D', 813, 457, 150, 'Professional, dual laser']] as [string, number, number, number, string][])
    .map(([m, x, y, w, s]): L => ['Universal Laser Systems', m, x, y, null, { source: 'co2', power_w: w }, null, [`Up to ${w} W CO2`, s], 'the Universal Control Panel (ULS print driver)', 'https://ulsinc.com/assets/pdf/VLS_Platform_User_Guide_2026.02.0103.pdf', ['laser power of your cartridge']]),
  ['Boss Laser', 'EVO Desktop', inch(24), inch(12), null, { source: 'co2', power_w: 60 }, 1000, ['60 W CO2, autofocus'], 'LightBurn (Ruida controller)', 'https://bosslaser.com/?p=5142'],
  ['Boss Laser', 'LS-1420', inch(20), inch(14), null, { source: 'co2', power_w: 70 }, 1500, ['50 or 70 W CO2, hybrid servo'], 'LightBurn (Ruida controller)', 'https://bosslaser.com/?p=5142', ['laser power of your configuration']],
  ['Boss Laser', 'LS-1630', inch(30), inch(16), null, { source: 'co2', power_w: 105 }, 1500, ['70–105 W CO2, 4-way pass-through'], 'LightBurn (Ruida controller)', 'https://bosslaser.com/?p=5142', ['laser power of your configuration']],
  ['Boss Laser', 'LS-2440', inch(39.75), inch(23.6), null, { source: 'co2', power_w: 155 }, 2300, ['80–155 W CO2'], 'LightBurn (Ruida controller)', 'https://shop.bosslaser.com/collections/laser-machines', ['laser power of your configuration']],
  ['Boss Laser', 'LS-3655', inch(55), inch(36), null, { source: 'co2', power_w: 150 }, null, ['Large-format CO2'], 'LightBurn (Ruida controller)', 'https://shop.bosslaser.com/collections/laser-machines', ['laser power']],
  ['Boss Laser', 'HP-2440', inch(40), inch(24), null, { source: 'co2', power_w: 200 }, null, ['155–250 W hybrid CO2, cuts thin metal'], 'LightBurn (Ruida controller)', 'https://team.bosslaser.com/?p=476', ['laser power of your configuration']],
  ['OMTech', 'K40+', inch(12), inch(8), null, { source: 'co2', power_w: 40 }, 300, ['40 W CO2 desktop'], 'LightBurn', 'https://omtech.com/pages/omtech-the-best-glowforge-alternative'],
  ['OMTech', 'Polar+ 55W', inch(20), inch(12), null, { source: 'co2', power_w: 55 }, 500, ['55 W CO2 desktop, autofocus'], 'LightBurn', 'https://boundbyflame.com/?p=149427', ['work area']],
  ['OMTech', 'Maker MF1624-60', inch(24), inch(16), null, { source: 'co2', power_w: 60 }, null, ['60 W CO2'], 'LightBurn (Ruida controller)', 'https://omtech.com/pages/laser-machine-comparison', ['work area (from the model code)']],
  ['OMTech', 'Maker AF2028-60', inch(28), inch(20), null, { source: 'co2', power_w: 60 }, null, ['60 W CO2, autofocus'], 'LightBurn (Ruida controller)', 'https://omtech.com/pages/laser-machine-comparison', ['work area (from the model code)']],
  ['OMTech', 'Maker MF2028-80 (90 W)', inch(28), inch(20), null, { source: 'co2', power_w: 90 }, null, ['90 W CO2'], 'LightBurn (Ruida controller)', 'https://omtech.com/pages/laser-machine-comparison', ['work area (from the model code)']],
  ['OMTech', 'Maker MF2028-100', inch(28), inch(20), null, { source: 'co2', power_w: 100 }, null, ['100 W CO2'], 'LightBurn (Ruida controller)', 'https://omtech.com/pages/laser-machine-comparison', ['work area (from the model code)']],
  ['OMTech', 'Maker AF4063-150', inch(63), inch(40), null, { source: 'co2', power_w: 150 }, null, ['150 W CO2, autofocus'], 'LightBurn (Ruida controller)', 'https://omtech.com/pages/laser-machine-comparison', ['work area (from the model code)']],
  ['OMTech', 'Pronto 45 100W', inch(40), inch(24), null, { source: 'co2', power_w: 100 }, 1000, ['100 W CO2, chiller included'], 'LightBurn (Ruida controller)', 'https://acfc.org/best-co2-laser-cutters-for-small-businesses/', ['work area']],
  ['OMTech', 'Pro 2440', inch(40), inch(24), null, { source: 'co2', power_w: 100 }, null, ['80 / 100 W CO2'], 'LightBurn (Ruida controller)', 'https://omtech.com/pages/laser-machine-comparison', ['work area (from the model code)', 'laser power of your configuration']],
  ['Monport', '40W Desktop', 300, 200, null, { source: 'co2', power_w: 40 }, null, ['40 W CO2 (K40 class), air assist'], 'LightBurn', 'https://monportlaser.com/blogs/about-monport/exploring-the-work-area-of-the-omtech-k40-laser-cutter-and-engraver'],
  ['TRUMPF', 'TruLaser 1030 fiber', 3000, 1500, null, { source: 'fiber', power_w: 6000 }, null, ['Industrial fiber sheet cutter, 1–25 mm', 'Bed 3 × 1.5 m'], 'TRUMPF TruTops Boost', 'https://www.trumpf.com/en_CA/products/machines-systems/2d-laser-cutting-machines/trulaser-1030-fiber-1040-fiber-1060-fiber/', ['laser power of your configuration', 'work area']],
  ['TRUMPF', 'TruLaser 1040 fiber', 4000, 2000, null, { source: 'fiber', power_w: 6000 }, null, ['Industrial fiber sheet cutter', 'Bed 4 × 2 m'], 'TRUMPF TruTops Boost', 'https://www.trumpf.com/en_GB/products/machines-systems/2d-laser-cutting-machines/trulaser-1030-fiber-1040-fiber-1060-fiber/', ['laser power of your configuration', 'work area']],
  ['TRUMPF', 'TruLaser 1060 fiber', 6000, 2000, null, { source: 'fiber', power_w: 6000 }, null, ['Industrial fiber sheet cutter', 'Bed 6 × 2 m'], 'TRUMPF TruTops Boost', 'https://www.trumpf.com/en_GB/products/machines-systems/2d-laser-cutting-machines/trulaser-1030-fiber-1040-fiber-1060-fiber/', ['laser power of your configuration', 'work area']],
  ['Bystronic', 'ByStar Fiber 3015', 3000, 1500, null, { source: 'fiber', power_w: 10000 }, null, ['Industrial fiber sheet cutter (3–15 kW)', 'Bed 3 × 1.5 m'], 'Bystronic BySoft', 'https://www.machineseeker.com/Haendler/52688/maschinenportal24-heilbronn', ['laser power of your configuration']],
  ['Thunder Laser', 'Aurora Lite', 150, 150, null, { source: 'fiber', power_w: 50, galvo: true }, 7000, ['50 W fiber marker, galvo'], 'EzCad3 or LightBurn (galvo)', 'https://old.thunderlaser.com/?p=39'],
  ['Thunder Laser', 'Nova Plus 24', 559, 381, 110, { source: 'co2', power_w: 60 }, 2000, ['30–60 W RF CO2'], 'LightBurn or LaserMaker', 'https://old.thunderlaser.com/products', ['laser power of your configuration', 'work area (smallest Nova Plus)']],
  ['Thunder Laser', 'Nova Plus 32', 813, 508, 185, { source: 'co2', power_w: 60 }, 2000, ['30–60 W RF CO2'], 'LightBurn or LaserMaker', 'https://old.thunderlaser.com/products', ['laser power of your configuration', 'work area (largest Nova Plus)']],
  ['Thunder Laser', 'Bolt (700×500)', 700, 500, 230, { source: 'co2', power_w: 100 }, 3000, ['50–120 W CO2 or 60/100 W fiber'], 'LightBurn or LaserMaker', 'https://old.thunderlaser.com/products', ['laser source and power of your configuration']],
  ['Thunder Laser', 'Bolt (1300×900)', 1300, 900, 230, { source: 'co2', power_w: 120 }, 3000, ['50–120 W CO2 or 60/100 W fiber'], 'LightBurn or LaserMaker', 'https://old.thunderlaser.com/products', ['laser source and power of your configuration']],
  ['LaserPecker', 'LP4', 160, 120, null, { source: 'diode', power_w: 10, galvo: true }, 4000, ['10 W blue + 2 W IR, portable galvo', '160 × 300 mm with slide extension'], 'LaserPecker Design Space or LightBurn', 'https://www.laserpecker.net/products/laserpecker-4'],
  ['LaserPecker', 'LP5', 160, 120, null, { source: 'fiber', power_w: 20, galvo: true }, null, ['20 W fiber + 20 W blue, portable galvo'], 'LaserPecker Design Space or LightBurn', 'https://eu.laserpecker.net/pages/laserpecker-beginner-guide', ['work area']],
]
const laser = ([brand, model, x, y, z, l, speed, specs, app, source, check]: L): CatalogModel => {
  const base = machinePreset('laser').laser!
  const prof: Partial<MachineProfile> = { laser: { ...base, s_max: 1000, dynamic_power: l.source !== 'co2', air_assist: true, kerf_mm: l.source === 'co2' ? 0.15 : l.galvo ? 0.03 : 0.1, ...l } }
  if (speed && !l.galvo) prof.max_feed_mm_min = Math.min(60000, speed * 60)
  const grbl = /LaserGRBL/.test(app)
  return { id: `${brand}-${model}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), brand, model, kind: 'laser', current: !/discontinued/.test(specs.join()), travel_mm: [x, y, z ?? pz('laser')],
    specs: [...specs, ...(speed ? [`Max speed ${speed.toLocaleString('en-US')} mm/s`] : [])], controller: grbl ? 'GRBL' : app.replace(/^the /, ''), connection: grbl ? 'usb-grbl' : 'file', post: 'grbl',
    how: grbl ? CTL.grbl.how : `This laser takes jobs from ${app}, not raw G-code. Download your design as SVG (Design → download) and open it there.`,
    profile: prof, check: check?.length ? check : undefined, source }
}

// ------------------------------------------------------------------ 3D printers
const FDM: PrinterSettings = { nozzle_mm: 0.4, filament_mm: 1.75, hotend_max_c: 300, bed_max_c: 100, heated_bed: true, firmware: 'marlin', origin_center: false, direct_drive: true, process: 'fdm' }
type PR = [brand: string, model: string, t: [number, number, number] | null, specs: string[], how: 'klipper' | 'file' | 'resin' | 'powder' | 'prusalink' | 'octoprint', pr: Partial<PrinterSettings>, app: string, source: string, check?: string[]]
const PRINTER_ROWS: PR[] = [
  ['Anycubic', 'Kobra 3', [250, 250, 260], ['Bed slinger, up to 600 mm/s', 'ACE Pro multicolour'], 'file', { hotend_max_c: 300, bed_max_c: 100 }, 'Anycubic Slicer Next', 'https://store.anycubic.com/collections/end-of-life/products/anycubic-kobra-3'],
  ['Anycubic', 'Kobra 3 Max', [420, 420, 500], ['Large bed slinger, up to 600 mm/s'], 'file', { hotend_max_c: 300, bed_max_c: 90 }, 'Anycubic Slicer Next', 'https://store.anycubic.com/collections/fdm-printer/products/kobra-3-max'],
  ['Anycubic', 'Kobra S1', [250, 250, 250], ['Enclosed CoreXY'], 'file', { hotend_max_c: 320, bed_max_c: 120 }, 'Anycubic Slicer Next', 'https://store.anycubic.com/products/kobra-3-max-combo-3d-printer-multicolor'],
  ['Anycubic', 'Kobra S1 Max', [350, 350, 350], ['Enclosed CoreXY, 65 °C active chamber', 'Hardened nozzle'], 'file', { hotend_max_c: 350, bed_max_c: 120 }, 'Anycubic Slicer Next', 'https://store.anycubic.com/collections/3d-printers/products/kobra-s1-max'],
  ['Anycubic', 'Kobra X', [260, 260, 260], ['Native 4-colour'], 'file', { hotend_max_c: 300 }, 'Anycubic Slicer Next', 'https://store.anycubic.com/collections/kobra-series'],
  ['Anycubic', 'Photon Mono M7 Max', [298, 164, 300], ['7K resin, 13.6 in screen'], 'resin', {}, 'Anycubic Photon Workshop', 'https://3dprinting.com/products/anycubic-photon-mono-m7-max/'],
  ['Elegoo', 'Neptune 4', [225, 225, 265], ['Klipper, up to 500 mm/s'], 'klipper', { firmware: 'klipper' }, '', 'https://www.tomshardware.com/news/new-neptune-4-printers'],
  ['Elegoo', 'Neptune 4 Pro', [225, 225, 265], ['Klipper, segmented heated bed'], 'klipper', { firmware: 'klipper', hotend_max_c: 300, bed_max_c: 110 }, '', 'https://help.jaycar.co.nz/hc/en-us/article_attachments/44692694938905'],
  ['Elegoo', 'Neptune 4 Plus', [320, 320, 385], ['Klipper, up to 500 mm/s'], 'klipper', { firmware: 'klipper' }, '', 'https://tomshardware.com/3d-printing/elegoo-neptune-4-plus-3d-printer-review'],
  ['Elegoo', 'Neptune 4 Max', [420, 420, 480], ['Klipper, up to 500 mm/s'], 'klipper', { firmware: 'klipper', hotend_max_c: 300 }, '', 'https://wiki.elegoo.com/faq/neptune-4-max-faq'],
  ['Elegoo', 'Mars 5', [143, 90, 150], ['4K mono LCD resin'], 'resin', {}, 'CHITUBOX or VoxelDance Tango', 'https://help.jaycar.co.nz/hc/en-us/article_attachments/44692675853721'],
  ['Elegoo', 'Mars 5 Ultra', [153, 78, 165], ['9K mono LCD resin, Wi-Fi'], 'resin', {}, 'CHITUBOX or VoxelDance Tango', 'https://help.jaycar.co.nz/hc/en-us/article_attachments/44692675853721'],
  ['Elegoo', 'Mars 4', [153, 78, 175], ['9K mono LCD resin'], 'resin', {}, 'CHITUBOX or VoxelDance Tango', 'https://help.jaycar.co.nz/hc/en-us/article_attachments/44692675853721'],
  ['Elegoo', 'Saturn 4 Ultra 14K', [219, 123, 220], ['12K mono LCD resin, Wi-Fi'], 'resin', {}, 'CHITUBOX or VoxelDance Tango', 'https://help.jaycar.co.nz/hc/en-us/article_attachments/44692675853721'],
  ['QIDI', 'X-Max 3', [325, 325, 315], ['Enclosed CoreXY, Klipper'], 'klipper', { firmware: 'klipper', hotend_max_c: 350, bed_max_c: 120 }, '', 'https://qidi3d.com/pages/product-comparison-1'],
  ['QIDI', 'X-Plus 3', [280, 280, 270], ['Enclosed CoreXY, Klipper'], 'klipper', { firmware: 'klipper', hotend_max_c: 350, bed_max_c: 120 }, '', 'https://qidi3d.com/pages/product-comparison-1'],
  ['QIDI', 'X-Smart 3', [175, 180, 170], ['Compact CoreXY, Klipper'], 'klipper', { firmware: 'klipper', bed_max_c: 120 }, '', 'https://eu.qidi3d.com/pages/product-comparison'],
  ['QIDI', 'Q1 Pro', [245, 245, 240], ['Enclosed CoreXY, heated chamber'], 'klipper', { firmware: 'klipper', hotend_max_c: 350, bed_max_c: 120 }, '', 'https://ca.qidi3d.com/blogs/news/qidi-3d-printer-comparison'],
  ['QIDI', 'Plus 4', [305, 305, 280], ['65 °C active chamber'], 'klipper', { firmware: 'klipper', hotend_max_c: 350, bed_max_c: 120 }, '', 'https://qidi3d.com/en-br/blogs/news/qidi-3d-printer-comparison'],
  ['QIDI', 'Max4', [390, 390, 340], ['Large, up to 800 mm/s'], 'klipper', { firmware: 'klipper', hotend_max_c: 350, bed_max_c: 120 }, '', 'https://qidi3d.com/ru/blogs/engineering-desktop-3d/qidi-max4-vs-plus5-build-volume', ['max temperatures']],
  ['QIDI', 'Plus5', [320, 320, 300], ['Enclosed CoreXY'], 'klipper', { firmware: 'klipper', hotend_max_c: 350, bed_max_c: 120 }, '', 'https://qidi3d.com/ru/blogs/engineering-desktop-3d/qidi-max4-vs-plus5-build-volume', ['max temperatures']],
  ['QIDI', 'Q2', [270, 270, 256], ['Enclosed CoreXY'], 'klipper', { firmware: 'klipper' }, '', 'https://qidi3d.com/en-br/blogs/news/qidi-3d-printer-comparison', ['max temperatures']],
  ['Sovol', 'SV08', [350, 350, 345], ['Voron-style CoreXY, Klipper, up to 700 mm/s'], 'klipper', { firmware: 'klipper', hotend_max_c: 300, bed_max_c: 110 }, '', 'https://hotend.pages.dev/en/compare/qidi-x-plus-3-vs-sovol-sv08/'],
  ['Flashforge', 'Adventurer 5M', [220, 220, 220], ['CoreXY, 280 °C nozzle'], 'file', { hotend_max_c: 280, bed_max_c: 110 }, 'Orca-Flashforge or FlashPrint', 'https://top3dshop.com/3d-printers/fdm-fff-3d-printers/'],
  ['Flashforge', 'Adventurer 5M Pro', [220, 220, 220], ['Enclosed CoreXY, 280 °C nozzle'], 'file', { hotend_max_c: 280, bed_max_c: 110 }, 'Orca-Flashforge or FlashPrint', 'https://www.tomshardware.com/reviews/flashforge-adventurer-5m-pro-3d-printer'],
  ['Flashforge', 'AD5X', [220, 220, 220], ['Multi-colour CoreXY'], 'file', { hotend_max_c: 300, bed_max_c: 110 }, 'Orca-Flashforge or FlashPrint', 'https://top3dshop.com/3d-printers/build-volume-from-200-mm', ['build volume', 'max temperatures']],
  ['Prusa', 'MINI+', [180, 180, 180], ['Compact bed slinger', 'PrusaLink built in'], 'prusalink', { hotend_max_c: 280, bed_max_c: 100 }, '', 'https://www.prusa3d.com/product/original-prusa-mini-semi-assembled-3d-printer-4/', ['max temperatures']],
  ['Prusa', 'XL', [360, 360, 360], ['CoreXY toolchanger, up to 5 heads', 'PrusaLink built in'], 'prusalink', { hotend_max_c: 290, bed_max_c: 120 }, '', 'https://top3dshop.com/3d-printers/filter/enclosure/open/', ['max temperatures']],
  ['Snapmaker', 'U1', [270, 270, 270], ['4-toolhead toolchanger', 'Klipper-based'], 'file', { hotend_max_c: 300, bed_max_c: 100 }, 'Snapmaker Orca', 'https://www.snapmaker.com/en-CH/snapmaker-u1/specs'],
  ['UltiMaker', 'S5', [330, 240, 300], ['Dual extrusion, enclosed', '2.85 mm filament'], 'file', { hotend_max_c: 280, filament_mm: 2.85 }, 'UltiMaker Cura (Digital Factory)', 'https://www.matterhackers.com/store/l/ultimaker-s5/sk/MUJGWTMH'],
  ['UltiMaker', 'S7', [330, 240, 300], ['Dual extrusion, flexible PEI plate', '2.85 mm filament'], 'file', { hotend_max_c: 280, filament_mm: 2.85 }, 'UltiMaker Cura (Digital Factory)', 'https://www.matterhackers.com/store/l/ultimaker-s5/sk/M6P7WGY8'],
  ['UltiMaker', 'S3', [230, 190, 200], ['Dual extrusion', '2.85 mm filament'], 'file', { hotend_max_c: 280, filament_mm: 2.85 }, 'UltiMaker Cura (Digital Factory)', 'https://www.matterhackers.com/store/l/ultimaker-s5/sk/M6P7WGY8', ['build volume']],
  ['Stratasys', 'F170', [254, 254, 254], ['Industrial FDM, soluble support'], 'file', {}, 'GrabCAD Print', 'https://eraurpl.freshdesk.com/support/solutions/articles/19000135959'],
  ['Stratasys', 'F370', [356, 254, 356], ['Industrial FDM, 4-spool material bay'], 'file', {}, 'GrabCAD Print', 'https://support.stratasys.com/en/printers/fdm/f123-series'],
  ['Stratasys', 'F900', [914, 610, 914], ['Largest Stratasys FDM, ULTEM capable'], 'file', {}, 'GrabCAD Print', 'https://www.stratasys.com/contentassets/c5f389582c404778aa4d662884e66e46/br_fdm_f900_0924a.pdf'],
  ['Raise3D', 'Pro3 HS', [300, 300, 300], ['Dual extruder (255 mm X when dual)', 'Enclosed, HEPA filter'], 'file', {}, 'ideaMaker', 'https://www.raise3d.com/?p=7670'],
  ['Raise3D', 'DF2+', [200, 112, 300], ['DLP resin'], 'resin', {}, 'ideaMaker', 'https://www.raise3d.com/?p=7670'],
  ['Markforged', 'Mark Two', [320, 132, 154], ['Continuous fibre reinforcement (Onyx, carbon, Kevlar)'], 'file', {}, 'Markforged Eiger', 'https://www.southalabama.edu/colleges/engineering/lam/printers-and-capabilities.html'],
  ['HP', 'Jet Fusion 5200', [380, 284, 380], ['Multi Jet Fusion nylon (powder)'], 'powder', {}, 'HP SmartStream', 'https://formlabs.com/compare/formlabs-fuse-x1-vs-hp-jet-fusion-5200-series/', ['build volume']],
  ['EOS', 'M 290', [250, 250, 325], ['Metal powder bed fusion (DMLS)'], 'powder', {}, 'EOSPRINT', 'https://www.3dmag.com/?p=10464', ['build volume']],
  ['EOS', 'P 396', [340, 340, 600], ['Polymer SLS (nylon)'], 'powder', {}, 'EOSPRINT', 'https://all3dp.com/1/all-the-new-professional-3d-printers-launched-in-2024/', ['build volume']],
  ['Voron', '2.4 (250)', [250, 250, 250], ['Flying-gantry CoreXY kit, Klipper'], 'klipper', { firmware: 'klipper', bed_max_c: 120 }, '', 'https://voron3d-wiki.pages.dev/printers'],
  ['Voron', '2.4 (300)', [300, 300, 300], ['Flying-gantry CoreXY kit, Klipper'], 'klipper', { firmware: 'klipper', bed_max_c: 120 }, '', 'https://www.matterhackers.com/store/l/voron-design-corexy-fdm-3d-printer/sk/MKASZJJ4'],
  ['Voron', '2.4 (350)', [350, 350, 330], ['Flying-gantry CoreXY kit, Klipper', 'Advertised 350³, real Z ≈ 320–330 mm'], 'klipper', { firmware: 'klipper', bed_max_c: 120 }, '', 'https://forum.vorondesign.com/threads/is-300mm-the-cap-for-trident-ldo-kits-i-need-help-finding-ldo-350mm.2360/post-31202'],
  ['Voron', 'Trident (250)', [250, 250, 250], ['Fixed-gantry CoreXY kit, Klipper'], 'klipper', { firmware: 'klipper', bed_max_c: 120 }, '', 'https://all3dp.com/2/voron-trident-vs-2-4-differences/'],
  ['Voron', 'Trident (300)', [300, 300, 250], ['Fixed-gantry CoreXY kit, Klipper'], 'klipper', { firmware: 'klipper', bed_max_c: 120 }, '', 'https://all3dp.com/2/voron-trident-vs-2-4-differences/'],
  ['Voron', 'Trident (350)', [350, 350, 250], ['Fixed-gantry CoreXY kit, Klipper'], 'klipper', { firmware: 'klipper', bed_max_c: 120 }, '', 'https://all3dp.com/2/voron-trident-vs-2-4-differences/?critical=1'],
  ['Artillery', 'Sidewinder X4 Plus', [300, 300, 400], ['Bed slinger, Klipper, 300 °C hotend'], 'klipper', { firmware: 'klipper', hotend_max_c: 300 }, '', 'https://www.3djake.com/artillery/sidewinder-x4-plus'],
  ['Creality', 'Ender-3 V3 KE', [220, 220, 240], ['Bed slinger, Creality OS (Klipper)'], 'file', { firmware: 'klipper', hotend_max_c: 300 }, 'Creality Print', 'https://www.matterhackers.com/store/l/creality3d-ender-3-v3-ke-3d-printer', ['network sending (may need root + Moonraker)']],
  ['Creality', 'Ender-3 V3 Plus', [300, 300, 330], ['CoreXZ, Creality OS (Klipper)'], 'file', { firmware: 'klipper', hotend_max_c: 300, bed_max_c: 110 }, 'Creality Print', 'https://creality.com/compare/compare-ender-3-v3-series', ['network sending (may need root + Moonraker)']],
  ['Creality', 'Ender-3 S1 Plus', [300, 300, 300], ['Sprite direct-drive, Marlin'], 'file', {}, 'any slicer (USB / SD card)', 'https://all3dp.com/1/creality-ender-3-s1-plus-review/', ['max temperatures']],
  ['Creality', 'CR-10S Pro', [300, 300, 400], ['Bowden, Marlin, auto bed levelling'], 'file', { hotend_max_c: 260, direct_drive: false }, 'any slicer (USB / SD card)', 'https://www.icar.cnr.it/attrezzature/printer-3d/'],
  ['Creality', 'Ender-7', [250, 250, 300], ['CoreXY, direct drive'], 'file', {}, 'any slicer (USB / SD card)', 'https://www.icar.cnr.it/attrezzature/printer-3d/', ['max temperatures']],
  ['Creality', 'Ender-3 V2', [220, 220, 250], ['Bowden, Marlin'], 'file', { hotend_max_c: 260, direct_drive: false }, 'any slicer (USB / SD card)', 'https://www.creality.com/ru/products/creality-ender-3-v3', ['build volume', 'max temperatures']],
  ['Phrozen', 'Sonic Mega 8K', [330, 185, 400], ['8K mono LCD, large format resin'], 'resin', {}, 'CHITUBOX or Lychee', 'https://top3dshop.com/3d-printers/build-volume-from-200-mm'],
  ['Phrozen', 'Sonic 4K 2022', [135, 75, 200], ['4K mono LCD resin'], 'resin', {}, 'CHITUBOX or Lychee', 'https://top3dshop.com/3d-printers/build-volume-from-200-mm'],
]
const printer = ([brand, model, t, specs, how, pr, app, source, check]: PR): CatalogModel => {
  const process = how === 'resin' ? 'resin' : how === 'powder' ? 'sls' : 'fdm'
  const conn: ConnMethod = how === 'klipper' ? 'moonraker' : how === 'prusalink' ? 'prusalink' : how === 'octoprint' ? 'octoprint' : 'file'
  const text = how === 'klipper' ? "Sends over your network to the printer's Moonraker (Klipper) — enter its IP address under Connection."
    : how === 'prusalink' ? 'Sends over your network with PrusaLink (user "maker" and the password shown on the printer under Settings → Network).'
    : process !== 'fdm' ? `Resin / powder printers aren't sliced in CNC Studio. Download the STL and prepare it in ${app}.`
    : `This printer takes jobs from ${app}. Download the STL here and slice it there (or copy a sliced file to USB).`
  return { id: `${brand}-${model}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), brand, model, kind: 'printer', current: true, travel_mm: t ?? [220, 220, 250], specs,
    controller: how === 'klipper' ? 'Klipper' : how === 'prusalink' ? 'Prusa firmware' : app, connection: conn, ...(conn === 'moonraker' ? { port: 7125 } : conn === 'prusalink' ? { port: 80 } : {}),
    post: 'grbl', how: text, profile: { printer: { ...FDM, ...pr, process } }, check: [...(t ? [] : ['build volume']), ...(check ?? [])].length ? [...(t ? [] : ['build volume']), ...(check ?? [])] : undefined, source }
}

// ------------------------------------------------------------------ Generic setups (machine not listed)
const G_SRC = 'https://github.com/devynrandell/cnc-studio'
const generic = (kind: MachineKind, model: string, controller: string, conn: ConnMethod, post: string, how: string, profile: Partial<MachineProfile> = {}, port?: number): CatalogModel =>
  ({ id: `generic-${kind}-${model}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, ''), brand: 'Generic (not listed)', model, kind, current: true,
    travel_mm: [...machinePreset(kind).travel_mm] as [number, number, number], specs: ['Starting values for any machine with this controller', 'Type your own work area below'],
    controller, connection: conn, ...(port ? { port } : {}), post, how, profile, check: ['work area', 'speeds'], source: G_SRC,
    note: "Use this when your exact model isn't listed: it sets the right G-code and connection. Measure your machine and enter its size." })
const RESIN_HOW = "Resin printers aren't sliced in CNC Studio. Download the STL and prepare it in CHITUBOX, Lychee or your maker's slicer."
export const GENERIC_MODELS: CatalogModel[] = [
  generic('router', 'GRBL / grblHAL router', 'GRBL / grblHAL', 'usb-grbl', 'grbl', CTL.grbl.how),
  generic('router', 'FluidNC router (Wi-Fi)', 'FluidNC', 'wifi-fluidnc', 'grbl', CTL.fluidnc.how),
  generic('router', 'Mach3 / Mach4 router', 'Mach3 / Mach4', 'file', 'mach3', CTL.mach.how),
  generic('router', 'UCCNC router', 'UCCNC', 'file', 'uccnc', CTL.uccnc.how),
  generic('router', 'MASSO router', 'MASSO', 'file', 'masso', CTL.masso.how),
  generic('router', 'Centroid Acorn router', 'Centroid', 'file', 'centroid', CTL.centroid.how),
  generic('router', 'LinuxCNC router', 'LinuxCNC', 'file', 'linuxcnc', CTL.linuxcnc.how),
  generic('router', 'Buildbotics controller', 'Buildbotics', 'buildbotics', 'grbl', 'Sends over your network to the Buildbotics controller (beta).', {}, 80),
  generic('router', 'ShopBot (OpenSBP)', 'ShopBot Control Software', 'file', 'shopbot', 'Download the .sbp file here and open it in the ShopBot Control Software (set it to millimetres).'),
  generic('router', 'Industrial router (Fanuc / Syntec / Weihong ISO)', 'Industrial ISO control', 'file', 'fanuc', CTL.fanuc.how),
  generic('mill', 'Fanuc / Haas-style mill', 'Fanuc-style ISO', 'file', 'fanuc', CTL.fanuc.how),
  generic('mill', 'Tormach / LinuxCNC mill', 'PathPilot / LinuxCNC', 'file', 'linuxcnc', CTL.linuxcnc.how),
  generic('mill', 'Mach3 / Mach4 mill', 'Mach3 / Mach4', 'file', 'mach3', CTL.mach.how),
  generic('mill', 'Centroid mill', 'Centroid', 'file', 'centroid', CTL.centroid.how),
  generic('mill', 'GRBL desktop mill', 'GRBL', 'usb-grbl', 'grbl', CTL.grbl.how),
  generic('laser', 'GRBL diode laser', 'GRBL', 'usb-grbl', 'grbl', CTL.grbl.how),
  generic('laser', 'GRBL CO2 laser', 'GRBL', 'usb-grbl', 'grbl', CTL.grbl.how, { laser: { ...machinePreset('laser').laser!, source: 'co2', power_w: 50, dynamic_power: false, kerf_mm: 0.15 } }),
  generic('laser', 'Ruida CO2 laser (LightBurn)', 'Ruida', 'file', 'grbl', 'Ruida controllers take jobs from LightBurn or RDWorks. Download your design as SVG and open it there.', { laser: { ...machinePreset('laser').laser!, source: 'co2', power_w: 60, dynamic_power: false, kerf_mm: 0.15 } }),
  generic('laser', 'Galvo fiber laser (EZCAD / LightBurn)', 'EZCAD', 'file', 'grbl', 'Galvo lasers take jobs from EZCAD or LightBurn (galvo). Download your design as SVG and open it there.', { laser: { ...machinePreset('laser').laser!, source: 'fiber', power_w: 30, galvo: true, kerf_mm: 0.03 } }),
  generic('plasma', 'Mach3 / Mach4 plasma table', 'Mach3 / Mach4', 'file', 'mach3', CTL.mach.how),
  generic('plasma', 'LinuxCNC / QtPlasmaC table', 'LinuxCNC', 'file', 'linuxcnc', CTL.linuxcnc.how),
  generic('plasma', 'GRBL / FluidNC plasma table', 'GRBL / FluidNC', 'usb-grbl', 'grbl', CTL.grbl.how),
  generic('plasma', 'Hypertherm EDGE / industrial table', 'Industrial ISO control', 'file', 'fanuc', CTL.fanuc.how),
  generic('printer', 'Marlin printer (USB)', 'Marlin', 'usb-marlin', 'grbl', 'Print over USB from this browser (Chrome or Edge), or copy the file to the SD card.'),
  generic('printer', 'Klipper printer (Moonraker)', 'Klipper', 'moonraker', 'grbl', "Sends over your network to the printer's Moonraker — enter its IP address under Connection.", { printer: { ...FDM, firmware: 'klipper' } }, 7125),
  generic('printer', 'OctoPrint printer', 'OctoPrint', 'octoprint', 'grbl', 'Sends to OctoPrint over your network (needs its API key).', {}, 80),
  generic('printer', 'Any printer (file to USB / SD)', 'Any', 'file', 'grbl', 'Download the G-code and copy it to the printer\'s USB stick or SD card.'),
  generic('printer', 'Resin printer', 'Maker\'s slicer', 'file', 'grbl', RESIN_HOW, { printer: { ...FDM, process: 'resin' } }),
]

export const MORE_MODELS: CatalogModel[] = [...ROUTER_ROWS.map(router), ...MILL_ROWS.map(mill), ...PLASMA_ROWS.map(plasma), ...LASER_ROWS.map(laser), ...PRINTER_ROWS.map(printer)]

/** Current Haas figures (Haas UK CNC Guide, 2026) for the historical models already listed. */
export function haasSpindle(model: string): [number, number] {
  if (/SS|^VM|^CM/.test(model)) return [100, 12000]
  if (/\/50/.test(model)) return [100, 7500]
  return [100, 8100]
}
