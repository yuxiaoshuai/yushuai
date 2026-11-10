/** Catalog options describe the UI only; local and server sessions validate again. */
export function botOptions(game) {
  const { min, max, default: selected } = game?.bots || {}
  if (![min, max, selected].every(Number.isSafeInteger) || min < 1 || max > 64 || min > max || selected < min || selected > max) {
    throw new TypeError('Invalid local bot range')
  }
  return Array.from({ length: max - min + 1 }, (_, index) => min + index)
}

export function validateBotCount(game, count) {
  if (!botOptions(game).includes(count)) throw new RangeError('Invalid bot count')
  return count
}
