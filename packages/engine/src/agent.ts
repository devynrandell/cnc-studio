// Design agent: conversation state, spec building, clarifying questions, edits, generation with validate + retry.
import { interpret, type Edit, type SpecTurn } from './assistant'
import { buildPart, type BuiltPart } from './design'
import { ForbiddenMaterial, UnknownMaterial, type Library } from './library'
import { ValidationError } from './part'
import { CHIPS, SpecError, TEMPLATES, known, newSpec, prepareSpec, type Spec } from './templates'
import { fmtDual } from './units'
import { fmtG, pyf, pyRound } from './util'

const MAX_QUESTIONS_PER_TURN = 3
const NOT_EDITABLE = new Set(['provenance', 'object_type', 'sketch_paths', 'custom_code', 'cad', 'relief'])
const EDITABLE = new Set(['title', 'material', 'material_label', 'thickness_mm', 'shape', 'diameter_mm', 'width_mm', 'length_mm', 'corner_radius_mm',
  'wall_mm', 'floor_mm', 'text', 'text_height_mm', 'text_depth_mm', 'text_style', 'hanging_holes', 'hole_diameter_mm', 'arm_mm', 'sketch_mode',
  'sketch_depth_mm', 'line_width_mm', 'juice_groove', 'groove_width_mm', 'groove_depth_mm', 'groove_inset_mm', 'description'].filter(f => !NOT_EDITABLE.has(f)))
const COASTER_ALIAS: Record<string, string> = { width_mm: 'diameter_mm', length_mm: 'diameter_mm' }
const MAX_RETRIES = 3

export interface Question { id: string; field: string; text: string; chips: { label: string; value: any }[]; free_text: boolean }
const question = (q: Partial<Question> & Pick<Question, 'id' | 'field' | 'text'>): Question => ({ chips: [], free_text: false, ...q })

export interface ConvState { spec: Spec | null; asked: string[]; pending: Question[]; history: { role: 'user' | 'assistant'; text: string }[]; generated: boolean }
export const newConvState = (): ConvState => ({ spec: null, asked: [], pending: [], history: [], generated: false })

export interface AgentReply {
  reply: string
  status: 'needs_info' | 'generated' | 'error' | 'chat'
  questions: Question[]
  spec: Spec | null
  built: BuiltPart | null
  changes: string[]
  attempts: number
  used_fallback: boolean
  summary: string
  /** a free-form part waits for a CAD model from the AI */
  needs_cad?: boolean
}
export interface TurnOptions { pre?: SpecTurn | null; deferCustom?: boolean }
const reply = (r: Partial<AgentReply> & Pick<AgentReply, 'reply' | 'status'>): AgentReply =>
  ({ questions: [], spec: null, built: null, changes: [], attempts: 0, used_fallback: false, summary: '', ...r })

/** "round coaster, 6 in (152.4 mm), walnut 3/4 in thick, 'DR' engraved 2 mm deep" */
export function describeSpec(s: Spec): string {
  const parts: string[] = []
  const shape: Record<string, string> = { coaster: `${s.shape || 'round'} coaster`, sign: s.shape === 'round' ? 'round sign' : 'sign', tray: 'tray', box: 'box',
    bracket: 'shelf bracket', cutting_board: 'cutting board' + (s.juice_groove ? ' with juice groove' : ''),
    cutout: s.sketch_mode == null || s.sketch_mode === 'cutout' ? 'cut-out drawing' : 'engraved drawing', custom: s.title || 'custom part' }
  parts.push(shape[s.object_type]!)
  if (s.object_type === 'coaster' && s.diameter_mm) parts.push(fmtDual(s.diameter_mm) + ' across')
  else if (s.object_type === 'sign' && s.shape === 'round' && s.diameter_mm) parts.push(fmtDual(s.diameter_mm) + ' across')
  else if (s.width_mm && s.length_mm) parts.push(`${fmtDual(s.width_mm)} x ${fmtDual(s.length_mm)}`)
  if (s.thickness_mm) parts.push(`${s.material_label || s.material || 'wood'} ${fmtDual(s.thickness_mm)} thick`)
  if (s.text) parts.push(`'${s.text}' engraved ${fmtG(s.text_depth_mm || 2)} mm deep`)
  return parts.join(', ')
}

function effective(spec: Spec, f: string): number | null {
  let v: any = null
  try { v = (prepareSpec(spec) as any)[f] } catch (e) { if (!(e instanceof SpecError)) throw e }
  if (v == null) v = (TEMPLATES[spec.object_type]?.defaults as any)?.[f] ?? null
  return v
}
export function prepareSpecSafe(spec: Spec): Spec { try { return prepareSpec(spec) } catch (e) { if (e instanceof SpecError) return spec; throw e } }

export class Agent {
  constructor(readonly lib: Library) {}

  turn(state: ConvState, message: string | null, answers0: Record<string, any> | null = null, opts: TurnOptions = {}): AgentReply {
    const changes: string[] = []
    const answers = { ...(answers0 ?? {}) }
    const skipRest = !!answers.skip_rest
    delete answers.skip_rest
    if (message) state.history.push({ role: 'user', text: message })
    const pendingFields = state.pending.map(q => q.field)
    // 1. chip answers apply directly
    for (const [qid, value] of Object.entries(answers)) {
      const q = state.pending.find(p => p.id === qid)
      if (!q) continue
      if (q.field === 'object_type') {
        state.spec = newSpec({ object_type: value, provenance: { object_type: 'user' } })
        state.generated = false; state.asked = []
      } else {
        const err = this.apply(state, { field: q.field, op: 'set', value }, changes)
        if (err) return this.finish(state, reply({ reply: err, status: 'error', spec: state.spec }))
      }
    }
    if (Object.keys(answers).length) state.pending = state.pending.filter(q => !(q.id in answers))
    // 2. free text goes to the helper
    if (message) {
      const t = opts.pre ?? interpret(message, state.spec, pendingFields)
      if (t.intent === 'unsupported' || (t.intent === 'chat' && state.spec === null)) {
        state.pending = [this.objectQuestion()]
        return this.finish(state, reply({ reply: t.reply, status: 'needs_info', questions: state.pending }))
      }
      if (t.intent === 'chat') return this.finish(state, reply({ reply: t.reply, status: 'chat', spec: state.spec }))
      if (t.intent === 'new' && t.object_type) {
        if (state.spec === null || state.spec.object_type !== t.object_type || state.generated) {
          state.spec = newSpec({ object_type: t.object_type, provenance: { object_type: 'user' } })
          state.generated = false; state.asked = []; state.pending = []
        }
      }
      if (state.spec === null) state.spec = newSpec({ object_type: t.object_type || 'coaster', provenance: { object_type: 'user' } })
      if (t.object_type === 'custom') state.spec.description = message
      for (const e of t.edits) {
        const err = this.apply(state, e, changes)
        if (err) return this.finish(state, reply({ reply: err, status: 'error', spec: state.spec, changes }))
      }
    }
    if (state.spec === null) {
      state.pending = [this.objectQuestion()]
      return this.finish(state, reply({ reply: 'What would you like to make?', status: 'needs_info', questions: state.pending }))
    }
    // 3. clarifying questions (only before the first model exists)
    const spec = state.spec
    if (Object.keys(answers).length && !message && !skipRest && state.pending.length && !state.generated)
      return this.finish(state, reply({ reply: 'Thanks! ' + (state.pending.length === 1 ? 'One more question:' : 'A few more questions:'),
        status: 'needs_info', questions: state.pending, spec, changes }))
    if (!state.generated && spec.object_type in TEMPLATES) {
      const qs = this.questions(state)
      if (qs.length) {
        state.pending = qs
        state.asked.push(...qs.map(q => q.field))
        const intro = changes.length ? 'Got it - ' + describeSpec(prepareSpecSafe(spec)) + '. ' : ''
        return this.finish(state, reply({ reply: intro + (qs.length === 1 ? 'A quick question first:' : 'A couple of quick questions first:'),
          status: 'needs_info', questions: qs, spec, changes }))
      }
    }
    state.pending = []
    // 4. defaults for anything still unknown, then build
    if (spec.material == null) {
      spec.material = 'hardwood'; spec.material_label = spec.material_label || 'hardwood'
      spec.provenance = { ...(spec.provenance ?? {}), material: 'default' }
      changes.push("I'll assume hardwood.")
    }
    const r = this.generate(state, opts)
    r.changes = changes
    return this.finish(state, r)
  }

  /** Build the model from state.spec (template), validate, shrink lettering and retry when it does not fit. */
  generate(state: ConvState, opts: TurnOptions = {}): AgentReply {
    let spec = state.spec!
    const feedback: string[] = []
    let attempts = 0
    let built: BuiltPart | null = null
    let fallback = false
    if (spec.object_type === 'custom' && !spec.cad) {
      if (opts.deferCustom) return reply({ reply: '', status: 'generated', spec, needs_cad: true })
      fallback = true; spec = this.fallbackSpec(spec); state.spec = spec
    }
    for (let i = 0; i < MAX_RETRIES; i++) {
      attempts++
      try { built = buildPart(spec, this.lib); break } catch (e) {
        if (e instanceof SpecError) return reply({ reply: e.message, status: 'error', spec, attempts })
        if (e instanceof ValidationError) {
          feedback.push(e.message)
          if (spec.text && (spec.text_height_mm || 0) > 6) spec.text_height_mm = pyRound((spec.text_height_mm || effective(spec, 'text_height_mm') || 20) * 0.8, 1)
          else break
        } else throw e
      }
    }
    if (!built) return reply({ reply: "I couldn't build that safely: " + (feedback[feedback.length - 1] ?? 'unknown problem'), status: 'error', spec, attempts })
    state.generated = true
    const summary = describeSpec(built.spec)
    let msg = (fallback ? "I couldn't make exactly that shape with the offline helper, so I made a simple plate instead. " : '') + `Here is your ${summary}.`
    if (built.design.notes.length) msg += ' ' + built.design.notes.join(' ')
    return reply({ reply: msg, status: 'generated', spec: state.spec, built, attempts, used_fallback: fallback, summary })
  }

  private objectQuestion(): Question {
    return question({ id: 'q_object', field: 'object_type', text: 'What would you like to make?',
      chips: Object.entries(TEMPLATES).filter(([k]) => k !== 'cutout').map(([k, t]) => ({ label: t.label, value: k })) })
  }

  private questions(state: ConvState): Question[] {
    const spec = state.spec!
    const tmpl = TEMPLATES[spec.object_type]!
    const out: Question[] = []
    for (const f of tmpl.ask) {
      if (state.asked.includes(f) || known(spec, f as keyof Spec)) continue
      if (f === 'text' && spec.object_type === 'sign') out.push(question({ id: 'q_text', field: 'text', text: 'What should the sign say?', free_text: true }))
      else if (f === 'text') out.push(question({ id: 'q_text', field: 'text', text: 'What initials or text would you like engraved?', chips: [{ label: 'No text', value: '' }], free_text: true }))
      else if (f === 'material') out.push(question({ id: 'q_material', field: 'material', text: 'What is it made of?', chips: CHIPS.material! }))
      else if (f === 'juice_groove') out.push(question({ id: 'q_groove', field: 'juice_groove', text: 'Add a juice groove around the edge?',
        chips: [{ label: 'Yes, add a groove', value: true }, { label: 'No groove', value: false }] }))
      else if (f === 'thickness_mm') {
        const pd = tmpl.params.find(p => p.name === 'thickness_mm')
        const chips = CHIPS.thickness_mm!.filter(c => !pd || ((pd.min == null || c.value >= pd.min) && (pd.max == null || c.value <= pd.max)))
        out.push(question({ id: 'q_thickness', field: 'thickness_mm', text: 'How thick is your board?', chips: chips.length ? chips : CHIPS.thickness_mm!, free_text: true }))
      }
      if (out.length >= MAX_QUESTIONS_PER_TURN) break
    }
    return out
  }

  /** Apply one edit. Returns a plain-language error, or null. */
  private apply(state: ConvState, e: Edit, changes: string[]): string | null {
    const spec = state.spec!
    let f = e.field
    if ((spec.object_type === 'coaster' || (spec.object_type === 'sign' && spec.shape === 'round')) && f in COASTER_ALIAS) f = COASTER_ALIAS[f]!
    if (!EDITABLE.has(f)) return null
    let v = e.value
    if (f === 'material') {
      if (v === '') return null
      try { v = this.lib.resolveMaterial(String(v)).key } catch (ex) {
        if (ex instanceof ForbiddenMaterial || ex instanceof UnknownMaterial) return ex.message
        throw ex
      }
    }
    if (f === 'material_label') { spec.material_label = String(v); return null }
    if (e.op === 'add' || e.op === 'mul') {
      let cur = (spec as any)[f]
      if (cur == null) cur = effective(spec, f)
      if (cur == null) return null
      v = pyRound(e.op === 'add' ? cur + Number(v) : cur * Number(v), 2)
    } else if (f === 'text') {
      v = String(v)
      if (v === '') { spec.text = null; spec.provenance = { ...(spec.provenance ?? {}), text: 'user' }; return null }
    }
    if (!fieldOk(f, v)) return "I couldn't use that value."
    if (NUM_FIELDS.has(f) && typeof v === 'string') v = Number(v)
    const before = (spec as any)[f]
    const nw: Spec = { ...structuredClone(spec), [f]: v }
    nw.provenance = { ...(spec.provenance ?? {}), [f]: state.generated ? 'edit' : 'user' }
    state.spec = nw
    if (before !== v) changes.push(`${f}: ${pyRepr(before, f)} -> ${pyRepr(v, f)}`)
    return null
  }

  private fallbackSpec(spec: Spec): Spec {
    const w = Math.min(spec.width_mm || spec.diameter_mm || 150, 400)
    return newSpec({ object_type: 'sign', material: spec.material, material_label: spec.material_label, thickness_mm: spec.thickness_mm || 12.7,
      width_mm: w, length_mm: Math.min(spec.length_mm || pyRound(w * 0.6, 1), 400), text: spec.text, title: 'plate', provenance: { ...(spec.provenance ?? {}) } })
  }

  private finish(state: ConvState, r: AgentReply): AgentReply {
    state.history.push({ role: 'assistant', text: r.reply })
    r.spec = state.spec
    return r
  }
}

const NUM_FIELDS = new Set(['thickness_mm', 'diameter_mm', 'width_mm', 'length_mm', 'corner_radius_mm', 'wall_mm', 'floor_mm', 'text_height_mm', 'text_depth_mm',
  'hole_diameter_mm', 'arm_mm', 'sketch_depth_mm', 'line_width_mm', 'groove_width_mm', 'groove_depth_mm', 'groove_inset_mm'])
const BOOL_FIELDS = new Set(['hanging_holes', 'juice_groove'])
function fieldOk(f: string, v: any): boolean {
  if (v === null) return true
  if (NUM_FIELDS.has(f)) return typeof v === 'number' ? Number.isFinite(v) : !Number.isNaN(Number(v)) && String(v).trim() !== ''
  if (BOOL_FIELDS.has(f)) return typeof v === 'boolean'
  if (f === 'text_style') return v === 'pocket' || v === 'vcarve'
  if (f === 'sketch_mode') return ['cutout', 'engrave', 'pocket'].includes(v)
  return typeof v === 'string' || typeof v === 'number'
}
function pyRepr(v: any, f = ''): string {
  if (typeof v === 'number' && NUM_FIELDS.has(f)) return pyf(v)
  if (v === null || v === undefined) return 'None'
  if (typeof v === 'boolean') return v ? 'True' : 'False'
  if (typeof v === 'string') return v
  return String(v)
}
