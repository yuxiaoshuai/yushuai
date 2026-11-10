// The public catalog contains metadata only; each game is imported by its route.
export const gameRegistry = Object.freeze({
  'tank-battle': Object.freeze({
    gameId: 'tank-battle',
    title: '坦克大战',
    routePath: '/demo/tank-battle',
    available: true,
    players: Object.freeze({ min: 2, max: 4 }),
    bots: Object.freeze({ min: 1, max: 3, default: 1 }),
  }),
})
