// The manual panel and the model share joint signs, units and limits.
export const sides = [
  ['R', '右', -1],
  ['L', '左', 1],
]
export const digits = [
  ['thumb', '拇指'],
  ['index', '食指'],
  ['middle', '中指'],
  ['ring', '无名指'],
  ['pinky', '小指'],
]
// Bone rotations are always expressed as deltas from the authored bind pose.
// UI sign conventions mirror the limbs so that "forward" means forward on either side.
const angle = (title, bone, axis, min, max, sign = 1) => ({
  title,
  bone,
  axis,
  min,
  max,
  sign,
  unit: '°',
  key: bone + ':' + axis,
})
export const groups = [
  {
    name: '头部与躯干',
    rows: [
      angle('左右转头', 'head', 'y', -65, 65),
      angle('抬头低头', 'head', 'x', -32, 32),
      angle('侧倾头部', 'head', 'z', -26, 26),
      angle('躯干转向', 'chest', 'y', -35, 35),
      angle('前后弯腰', 'spine', 'x', -18, 35),
      angle('左右侧弯', 'spine', 'z', -20, 20),
    ],
  },
]
for (const [side, label, s] of sides) {
  groups.push({
    name: label + '臂与手腕',
    rows: [
      angle('抬起肩膀', 'clavicle' + side, 'x', -18, 22),
      angle('肩部前抬', 'upper_arm' + side, 'x', -75, 160, -1),
      angle('手臂侧举', 'upper_arm' + side, 'z', -24, 160, -s),
      angle('上臂旋转', 'upper_arm' + side, 'y', -89, 89, s),
      angle('弯曲手肘', 'forearm' + side, 'x', -16, 125, -1),
      angle('前臂旋转', 'forearm_roll' + side, 'y', -89, 89, s),
      angle('手腕俯仰', 'hand' + side, 'x', -80, 80),
      angle('手腕侧弯', 'hand' + side, 'z', -75, 75, s),
      angle('手掌转向', 'hand' + side, 'y', -89, 89, s),
    ],
  })
}
for (const [side, label] of sides) {
  groups.push({
    name: label + '手与手指',
    rows: [['grip', '握拳'], ...digits, ['spread', '张指']].map(([digit, title]) => ({
      title,
      side,
      digit,
      key: digit + side,
      min: 0,
      max: 100,
      unit: '%',
    })),
  })
}
for (const [side, label, s] of sides) {
  groups.push({
    name: label + '腿与脚部',
    rows: [
      angle('向前抬腿', 'thigh' + side, 'x', -38, 116, -1),
      angle('向外抬腿', 'thigh' + side, 'z', -18, 76, -s),
      angle('大腿旋转', 'thigh' + side, 'y', -55, 55, s),
      angle('弯曲膝盖', 'shin' + side, 'x', -9, 124),
      angle('脚踝俯仰', 'foot' + side, 'x', -38, 47),
      angle('脚踝侧倾', 'foot' + side, 'y', -32, 32, s),
      angle('前脚掌', 'toe' + side, 'x', -22, 52),
    ],
  })
}

// Keep the manual panel compact. The model also controls the body transform, pelvis,
// neck, additional anatomical axes and each of the 30 individual phalanges.
const body = [
  ...['x', 'y', 'z'].map((axis, i) =>
    angle(['前后翻转', '水平转身', '左右侧翻'][i], 'root', axis, -1080, 1080),
  ),
  ...['tx', 'ty', 'tz'].map((axis, i) => ({
    ...angle(['向左位移', '整体离地', '向前位移'][i], 'root', axis, i === 1 ? 0 : -2, 2),
    unit: 'm',
  })),
  angle('骨盆前倾', 'pelvis', 'x', -55, 55),
  angle('骨盆转向', 'pelvis', 'y', -65, 65),
  angle('骨盆侧倾', 'pelvis', 'z', -42, 42),
  angle('腰部扭转', 'spine', 'y', -30, 30),
  angle('胸部前倾', 'chest', 'x', -24, 30),
  angle('胸部侧倾', 'chest', 'z', -24, 24),
  angle('颈部前倾', 'neck', 'x', -32, 32),
  angle('颈部转动', 'neck', 'y', -45, 45),
  angle('颈部侧倾', 'neck', 'z', -25, 25),
]
const extra = [{ name: '全身', rows: body }]
for (const [side, label, s] of sides) {
  const rows = [
    angle('锁骨前引', 'clavicle' + side, 'z', -20, 25, -s),
    angle('脚踝旋转', 'foot' + side, 'z', -25, 25, s),
  ]
  for (const [name, title] of digits) {
    const thumb = name === 'thumb'
    for (const segment of [1, 2, 3]) {
      const part = name + '0' + segment + side
      rows.push(
        angle(
          title + '第' + segment + '节弯曲',
          part,
          'x',
          segment === 1 ? -12 : 0,
          (thumb ? [45, 55, 75] : [90, 100, 80])[segment - 1],
        ),
      )
      if (segment === 1) {
        rows.push(angle(title + '外展', part, 'z', -25, 25, -s))
        if (thumb) rows.push(angle('拇指对掌', part, 'y', -35, 35, s))
      }
    }
  }
  extra.push({ name: label + '侧', rows })
}

export const joints = new Map(
  [...groups, ...extra].flatMap((g) => g.rows.map((r) => [r.key, { ...r, group: g.name }])),
)
export const channels = [...joints.values()]
export const byBone = new Map()
for (const row of channels) {
  if (!row.bone) continue
  if (!byBone.has(row.bone)) byBone.set(row.bone, [])
  byBone.get(row.bone).push(row)
}
export const rootAxes = ['root:x', 'root:y', 'root:z']
export const zeroPose = Object.freeze(Object.fromEntries(channels.map(({ key }) => [key, 0])))

// Read the actual loaded hierarchy. The payload contains only rig data, never the scene graph.
export function skeletonTree(bones) {
  if (byBone.size !== bones.size || [...bones.keys()].some((name) => !byBone.has(name)))
    throw new Error('骨骼与关节定义不一致')
  const parents = []
  for (const [key, { bone }] of bones) {
    if (!bone.parent?.isBone) continue
    const parent = bone.parent.name.replaceAll('.', '')
    parents.push([key, parent])
  }
  return Object.fromEntries(parents)
}
