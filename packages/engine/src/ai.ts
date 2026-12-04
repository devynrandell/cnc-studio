// The AI design assistant (Claude). It only interprets what the person says and drafts CAD models; the agent keeps the
// state, and every part it makes goes through the same compile, validation and safety checks as one drawn by hand.
import type { SpecTurn } from './assistant'
import type { CadModel } from './cad'
import { MAX_PART_X, MAX_PART_Y, type Spec } from './templates'

export const DEFAULT_AI_MODEL = 'claude-sonnet-5-5'
const API = 'https://api.anthropic.com/v1/messages'

export const SPEC_FIELDS_HELP = `Spec fields (all lengths mm): object_type (coaster|sign|tray|box|bracket|cutting_board|cutout|custom), material (pine|hardwood|plywood|mdf|acrylic|hdpe|aluminium_6061 or the user's word),
thickness_mm, shape (round|square|hexagon|rounded_rect|rect), diameter_mm (round coaster or round sign / hexagon across flats), width_mm (X), length_mm (Y),
corner_radius_mm, wall_mm, floor_mm, text, text_height_mm, text_depth_mm, text_style (pocket|vcarve), hanging_holes, hole_diameter_mm, arm_mm, juice_groove (bool, cutting board), groove_width_mm, groove_depth_mm, groove_inset_mm, description (free-form object).`

const UPDATE_TOOL = {
  name: 'update_spec',
  description: 'Record what the user wants as edits to the part spec. Use op=set for absolute values, add for relative changes (mm), mul for scaling.',
  input_schema: {
    type: 'object',
    properties: {
      intent: { type: 'string', enum: ['new', 'edit', 'answer', 'chat', 'unsupported'] },
      object_type: { type: 'string', enum: ['coaster', 'sign', 'tray', 'box', 'bracket', 'cutting_board', 'cutout', 'custom'] },
      edits: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, op: { type: 'string', enum: ['set', 'add', 'mul'] }, value: {} }, required: ['field', 'value'] } },
      reply: { type: 'string', description: 'Short plain-language reply when no edit applies, or a friendly answer to a question.' },
    },
    required: ['intent'],
  },
}

const SYSTEM_INTERPRET = `You are the design assistant of a CNC router app for people with no CAD skills.
Convert the user's message into edits of a part spec by calling update_spec exactly once. Convert inches/feet to millimetres (1 in = 25.4 mm).
Only set what the user actually said; never invent sizes, materials or text. For relative wording ('1 inch wider', 'make it 10 mm thicker')
use op=add with the signed amount in mm; for '20% bigger' use op=mul. Round coasters and round signs use diameter_mm for their size. Cutting, chopping, charcuterie and serving boards are object_type=cutting_board.
If the message answers a question we asked (pending fields), use intent=answer. Use object_type=custom (intent=new) for flat parts no template covers
(a phone stand slot, a key holder, a puzzle piece, a plaque with a special outline...), and put the user's description in the description field.
For questions about woodworking or using the machine, use intent=chat and answer briefly in reply.
${SPEC_FIELDS_HELP}`

const shapeSchema = {
  type: 'object',
  properties: {
    shape: { type: 'string', enum: ['rect', 'circle', 'polygon', 'poly'] },
    x: { type: 'number', description: 'centre X (rect, circle, polygon)' }, y: { type: 'number', description: 'centre Y' },
    w: { type: 'number' }, h: { type: 'number' }, r: { type: 'number', description: 'rect corner radius' },
    d: { type: 'number', description: 'diameter (circle) or across-corners size (polygon)' }, sides: { type: 'integer' },
    points: { type: 'array', items: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 }, description: 'poly: [x,y] points in order, no repeat of the first' },
  },
  required: ['shape'],
}
const CAD_TOOL = {
  name: 'make_cad_model',
  description: 'Describe the part as a feature list. The app compiles it, checks it fits the machine and can be cut, and shows it in 3D.',
  input_schema: {
    type: 'object',
    properties: {
      summary: { type: 'string', description: 'One short sentence describing the part for the user.' },
      features: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', description: 'unique: f1, f2, ...' }, name: { type: 'string' },
            type: { type: 'string', enum: ['extrude', 'cut', 'fillet', 'chamfer', 'engrave', 'pattern', 'mirror'] },
            shapes: { type: 'array', items: shapeSchema }, height: { type: 'number' }, depth: { type: 'number' }, through: { type: 'boolean' },
            radius: { type: 'number' }, size: { type: 'number' }, bit_angle: { type: 'integer', enum: [60, 90] },
            text: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' },
            target: { type: 'string' }, nx: { type: 'integer' }, ny: { type: 'integer' }, dx: { type: 'number' }, dy: { type: 'number' }, axis: { type: 'string', enum: ['x', 'y'] },
          },
          required: ['id', 'type'],
        },
      },
    },
    required: ['features'],
  },
}

const SYSTEM_CAD = () => `You design flat (2.5D) parts for a 3-axis CNC router by calling make_cad_model once. Units are millimetres; X is width, Y is length,
Z up. Material is only ever removed from the top, so every feature is cut straight down from above.
Features, applied in order:
- extrude: shapes + height. The board outline. Start with at least one; all extrude shapes must touch to form one part. Use the board thickness as height.
  A second, lower extrude next to the first makes a step.
- cut: shapes + depth (mm down from the top) or through=true. Pockets, slots and holes. Leave at least 1 mm of wood under a pocket.
- fillet: radius. Rounds every vertical corner. chamfer: size (0.2–6 mm) and bit_angle 90 or 60: bevels the top outside edge (one per part).
- engrave: text (1–40 chars), x, y (centre), height (text height, > 2 mm), depth (0.1–20 mm).
- pattern: target (a cut's id), nx, ny, dx, dy: repeats that cut in a grid. mirror: target (a cut's id), axis x or y: mirrors it across the part's centre.
Shapes: rect {x,y centre, w, h, r corner radius}, circle {x, y, d}, polygon {x, y, d, sides 3–24}, poly {points [[x,y],...] 3–400}.
Keep the part within ${MAX_PART_X} x ${MAX_PART_Y} mm (the machine's work area) and no thicker than 50 mm. Holes and slots should be at least 3.2 mm wide so a bit fits.
Centre the part on X=0, Y=0. Be practical: real sizes for real objects (a phone stand slot ~12 mm wide, a key hook hole 5 mm...).`

export interface AiMessage { role: 'user' | 'assistant'; content: any }
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }>

export class AiError extends Error { constructor(m: string, public status = 0) { super(m); this.name = 'AiError' } }

export class ClaudeAI {
  constructor(private apiKey: string, public model = DEFAULT_AI_MODEL, private fetchFn: FetchLike = (u, i) => fetch(u, i), private maxTokens = 4000) {}

  private async call(system: string, messages: AiMessage[], tool?: any): Promise<any[]> {
    const body: any = { model: this.model, max_tokens: this.maxTokens, system, messages }
    if (tool) { body.tools = [tool]; body.tool_choice = { type: 'tool', name: tool.name } }
    let r
    try {
      r = await this.fetchFn(API, { method: 'POST', body: JSON.stringify(body), headers: {
        'content-type': 'application/json', 'x-api-key': this.apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } })
    } catch (e) { throw new AiError(`Couldn't reach the AI service (${(e as Error).message}).`) }
    if (!r.ok) {
      let msg = ''
      try { msg = (await r.json())?.error?.message ?? '' } catch { /* not JSON */ }
      if (r.status === 401) throw new AiError('The AI key was not accepted. Check it under Tools → AI assistant.', 401)
      if (r.status === 429) throw new AiError('The AI service is busy or your usage limit was reached. Try again in a minute.', 429)
      throw new AiError(`The AI service returned an error (${r.status})${msg ? ': ' + msg : ''}.`, r.status)
    }
    return (await r.json()).content ?? []
  }

  /** A tiny request to check the key works. */
  async check(): Promise<void> { await this.call('Reply with OK.', [{ role: 'user', content: 'OK?' }]) }

  async interpret(message: string, spec: Spec | null, pending: string[], history: { role: string; text: string }[]): Promise<SpecTurn> {
    const ctx = { current_spec: spec ? stripSpec(spec) : null, pending_questions_about: pending }
    const merged: { role: 'user' | 'assistant'; content: string }[] = []
    for (const h of history.slice(-8)) {
      if (!h.text || (h.role !== 'user' && h.role !== 'assistant')) continue
      const last = merged[merged.length - 1]
      if (last && last.role === h.role) last.content += '\n' + h.text
      else merged.push({ role: h.role as 'user' | 'assistant', content: h.text })
    }
    while (merged.length && merged[0]!.role !== 'user') merged.shift()
    if (merged.length && merged[merged.length - 1]!.role === 'user') merged.pop()
    merged.push({ role: 'user', content: `Context: ${JSON.stringify(ctx)}\n\nUser message: ${message}` })
    const content = await this.call(SYSTEM_INTERPRET, merged, UPDATE_TOOL)
    const use = content.find(b => b.type === 'tool_use' && b.name === 'update_spec')
    if (use) {
      const i = use.input ?? {}
      return { intent: ['new', 'edit', 'answer', 'chat', 'unsupported'].includes(i.intent) ? i.intent : 'chat', object_type: i.object_type ?? null,
        edits: Array.isArray(i.edits) ? i.edits.filter((e: any) => e && typeof e.field === 'string').map((e: any) => ({ field: e.field, op: e.op ?? 'set', value: e.value })) : [],
        reply: typeof i.reply === 'string' ? i.reply : '' }
    }
    const text = content.filter(b => b.type === 'text').map(b => b.text).join(' ').trim()
    return { intent: 'chat', object_type: null, edits: [], reply: text || "Sorry, I didn't understand that." }
  }

  /** Draft a CAD model for a free-form part. `feedback`: problems with the previous draft. */
  async writeCad(spec: Spec, feedback: string[], previous: CadModel | null): Promise<{ model: CadModel; summary: string }> {
    let prompt = `Design this part:\n${JSON.stringify(stripSpec(spec))}`
    if (spec.description) prompt += `\nWhat the user asked for: ${spec.description}`
    const msgs: AiMessage[] = [{ role: 'user', content: prompt }]
    if (feedback.length && previous) {
      msgs.push({ role: 'assistant', content: [{ type: 'tool_use', id: 'prev', name: CAD_TOOL.name, input: previous }] })
      msgs.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'prev', is_error: true, content: 'That model was rejected:\n- ' + feedback.slice(-3).join('\n- ') + '\nFix it and call make_cad_model again.' }] })
    }
    const content = await this.call(SYSTEM_CAD(), msgs, CAD_TOOL)
    const use = content.find(b => b.type === 'tool_use' && b.name === CAD_TOOL.name)
    if (!use) throw new AiError("The AI didn't return a model.")
    const i = use.input ?? {}
    const features = (Array.isArray(i.features) ? i.features : []).map((f: any) => clean(f))
    return { model: { version: 1, material: spec.material ?? 'hardwood', features, dimensions: [] }, summary: typeof i.summary === 'string' ? i.summary : '' }
  }
}

/** Keep only the keys a feature or shape of its type uses (models sometimes add nulls or extra keys). */
function clean(f: any): any {
  const keep: Record<string, string[]> = {
    extrude: ['shapes', 'height'], cut: ['shapes', 'depth', 'through'], fillet: ['radius'], chamfer: ['size', 'bit_angle'],
    engrave: ['text', 'x', 'y', 'height', 'depth'], pattern: ['target', 'nx', 'ny', 'dx', 'dy'], mirror: ['target', 'axis'],
  }
  const out: any = { id: String(f.id ?? ''), type: f.type }
  if (f.name) out.name = String(f.name)
  for (const k of keep[f.type] ?? []) if (f[k] !== undefined && f[k] !== null) out[k] = k === 'shapes' ? (f.shapes as any[]).map(cleanShape) : f[k]
  return out
}
function cleanShape(s: any): any {
  const keep: Record<string, string[]> = { rect: ['x', 'y', 'w', 'h', 'r'], circle: ['x', 'y', 'd'], polygon: ['x', 'y', 'd', 'sides'], poly: ['points'] }
  const out: any = { shape: s.shape }
  for (const k of keep[s.shape] ?? []) if (s[k] !== undefined && s[k] !== null) out[k] = s[k]
  if (['rect', 'circle', 'polygon'].includes(s.shape)) { out.x ??= 0; out.y ??= 0 }
  return out
}
function stripSpec(s: Spec) {
  const { provenance: _p, sketch_paths: _s, custom_code: _c, cad: _cad, ...rest } = s
  void _p; void _s; void _c; void _cad
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== null && v !== undefined && v !== ''))
}
