import { landmarkNames } from './landmarks.js'
import { byBone, channels, joints } from './skeleton.js'

export class DialogueError extends Error {}
export function check(ok, message = '模型的动作格式不正确，本次没有执行。请换个说法再试。') {
  if (!ok) throw new DialogueError(message)
}

// One source for the JSON Schema and the local decoder. Only these closed,
// data-only descriptors are interpreted. Provider output never supplies a schema.
const number = (minimum, maximum) => ({ type: 'number', minimum, maximum })
const list = (items, maxItems, minItems = 1) => ({ type: 'array', items, minItems, maxItems })
const vector = (limit) => list(number(-limit, limit), 3, 3)
const object = (properties, required = [], any = []) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  ...(required.length && { required }),
  ...(any.length && { anyOf: any.map((key) => ({ required: [key] })) }),
})
const tagged = (tag, variants) => ({
  oneOf: Object.entries(variants).map(([name, shape]) => ({
    ...shape,
    properties: { [tag]: { const: name }, ...shape.properties },
    required: [tag, ...(shape.required ?? [])],
  })),
})
const channelMap = (field) =>
  object(Object.fromEntries(channels.map((row) => [row.key, field(row)])))
const progress = number(0, 1)
const duration = number(0.06, 5)
const position = vector(5)
const seat = { ...position, prefixItems: [position.items, number(0, 2), position.items] }
const direction = { ...vector(1), not: { const: [0, 0, 0] } }
const landmark = { enum: landmarkNames }
const tolerance = number(0.0001, 0.2)
const reference = [
  {
    properties: {
      space: { enum: ['world', 'robot'] },
      target: { anyOf: [position, landmark] },
    },
  },
  {
    properties: { space: { enum: ['landmark'] }, target: landmark },
    required: ['space', 'target'],
  },
  {
    properties: { space: { enum: ['bone'] }, target: { enum: [...byBone.keys()] } },
    required: ['space', 'target'],
  },
]
const spatial = {
  effector: landmark,
  // The space-specific branches below supply the two field definitions.
  target: true,
  space: true,
  offset: vector(2),
  orientation: direction,
  pole: direction,
  priority: { type: 'integer', minimum: 0, maximum: 5 },
  hard: { type: 'boolean' },
  weight: { type: 'number', exclusiveMinimum: 0, maximum: 1 },
  tolerance,
  delay: number(0, 0.9),
  trajectory: list(position, 4),
}
const goal = (fields, required, any) => ({
  ...object(fields, required, any),
  oneOf: reference,
  dependentRequired: { offset: ['target'], distance: ['target'], trajectory: ['target'] },
})
const contact = {
  ...spatial,
  duration: number(0.06, 30),
  normal: direction,
  distance: number(0, 0.2),
}
const supportNames = [
  'seat',
  'pelvis',
  ...['left_', 'right_'].flatMap((s) =>
    ['foot', 'toe', 'heel', 'palm', 'knee'].map((p) => s + p),
  ),
]
const fields = {
  duration,
  joints: channelMap(({ min, max }) => number(min, max)),
  targets: list(goal(spatial, ['effector'], ['target', 'orientation']), 8),
  contacts: list(
    tagged('mode', {
      lock: goal(contact, ['effector']),
      touch: goal(contact, ['effector', 'target']),
      allow: object(
        { effector: landmark, target: landmark, duration: contact.duration, tolerance },
        ['effector', 'target'],
      ),
      release: object({ effector: landmark }, ['effector']),
    }),
    8,
  ),
  support: { ...list({ enum: supportNames }, 6, 0), uniqueItems: true },
  constraints: object(
    { balance: progress, upright: progress, seat },
    [],
    ['balance', 'upright', 'seat'],
  ),
  hold: number(0, 5),
  coordination: progress,
  easing: { enum: ['natural', 'linear', 'mechanical', 'smooth', 'fast'] },
  timing: channelMap(() => ({ $ref: '#/$defs/timing' })),
}
const idle = object({ duration, joints: object({}) }, ['duration'])
export const motionSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $defs: {
    timing: {
      ...object({ delay: number(0, 0.9), end: number(0.1, 1) }, [], ['delay', 'end']),
      description: '归一化时间。默认 delay 为 0，end 为 1，两者至少相差 0.1。',
    },
  },
  ...object(
    {
      reply: { type: 'string', minLength: 1, maxLength: 1200 },
      actions: list(
        tagged('type', {
          pose: object(
            fields,
            ['duration'],
            ['joints', 'targets', 'contacts', 'support', 'constraints'],
          ),
          wait: idle,
          stand: idle,
        }),
        32,
        0,
      ),
    },
    ['reply', 'actions'],
  ),
}

// Decode only known properties and issue errors with trusted field names.
// A failed validation may be included in a user-initiated retry.
function decode(schema, value, path) {
  const invalid = path + ' 的值或格式无效。'
  if (schema.$ref) return decode(motionSchema.$defs[schema.$ref.split('/').at(-1)], value, path)
  if (schema.oneOf && !schema.type) {
    // tagged() places the discriminator first in the required list.
    const branch = schema.oneOf.find(
      ({ properties, required: [key] }) => value?.[key] === properties[key].const,
    )
    check(branch, invalid)
    return decode(branch, value, path)
  }
  if (schema.enum) check(schema.enum.includes(value), invalid)
  else if ('const' in schema) check(schema.const === value, invalid)
  else if (schema.type === 'object') {
    check(value && Object.getPrototypeOf(value) === Object.prototype, invalid)
    const has = (key) => Object.hasOwn(value, key)
    check(!schema.required || schema.required.every(has), path + ' 缺少必要字段。')
    check(!schema.anyOf || schema.anyOf.some((x) => x.required.every(has)), invalid)
    const coordinates = schema.oneOf?.find(({ properties }) =>
      properties.space.enum.includes(has('space') ? value.space : 'world'),
    )
    if (schema.oneOf)
      check(coordinates && (!coordinates.required || coordinates.required.every(has)), invalid)
    const result = {}
    for (const [key, entry] of Object.entries(value)) {
      check(Object.hasOwn(schema.properties, key), path + ' 含有不支持的字段。')
      const needs = schema.dependentRequired?.[key]
      check(!needs || needs.every(has), path + '.' + key + ' 缺少目标位置。')
      const field = coordinates?.properties[key] ?? schema.properties[key]
      result[key] = decode(field, entry, path + '.' + key)
    }
    return result
  } else if (schema.type === 'array') {
    check(
      Array.isArray(value) &&
        value.length >= schema.minItems &&
        value.length <= schema.maxItems,
      invalid,
    )
    const entries = Array.from(value, (entry, index) =>
      decode(schema.prefixItems?.[index] ?? schema.items, entry, path + '[' + index + ']'),
    )
    if (schema.uniqueItems) check(new Set(entries).size === entries.length, invalid)
    if (schema.not)
      check(
        entries.some((v, i) => v !== schema.not.const[i]),
        invalid,
      )
    return entries
  } else if (schema.type === 'number' || schema.type === 'integer') {
    check(
      Number.isFinite(value) && (schema.type !== 'integer' || Number.isInteger(value)),
      invalid,
    )
    const tooLow =
      'minimum' in schema ? value < schema.minimum : value <= schema.exclusiveMinimum
    if (tooLow || value > schema.maximum) {
      const row = joints.get(path.split('.').at(-1))
      if (!row) throw new DialogueError(invalid)
      throw new DialogueError(
        path +
          ' 的「' +
          row.title +
          '」应在 ' +
          row.min +
          ' 到 ' +
          row.max +
          row.unit +
          ' 之间，未执行整组动作。',
      )
    }
  } else if (schema.type === 'string') {
    check(
      typeof value === 'string' &&
        value.trim().length >= schema.minLength &&
        value.length <= schema.maxLength,
      invalid,
    )
  } else if (schema.type === 'boolean') check(typeof value === 'boolean', invalid)
  else if (schema.anyOf) {
    const branch = schema.anyOf.find(
      (s) => s.enum?.includes(value) || (s.type === 'array' && Array.isArray(value)),
    )
    check(branch, invalid)
    return decode(branch, value, path)
  } else throw new Error('未知的本地动作协议字段')
  return value
}

function validateTarget({ effector, target, space, trajectory }, prefix) {
  check(space === 'bone' || target !== effector, prefix + '不能将末端指向自身。')
  check(!trajectory || Array.isArray(target), prefix + '途经点需要数值目标位置。')
}

function validateFrame(step, prefix) {
  const { targets = [], contacts = [], support = [], constraints, timing, joints } = step
  check(
    Object.keys(joints ?? {}).length ||
      targets.length ||
      contacts.length ||
      step.support ||
      constraints,
    prefix + '缺少动作参数。',
  )
  check(
    targets.length + contacts.length + support.length <= 16,
    prefix + '空间约束最多 16 项。',
  )
  const active = new Set()
  for (const target of targets) {
    validateTarget(target, prefix)
    check(!active.has(target.effector), prefix + '同一末端不能重复指定目标。')
    active.add(target.effector)
  }
  const seen = new Set()
  for (const c of contacts) {
    validateTarget(c, prefix)
    check(!seen.has(c.effector), prefix + '同一末端不能重复指定接触。')
    seen.add(c.effector)
    if (c.mode === 'lock' || c.mode === 'touch')
      check(!active.has(c.effector), prefix + '请在接触中直接指定末端目标。')
    if (c.mode === 'release') {
      const seat = ['seat', 'pelvis'].includes(c.effector)
      const loaded = seat
        ? constraints?.seat || support.includes('pelvis') || support.includes('seat')
        : support.includes(c.effector)
      check(!loaded, prefix + '释放的末端不能同时支撑。')
    }
  }
  check(
    !support.includes('pelvis') || !support.includes('seat'),
    prefix + '骨盆与坐面只能指定一个支撑。',
  )
  for (const [key, { delay = 0, end = 1 }] of Object.entries(timing ?? {})) {
    check(joints && Object.hasOwn(joints, key), prefix + '局部节奏需要对应的关节。')
    // The time scaler divides by this width. An arbitrarily small positive
    // interval can overflow even when both endpoints are finite.
    check(end - delay >= 0.1 - 1e-12, prefix + '局部动作至少占本帧时长的 10%。')
  }
}

// A frame can inherit locks from earlier frames. Bound the combined work
// before playback, including contacts that expire partway through a reach.
function budget(holds, step, start, prefix) {
  const arrival = start + step.duration
  const changes = [...(step.targets ?? []), ...(step.contacts ?? [])]
  const supports = new Set(step.support?.map((s) => (s === 'pelvis' ? 'seat' : s)))
  const live = holds.filter((h) => h.until > start + 1e-9)
  if (!step.support) {
    for (const h of live) if (h.load) supports.add(h.effector)
  }
  if (step.constraints?.seat) supports.add('seat')
  for (const c of changes) if (c.mode === 'release') supports.delete(c.effector)

  const pending = live.filter(
    (h) =>
      (!h.load || supports.has(h.effector)) &&
      !changes.some((c) => c.effector === h.effector && (c.mode !== 'allow' || h.allow)),
  )
  for (const { effector, mode, duration } of changes) {
    if (mode === 'release') continue
    const load = mode !== 'allow' && supports.has(effector)
    const lifetime = duration ?? (load || mode === 'lock' ? Infinity : 0)
    pending.push({ effector, load, allow: mode === 'allow', until: arrival + lifetime })
  }
  for (const effector of supports)
    if (!pending.some((h) => h.load && h.effector === effector))
      pending.push({ effector, load: true, until: Infinity })
  check(pending.length <= 16, prefix + '连同延续的接触最多 16 项，请先释放不再使用的锁定。')
  return pending.filter((h) => h.until > arrival + 1e-9)
}

export function validatePlan(data) {
  check(
    typeof data?.reply === 'string' && data.reply.trim() && data.reply.length <= 1200,
    '没有收到有效的文字回复，请重试。',
  )
  check(
    Array.isArray(data.actions) &&
      data.actions.length <= motionSchema.properties.actions.maxItems,
    '请让模型返回不超过 32 帧的关节参数数组。',
  )
  const { reply, actions } = decode(motionSchema, data, '动作')
  let seconds = 0,
    airborne = false,
    holds = []
  for (const [i, step] of actions.entries()) {
    const prefix = '第 ' + (i + 1) + ' 帧'
    const start = seconds
    seconds += step.duration + (step.hold ?? 0)
    if (step.type !== 'pose') {
      check(
        step.type !== 'wait' || !airborne,
        prefix + '不能在空中静止，请按连续飞行轨迹生成并落地。',
      )
      airborne = false
      if (step.type === 'stand') holds = []
      delete step.joints
      continue
    }
    validateFrame(step, prefix)
    if (step.joints?.['root:ty'] !== undefined) airborne = step.joints['root:ty'] > 0
    if (airborne)
      check(
        !step.hold &&
          !step.constraints?.seat &&
          !step.support?.length &&
          !step.contacts?.some((c) => c.mode === 'lock'),
        prefix + '空中不能保持、锁定或指定支撑点。',
      )
    holds = airborne ? [] : budget(holds, step, start, prefix)
  }
  check(!airborne, '动作在空中结束，请补充 root:ty 为 0 的接地帧和缓冲姿态。')
  check(seconds <= 30 + 1e-9, '动作总时长超过 30 秒，请拆成几次发给我。')
  return { reply: reply.trim(), actions, seconds }
}
