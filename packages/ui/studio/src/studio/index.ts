// The app's in-browser back end, created once the person is signed in.
import { setFont, Studio, type UrlMaker } from '@cnc-studio/engine'
import fontUrl from '../../../../engine/assets/DejaVuSans-Bold.ttf?url'
import { workerCompute } from './compute'
import { KinoticStore } from './kinoticStore'

const blobUrls: UrlMaker = {
  make: (d, mime) => URL.createObjectURL(new Blob([d as BlobPart], { type: mime })),
  revoke: u => { if (u.startsWith('blob:')) URL.revokeObjectURL(u) },
}

let current: Studio | null = null
let fontLoaded: Promise<void> | null = null

/** The page's Studio (the chat helper builds parts on this thread, so the font loads here too). */
export async function startStudio(): Promise<Studio> {
  fontLoaded ??= fetch(fontUrl).then(r => r.arrayBuffer()).then(setFont)
  await fontLoaded
  current ??= new Studio(new KinoticStore(), workerCompute(), blobUrls)
  return current
}
export function studio(): Studio {
  if (!current) throw new Error('Not signed in.')
  return current
}
export function stopStudio() { void current?.machineDisconnect(); current = null }
/** For local previews and tests only: use a given Studio (e.g. with in-memory storage). */
export function useStudioForPreview(s: Studio) { current = s }
