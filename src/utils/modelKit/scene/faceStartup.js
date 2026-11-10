const contextCreationError = /Error creating WebGL context/i

function releaseFailedCanvas(canvas) {
  // Three r176 may create a context with default attributes before throwing
  // for the requested attributes. Release that otherwise unowned context.
  try {
    canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext()
  } catch { /* A blocked graphics context cannot be released. */ }
  canvas.remove()
}

export function createFaceRenderer(createRenderer, createCanvas = () => document.createElement('canvas')) {
  for (const antialias of [true, false]) {
    const canvas = createCanvas()
    let contextStatus = ''
    const recordFailure = (event) => { contextStatus = event.statusMessage || '' }
    canvas.addEventListener('webglcontextcreationerror', recordFailure)
    try {
      // Keep the existing quality by default. Only a context-creation failure
      // permits a fresh-canvas retry without multisampling; never use WebGL1.
      return createRenderer({ canvas, antialias })
    } catch (cause) {
      releaseFailedCanvas(canvas)
      if (!contextCreationError.test(cause?.message || '')) throw cause
      if (!antialias) {
        const error = new Error(cause.message)
        error.code = 'FACE_WEBGL2_UNAVAILABLE'
        error.contextStatus = contextStatus
        throw error
      }
    } finally {
      canvas.removeEventListener('webglcontextcreationerror', recordFailure)
    }
  }
}

export function observeFaceSize(element, resize, environment = window) {
  if (typeof environment.ResizeObserver === 'function') {
    const observer = new environment.ResizeObserver(resize)
    observer.observe(element)
    return () => observer.disconnect()
  }
  environment.addEventListener('resize', resize)
  return () => environment.removeEventListener('resize', resize)
}

export function createFaceAnimationLoop(render, isCurrent, onError) {
  return () => {
    if (!isCurrent()) return
    try {
      render()
    } catch (error) {
      // Three r176 schedules the next rAF after this callback returns. Stopping
      // inside this callback would leave that new frame running indefinitely.
      queueMicrotask(() => { if (isCurrent()) onError(error) })
    }
  }
}

const phaseLabels = {
  renderer: '创建图形上下文',
  environment: '准备环境光',
  controls: '初始化交互',
  resize: '适配画面尺寸',
  render: '绘制画面',
  download: '下载模型',
  decode: '解码模型',
  model: '准备表情动画',
}

export function describeFaceFailure(error, phase) {
  const unavailable = error?.code === 'FACE_WEBGL2_UNAVAILABLE'
  const lost = error?.code === 'FACE_CONTEXT_LOST'
  const loadFailure = ['download', 'decode', 'model'].includes(phase)
  return {
    message: unavailable
      ? '当前浏览器未能创建 WebGL2 图形环境。请尝试在系统浏览器中打开；电脑端可检查图形加速设置后重启浏览器。'
      : lost
        ? '浏览器的三维图形连接已中断，请关闭其他三维页面后重新加载。'
        : loadFailure
          ? '面部模型或动画资源加载失败，请检查网络后重试。'
          : '三维场景初始化失败，请重新加载；这不一定是浏览器不支持 WebGL。',
    details: [
      `阶段：${phaseLabels[phase] || phase}`,
      `错误：${error?.code || (loadFailure ? 'FACE_MODEL_LOAD_FAILED' : 'FACE_SCENE_INIT_FAILED')}`,
      `原因：${String(error?.message || error || '未知错误').slice(0, 800)}`,
      error?.contextStatus ? `浏览器信息：${String(error.contextStatus).slice(0, 800)}` : '',
    ].filter(Boolean).join('\n'),
  }
}
