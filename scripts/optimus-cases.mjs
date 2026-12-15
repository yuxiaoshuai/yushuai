// Shared offline inputs and geometry probes. Keep both measuring tools on the same fixtures.
const pose = (joints, extra = {}, duration = 0.9) => ({
  type: 'pose',
  duration,
  ...(joints && { joints }),
  ...extra,
})
const goal = (effector, target, options = {}) => ({ effector, target, ...options })
const touch = (effector, target, options = {}) =>
  goal(effector, target, { mode: 'touch', ...options })
const lock = (effector) => ({ effector, mode: 'lock' })
const both = (bone, axis, v) => ({ [bone + 'L:' + axis]: v, [bone + 'R:' + axis]: v })
const legs = (hip, knee) => ({ ...both('thigh', 'x', hip), ...both('shin', 'x', knee) })
const bilateral = (make) => [make('left_', 1), make('right_', -1)]
const feet = ['left_foot', 'right_foot']
export const palms = ['left_palm', 'right_palm']
const flat = { orientation: [0, -1, 0] }
const stand = { type: 'stand', duration: 1.2 }
const wait = { type: 'wait', duration: 1 }
const salute = pose(
  { 'forearmR:x': 98, 'upper_armR:z': 60 },
  {
    contacts: [touch('right_index_tip', 'right_temple', { pole: [-1, 0, 0.2] })],
    support: feet,
  },
)
const wave = [-0.42, -0.19, -0.43, -0.22].map((x, i) =>
  pose(
    { spreadR: 55 },
    {
      targets: [goal('right_palm', [x, 1.56, 0.26], { orientation: [0, 0, 1] })],
    },
    i ? 0.42 : 0.95,
  ),
)
const wide = pose(
  { ...legs(70, 98), ...both('thigh', 'y', -30), 'spine:x': 12 },
  {
    targets: bilateral((s, x) => goal(s + 'foot', [0.34 * x, 0, 0.08], flat)),
    support: feet,
  },
)
const sitting = pose(
  { ...legs(90, 90), ...both('upper_arm', 'x', 20) },
  {
    support: ['seat'],
    constraints: { seat: [0, 0.43, -0.2], upright: 0.8 },
  },
  1.3,
)
const crossed = {
  'thighR:x': 114,
  'thighR:y': 24,
  'thighR:z': -14,
  'shinR:x': 88,
}
const oneLeg = pose(
  { 'thighR:x': 60, 'shinR:x': 90 },
  {
    contacts: [lock('left_foot')],
    support: ['left_foot'],
  },
)
const overhead = {
  ...both('upper_arm', 'x', 158),
  ...both('upper_arm', 'z', -13),
  ...both('hand', 'z', -72),
}
const handFloor = (z) => bilateral((s, x) => goal(s + 'palm', [x * 0.22, 0, z], flat))
const press = (tilt, shoulder, elbow, entering = false) =>
  pose(
    {
      'root:x': tilt,
      ...both('upper_arm', 'x', shoulder),
      ...both('forearm', 'x', elbow),
      ...both('hand', 'z', -73),
      ...both('foot', 'x', 23),
      ...both('toe', 'x', 46),
    },
    {
      targets: [
        ...handFloor(0.44),
        ...(entering ? bilateral((s, x) => goal(s + 'toe', [0.11 * x, 0, -0.84])) : []),
      ],
      support: [...palms, 'left_toe', 'right_toe'],
    },
    1.35,
  )
const takeoff = pose(legs(28, 50), {}, 0.38)
const airborne = (key, angle, z = 0) => [
  takeoff,
  pose(
    { ...legs(55, 93), 'root:ty': 0.32, [key]: angle / 2, 'root:tz': z / 2 },
    { support: [] },
    0.32,
  ),
  pose({ ...legs(0, 0), 'root:ty': 0, [key]: angle, 'root:tz': z }, {}, 0.32),
]
const cartwheel = [
  pose({ ...overhead, 'root:z': -40, 'thighR:z': 44 }, { support: ['left_foot'] }, 0.8),
  pose(
    { 'root:z': -138, 'thighL:z': 50, 'root:tx': 0.32, 'pelvis:z': 0 },
    {
      targets: [goal('left_palm', [0.7, 0, 0.14], flat)],
      support: ['left_palm'],
    },
    0.65,
  ),
  // Inversion swaps left/right in world X. Add the second anchor while
  // retaining the first, then release the trailing hand before landing.
  pose(
    { 'root:z': -180, 'root:tx': 0.9, 'pelvis:z': 0 },
    {
      targets: [goal('right_palm', [1.1, 0, 0.14], flat)],
      support: palms,
    },
    0.38,
  ),
  pose({ 'root:z': -225, 'root:tx': 1.5, 'pelvis:z': 0 }, { support: ['right_palm'] }, 0.38),
  pose(
    { 'root:z': -325, 'root:tx': 1.7, 'thighR:z': 0, 'pelvis:z': 0 },
    { support: ['right_foot'] },
    0.65,
  ),
  pose(
    {
      'root:z': -360,
      'thighL:z': 0,
      ...both('upper_arm', 'x', 0),
      ...both('upper_arm', 'z', 0),
      ...both('hand', 'z', 0),
    },
    { support: feet },
  ),
]

// Each observation reads actual FK or an independently accumulated motion
// extent. A good target residual alone cannot tell if the gesture made sense.
const gap =
  (a, b) =>
  ({ p }) => ({ gapM: p[a].distanceTo(p[b]) })
const pair =
  (a, b) =>
  ({ p }) => ({
    leftGapM: p['left_' + a].distanceTo(p['left_' + b]),
    rightGapM: p['right_' + a].distanceTo(p['right_' + b]),
  })
const legGeometry = ({ p }) => ({
  pelvisM: p.pelvis.y,
  kneeWidthM: p.left_knee.x - p.right_knee.x,
  footWidthM: p.left_foot.x - p.right_foot.x,
})
const crossGeometry = ({ p }) => ({
  kneeOverlapM: p.right_knee.x - p.left_knee.x,
  kneeRiseM: p.right_knee.y - p.left_knee.y,
  seatM: p.seat.y,
})
const jumpGeometry = ({ peak, p }) => ({ peakClearanceM: peak, forwardM: p.pelvis.z })
const turn = (axis) => (ctx) => ({ turnDeg: ctx.rotation['root:' + axis], ...jumpGeometry(ctx) })
const handHeight = ({ p }) => ({ leftM: p.left_palm.y, rightM: p.right_palm.y })
const rest = ({ final }) => ({ maxAbsChannel: Math.max(...Object.values(final).map(Math.abs)) })
const waveRange = ({ waveX }) => ({
  raisedSamples: waveX.length,
  raisedPalmRangeM: waveX.length ? Math.max(...waveX) - Math.min(...waveX) : 0,
})
export const cases = [
  ['敬礼', [salute], gap('right_index_tip', 'right_temple')],
  ['挥手', wave, waveRange],
  [
    '摸头',
    [
      pose(
        { 'upper_armR:x': 120 },
        {
          contacts: [touch('right_palm', 'head_top', { normal: [0, 1, 0] })],
        },
      ),
    ],
    gap('right_palm', 'head_top'),
  ],
  [
    '摸下巴',
    [
      pose(
        { 'forearmR:x': 98 },
        {
          contacts: [touch('right_index_tip', 'chin')],
        },
      ),
    ],
    gap('right_index_tip', 'chin'),
  ],
  [
    '双手叉腰',
    [
      pose(both('forearm', 'x', 80), {
        contacts: bilateral((s, x) => touch(s + 'palm', s + 'waist', { pole: [x, 0, -0.2] })),
      }),
    ],
    pair('palm', 'waist'),
  ],
  [
    '双手抱胸',
    [
      pose(both('forearm', 'x', 100), {
        targets: bilateral((s, x) =>
          goal(s + 'palm', [-x * 0.135, 1.3 + x * 0.05, 0.16], { pole: [x, -1, 0] }),
        ),
      }),
    ],
    ({ p }) => ({ handsCrossedM: p.right_palm.x - p.left_palm.x }),
  ],
  [
    '双手合十',
    [
      pose(both('forearm', 'x', 90), {
        targets: bilateral((s, x) =>
          goal(s + 'palm', [x * 0.002, 1.3, 0.32], { orientation: [-x, 0, 0] }),
        ),
        contacts: [{ effector: 'left_palm', target: 'right_palm', mode: 'allow' }],
      }),
    ],
    gap('left_palm', 'right_palm'),
  ],
  [
    '双手抱头',
    [
      pose(
        { ...both('upper_arm', 'z', 80), ...both('forearm', 'x', 100) },
        {
          contacts: bilateral((s, x) => touch(s + 'palm', s + 'temple', { pole: [x, 0, 0] })),
        },
      ),
    ],
    pair('palm', 'temple'),
  ],
  [
    '左手摸右肩',
    [
      pose(
        { 'upper_armL:x': 55, 'forearmL:x': 105 },
        {
          contacts: [touch('left_palm', 'right_shoulder')],
        },
      ),
    ],
    gap('left_palm', 'right_shoulder'),
  ],
  [
    '用右手食指指向左上方',
    [
      pose(
        { gripR: 90, indexR: 0 },
        {
          targets: [goal('right_index_tip', [0.21, 1.74, 0.38], { orientation: [1, 1, 0.3] })],
        },
      ),
    ],
    ({ k }) => ({ direction: k.normal('right_index_tip').toArray() }),
  ],
  ['扎马步', [wide], legGeometry],
  [
    '深蹲',
    [
      pose(
        { ...legs(95, 120), 'spine:x': 24, ...both('upper_arm', 'x', 85) },
        {
          contacts: feet.map(lock),
          support: feet,
        },
        1.4,
      ),
    ],
    legGeometry,
  ],
  [
    '弓步',
    [
      pose(
        { 'thighL:x': 62, 'shinL:x': 73, 'thighR:x': -24 },
        {
          targets: [
            goal('left_foot', [0.14, 0, 0.42], flat),
            goal('right_foot', [-0.13, 0, -0.34], flat),
          ],
          support: feet,
        },
      ),
    ],
    ({ p }) => ({ lengthM: p.left_foot.z - p.right_foot.z }),
  ],
  [
    '单膝跪地',
    [
      pose(
        { 'thighL:x': 88, 'shinL:x': 90, 'shinR:x': 105 },
        {
          targets: [goal('left_foot', [0.11, 0, 0.45], flat)],
          support: ['left_foot', 'right_knee'],
        },
        1.2,
      ),
    ],
    ({ p }) => ({ kneeM: p.right_knee.y, footM: p.left_foot.y }),
  ],
  [
    '双膝跪地',
    [
      pose(
        both('shin', 'x', 105),
        {
          support: ['left_knee', 'right_knee'],
        },
        1.2,
      ),
    ],
    ({ p }) => ({ maxKneeM: Math.max(p.left_knee.y, p.right_knee.y) }),
  ],
  ['单脚站立', [oneLeg], ({ p }) => ({ leftM: p.left_foot.y, rightM: p.right_foot.y })],
  [
    '抬腿',
    [
      pose(
        { 'thighL:x': 72, 'shinL:x': 16 },
        {
          support: ['right_foot'],
        },
      ),
    ],
    ({ p }) => ({ raisedFootM: p.left_foot.y }),
  ],
  ['坐下', [sitting], ({ p }) => ({ seatM: p.seat.y, seatZ: p.seat.z })],
  ['跷二郎腿', [sitting, pose(crossed, { support: ['seat'] })], crossGeometry],
  [
    '盘腿坐下',
    [
      sitting,
      pose(
        {
          ...legs(115, 122),
          ...both('thigh', 'y', -34),
          ...both('thigh', 'z', -18),
        },
        {
          constraints: { seat: [0, 0, 0] },
          support: ['seat'],
          targets: [
            goal('right_ankle', [0.08, 0.13, 0.24]),
            goal('left_ankle', [-0.08, 0.08, 0.33]),
          ],
        },
        1.4,
      ),
    ],
    ({ p, k }) => ({
      seatM: p.seat.y,
      shellHeightM: k.bottom('seat'),
      ankleCrossM: p.right_ankle.x - p.left_ankle.x,
    }),
  ],
  ['原地跳跃', airborne('root:x', 0), jumpGeometry],
  ['向前跳跃', airborne('root:x', 0, 0.5), jumpGeometry],
  ['原地旋转360度', [pose({ 'root:y': 360 }, { easing: 'linear' }, 1.5)], turn('y')],
  ['向左侧手翻', cartwheel, (ctx) => ({ ...turn('z')(ctx), handFrames: ctx.handFrames })],
  ['向右侧空翻', airborne('root:z', 360), turn('z')],
  ['前空翻', airborne('root:x', 360), turn('x')],
  ['后空翻', airborne('root:x', -360), turn('x')],
  [
    '双手撑地倒立',
    [pose(overhead), pose({ 'root:x': 180 }, { targets: handFloor(-0.14), support: palms }, 1.8)],
    ({ p }) => ({ handM: Math.max(p.left_palm.y, p.right_palm.y), footM: p.left_foot.y }),
  ],
  [
    '俯卧撑',
    [press(73, 78, 10, true), press(83, 34, 100), press(73, 78, 10)],
    ({ chest }) => ({ chestHeightsM: chest }),
  ],
  [
    '先向我敬礼，然后挥手，最后自然站立',
    [salute, ...wave, stand],
    (ctx) => ({ ...waveRange(ctx), ...rest(ctx) }),
  ],
  [
    '保持扎马步的姿势，双手向前伸直',
    [
      wide,
      pose(both('upper_arm', 'x', 85), {
        contacts: feet.map(lock),
        support: feet,
      }),
    ],
    (ctx) => ({ ...legGeometry(ctx), reachZ: ctx.p.right_palm.z - ctx.p.chest.z }),
  ],
  [
    '左脚单脚站立，双手展开保持平衡',
    [
      oneLeg,
      pose(both('upper_arm', 'z', 82), {
        support: ['left_foot'],
      }),
    ],
    ({ p }) => ({ spanM: p.left_palm.x - p.right_palm.x, rightFootM: p.right_foot.y }),
  ],
  [
    '坐下后将右腿搭在左腿上，双手自然放在膝盖附近',
    [
      sitting,
      pose(crossed, { support: ['seat'] }),
      pose(null, {
        targets: bilateral((s) => goal(s + 'palm', s + 'knee', { offset: [0, 0.08, 0.02] })),
        support: ['seat'],
      }),
    ],
    (ctx) => ({ ...crossGeometry(ctx), ...pair('palm', 'knee')(ctx) }),
  ],
  [
    '右手摸左肩，同时将头转向右侧',
    [
      pose(
        {
          'head:y': -42,
          'upper_armR:x': 60,
          'forearmR:x': 102,
        },
        { contacts: [touch('right_palm', 'left_shoulder')] },
      ),
    ],
    (ctx) => ({ ...gap('right_palm', 'left_shoulder')(ctx), headDeg: ctx.final['head:y'] }),
  ],
  [
    '向左转身90度，弯腰鞠躬，然后保持当前朝向',
    [
      pose({ 'root:y': 90 }),
      pose({ 'spine:x': 28, 'chest:x': 18 }),
      pose({ 'spine:x': 0, 'chest:x': 0 }),
      wait,
    ],
    ({ final, headLow }) => ({ yawDeg: final['root:y'], headLowM: headLow }),
  ],
]
export const conversation = [
  ['举起右手', [pose({ 'upper_armR:x': 92, 'forearmR:x': 28 })], handHeight],
  [
    '再高一点',
    [pose({ 'upper_armR:x': 128 })],
    ({ p, start }) => ({ liftM: p.right_palm.y - start.right_palm.y }),
  ],
  [
    '不要动右手，把左手也举起来',
    [
      pose(
        { 'upper_armL:x': 126, 'forearmL:x': 28 },
        {
          contacts: [lock('right_palm')],
        },
      ),
    ],
    (ctx) => ({ ...handHeight(ctx), rightDriftM: ctx.rightDrift }),
  ],
  ['保持这个姿势', [wait], ({ maxStepM, rightDrift }) => ({ maxStepM, rightDriftM: rightDrift })],
  ['慢慢放下左手', [pose({ 'upper_armL:x': 0, 'forearmL:x': 0 }, {}, 2.6)], handHeight],
  ['恢复自然站立', [stand], rest],
]
