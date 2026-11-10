import { canAuthor, requireAuthor } from './access.js'
import { inTransaction, openDatabase, requestResult, userError } from './database.js'
import { blogApi } from './server.js'

export const MEDIA_LIMITS = Object.freeze({
  mimeTypes: Object.freeze(['image/jpeg', 'image/png', 'image/webp']),
  maxBytes: 10 * 1024 * 1024,
  maxWidth: 12000,
  maxHeight: 12000,
  maxPixels: 40 * 1000 * 1000,
  accept: 'image/jpeg,image/png,image/webp',
})

async function decodeImage(file) {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file)
    const dimensions = { width: bitmap.width, height: bitmap.height }
    bitmap.close()
    return dimensions
  }
  const url = URL.createObjectURL(file)
  try {
    return await new Promise((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
      image.onerror = () => reject(userError('图片无法读取，请检查文件是否损坏。', 'MEDIA_INVALID'))
      image.src = url
    })
  } finally { URL.revokeObjectURL(url) }
}

function detectedMime(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) return 'image/png'
  if (String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp'
  return ''
}

export async function validateImage(file, decodeDimensions = decodeImage) {
  if (!(file instanceof Blob) || !MEDIA_LIMITS.mimeTypes.includes(file.type)) throw userError('仅支持 JPG、PNG 和 WebP 图片。', 'MEDIA_TYPE')
  if (!file.size) throw userError('图片文件为空，请重新选择。', 'MEDIA_INVALID')
  if (file.size > MEDIA_LIMITS.maxBytes) throw userError('单张图片不能超过 10 MB。', 'MEDIA_SIZE')
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  if (detectedMime(header) !== file.type) throw userError('图片格式与文件内容不符，请选择有效的 JPG、PNG 或 WebP 图片。', 'MEDIA_INVALID')
  let dimensions
  try { dimensions = await decodeDimensions(file) }
  catch (error) { if (typeof error.code === 'string') throw error; throw userError('图片无法读取，请检查文件是否损坏。', 'MEDIA_INVALID') }
  const { width, height } = dimensions
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) throw userError('图片尺寸无效。', 'MEDIA_INVALID')
  if (width > MEDIA_LIMITS.maxWidth || height > MEDIA_LIMITS.maxHeight || width * height > MEDIA_LIMITS.maxPixels) {
    throw userError('图片宽高不能超过 12000 像素，总像素不能超过 4000 万。请缩小后重试。', 'MEDIA_DIMENSIONS')
  }
  return { width, height }
}

export function createMediaAdapter({ open = openDatabase, isAuthor = canAuthor, decodeDimensions = decodeImage } = {}) {
  return {
    mode: 'local',
    async save(file) {
      requireAuthor(isAuthor)
      const { width, height } = await validateImage(file, decodeDimensions)
      const mediaId = `local-${globalThis.crypto.randomUUID()}`
      await inTransaction(open, ['media'], 'readwrite', async transaction => {
        // Binary data is stored separately; article JSON contains only stable
        // IDs and layout metadata, never a blob URL or a base64 payload.
        await requestResult(transaction.objectStore('media').add({ mediaId, blob: file, width, height, createdAt: new Date().toISOString() }))
      })
      return { mediaId, width, height }
    },
    async resolve(mediaId) {
      if (typeof mediaId !== 'string' || !mediaId) return null
      return inTransaction(open, ['media'], 'readonly', async transaction => {
        const media = await requestResult(transaction.objectStore('media').get(mediaId))
        return media?.blob || null
      })
    },
  }
}

export function createServerMediaAdapter({ request = blogApi, isAuthor = canAuthor, decodeDimensions = decodeImage } = {}) {
  return {
    mode: 'server',
    async save(file) {
      requireAuthor(isAuthor)
      await validateImage(file, decodeDimensions)
      const body = new FormData()
      body.append('file', file, file.name || 'image')
      return request('/media', { method: 'POST', body })
    },
    async resolve(mediaId) {
      if (typeof mediaId !== 'string' || !mediaId) return null
      if (mediaId.startsWith('local-')) throw userError('这张图片仍保存在旧的本地草稿中，请重新选择并上传。', 'MEDIA_LOCAL')
      try { return await request(`/media/${encodeURIComponent(mediaId)}`, { blob: true }) }
      catch (error) { if (error.status === 404) return null; throw error }
    },
  }
}

// Components retain ownership of short-lived object URLs.
export const mediaAdapter = createServerMediaAdapter()
