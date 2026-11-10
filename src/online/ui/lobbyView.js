/** UI affordances mirror server state; none of these checks grant permission. */
export function getRoomActions(room, selfPlayerId, connected, busy = false) {
  const member = room?.members.find(item => item.playerId === selfPlayerId) || null
  const active = Boolean(room && room.state !== 'closed')
  const canControl = Boolean(active && connected && member && room.selfControl?.canControl)
  const owner = Boolean(member && room.ownerPlayerId === selfPlayerId)
  const waiting = room?.state === 'waiting'
  return {
    member,
    owner,
    canControl,
    canReady: canControl && waiting && !busy,
    canInvite: canControl && owner && waiting && room.members.length < room.capacity && !busy,
    canStart: canControl && owner && waiting && !busy
      && room.members.length >= (room.minPlayers || 2)
      && room.members.every(item => item.ready && item.connected),
    canLeave: canControl && !busy,
    canClaim: Boolean(active && connected && member && !room.selfControl?.canControl && !busy),
  }
}

export function inviteCandidates(players, selfPlayerId, excludedIds = []) {
  const excluded = new Set([selfPlayerId, ...excludedIds])
  return players.filter(player => player.status === 'available' && !excluded.has(player.playerId))
}

export function canRespondToInvite(invite, serverTime, connected, processing = false) {
  return Boolean(invite && invite.state === 'pending' && Number.isFinite(serverTime) && invite.expiresAt > serverTime && connected && !processing)
}

const errorMessages = {
  AUTH_REQUIRED: '登录状态已失效，请重新登录。',
  NETWORK_ERROR: '连接已断开，请等待重新连接。',
  CONNECTION_CLOSED: '连接已断开，请等待重新连接。',
  NOT_READY: '当前状态暂时无法操作，请稍后重试。',
  ROOM_FULL: '房间已满。',
  ROOM_NOT_WAITING: '房间已开始或关闭。',
  PLAYER_BUSY: '对方或你已在其他房间。',
  INVITE_EXPIRED: '邀请已过期。',
  INVITE_TERMINAL: '这条邀请已处理。',
  NOT_ALL_READY: '请等待所有成员在线并准备。',
  FORBIDDEN: '当前标签页没有这项操作权限。',
  STALE_CONTROL: '操作权限已转到其他标签页。',
  STALE_MATCH: '本局已结束，请返回房间或重新接受邀请。',
  RESUME_EXPIRED: '恢复时间已过，请重新创建或加入房间。',
  PLAYER_ELIMINATED: '你已淘汰，请等待本局结算。',
  NOT_FOUND: '房间或邀请已结束。',
  LOAD_TIMEOUT: '等待结束，房间已关闭。',
  RATE_LIMITED: '操作较快，请稍后再试。',
  CAPACITY_REACHED: '暂时无法创建房间，请稍后重试。',
  ACK_TIMEOUT: '操作尚未确认，请等待同步后再试。',
  CONFIRM_TIMEOUT: '操作尚未确认，请等待同步后再试。',
  SYNC_TIMEOUT: '操作尚未确认，请等待同步后再试。',
  CONNECTION_RESET: '连接已变化，请等待同步后再试。',
  NETWORK_OFFLINE: '网络已断开，请恢复网络后重试。',
  SERVER_ERROR: '本局暂时无法继续，请返回房间重试。',
}

export function onlineErrorMessage(error) {
  return errorMessages[error?.code] || '操作未完成，请稍后重试。'
}
