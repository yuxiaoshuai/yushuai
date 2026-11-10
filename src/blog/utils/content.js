const ALIGNMENTS = new Set(['left', 'center', 'right'])
const BLOCK_TYPES = new Set(['paragraph', 'heading', 'blockquote', 'bulletList', 'orderedList', 'taskList', 'codeBlock', 'horizontalRule', 'table', 'mediaImage', 'mediaText'])
const CONTAINER_TYPES = new Set(['doc', ...BLOCK_TYPES, 'listItem', 'taskItem', 'tableRow', 'tableCell', 'tableHeader'])
const SIMPLE_MARKS = new Set(['bold', 'italic', 'underline', 'strike', 'code'])
// Match the shared Tiptap extension order. ProseMirror rejects duplicate or
// incorrectly ordered marks when checking externally supplied document JSON.
const MARK_ORDER = ['link', 'textStyle', 'bold', 'code', 'italic', 'strike', 'underline', 'highlight']
const MAX_DEPTH = 40
const MAX_NODES = 30000
const SLUG_PATTERN = /^[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*$/u

export function emptyContent() { return { type: 'doc', content: [{ type: 'paragraph' }] } }

export function safeUrl(value) {
  if (typeof value !== 'string') return ''
  const url = value.trim()
  if (!url || /[\u0000-\u0020\u007f-\u009f\\]/.test(url)) return ''
  if (/^https?:\/\//i.test(url)) {
    try { return ['http:', 'https:'].includes(new URL(url).protocol) ? url : '' } catch { return '' }
  }
  if (/^(mailto:|tel:)/i.test(url)) return url
  if (url.startsWith('#') || (url.startsWith('/') && !url.startsWith('//'))) return url
  return ''
}

function safeColor(value) {
  return typeof value === 'string' && /^#[a-f\d]{3}(?:[a-f\d]{3})?$/i.test(value) ? value : null
}

function finiteNumber(value, fallback, min, max) {
  const number = Number(value)
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback
}

function sanitizeMarks(marks) {
  if (!Array.isArray(marks)) return undefined
  const clean = marks.flatMap(mark => {
    if (!mark || typeof mark !== 'object') return []
    if (SIMPLE_MARKS.has(mark.type)) return [{ type: mark.type }]
    if (mark.type === 'link') {
      const href = safeUrl(mark.attrs?.href)
      return href ? [{ type: 'link', attrs: { href, target: '_blank', rel: 'noopener noreferrer nofollow' } }] : []
    }
    if (mark.type === 'textStyle' && safeColor(mark.attrs?.color)) return [{ type: 'textStyle', attrs: { color: safeColor(mark.attrs.color) } }]
    if (mark.type === 'highlight') return [{ type: 'highlight', attrs: { color: safeColor(mark.attrs?.color) || '#fef08a' } }]
    return []
  })
  if (clean.some(mark => mark.type === 'code')) return [{ type: 'code' }]
  const unique = [...new Map(clean.map(mark => [mark.type, mark])).values()]
  unique.sort((a, b) => MARK_ORDER.indexOf(a.type) - MARK_ORDER.indexOf(b.type))
  return unique.length ? unique : undefined
}

// JSON is the single content source. Only the shared editor schema and safe
// attributes survive persistence; pasted HTML never becomes renderable HTML.
export function sanitizeContent(value) {
  let count = 0
  function visit(node, depth = 0) {
    if (!node || typeof node !== 'object' || depth > MAX_DEPTH || ++count > MAX_NODES) return null
    const type = node.type
    if (type === 'text') {
      if (typeof node.text !== 'string' || !node.text) return null
      const result = { type, text: node.text.slice(0, 1000000) }
      const marks = sanitizeMarks(node.marks)
      if (marks) result.marks = marks
      return result
    }
    if (type === 'hardBreak') return { type }
    if (!CONTAINER_TYPES.has(type)) return null
    const result = { type }
    const attrs = node.attrs || {}
    if (type === 'paragraph' || type === 'heading') {
      result.attrs = { textAlign: ALIGNMENTS.has(attrs.textAlign) ? attrs.textAlign : 'left' }
      if (type === 'heading') result.attrs.level = [2, 3, 4].includes(Number(attrs.level)) ? Number(attrs.level) : 2
    }
    if (type === 'orderedList') result.attrs = { start: finiteNumber(attrs.start, 1, 1, 100000) }
    if (type === 'taskItem') result.attrs = { checked: attrs.checked === true }
    if (type === 'codeBlock') result.attrs = { language: typeof attrs.language === 'string' ? attrs.language.replace(/[^a-z\d+#-]/gi, '').slice(0, 30) : null }
    if (type === 'mediaImage') {
      result.attrs = {
        mediaId: typeof attrs.mediaId === 'string' ? attrs.mediaId.slice(0, 150) : null,
        width: finiteNumber(attrs.width, 640, 1, 20000),
        height: finiteNumber(attrs.height, 400, 1, 20000),
        displayWidth: finiteNumber(attrs.displayWidth, 100, 20, 100),
        align: ALIGNMENTS.has(attrs.align) ? attrs.align : 'center',
        alt: typeof attrs.alt === 'string' ? attrs.alt.slice(0, 1000) : '',
        caption: typeof attrs.caption === 'string' ? attrs.caption.slice(0, 2000) : '',
        state: ['ready', 'processing', 'error'].includes(attrs.state) ? attrs.state : (attrs.mediaId ? 'ready' : 'error'),
        uploadId: typeof attrs.uploadId === 'string' ? attrs.uploadId.slice(0, 150) : null,
        error: typeof attrs.error === 'string' ? attrs.error.slice(0, 300) : '',
      }
      return result
    }
    if (type === 'mediaText') result.attrs = { side: attrs.side === 'right' ? 'right' : 'left' }
    if (type === 'tableCell' || type === 'tableHeader') {
      result.attrs = {
        colspan: finiteNumber(attrs.colspan, 1, 1, 30), rowspan: finiteNumber(attrs.rowspan, 1, 1, 100),
        colwidth: Array.isArray(attrs.colwidth) ? attrs.colwidth.slice(0, 30).map(width => finiteNumber(width, 120, 30, 2000)) : null,
      }
    }
    if (Array.isArray(node.content)) result.content = node.content.map(child => visit(child, depth + 1)).filter(Boolean)
    if (type === 'horizontalRule') return { type }
    if (type === 'paragraph' || type === 'heading') result.content = (result.content || []).filter(child => ['text', 'hardBreak'].includes(child.type))
    if (type === 'codeBlock') result.content = (result.content || []).filter(child => child.type === 'text').map(child => ({ type: 'text', text: child.text }))
    if (type === 'bulletList' || type === 'orderedList') result.content = (result.content || []).filter(child => child.type === 'listItem')
    if (type === 'taskList') result.content = (result.content || []).filter(child => child.type === 'taskItem')
    if (type === 'table') result.content = (result.content || []).filter(child => child.type === 'tableRow')
    if (type === 'tableRow') result.content = (result.content || []).filter(child => ['tableCell', 'tableHeader'].includes(child.type))
    if (['blockquote', 'listItem', 'taskItem', 'tableCell', 'tableHeader'].includes(type)) {
      result.content = (result.content || []).filter(child => BLOCK_TYPES.has(child.type))
      if (!result.content.length) result.content = [{ type: 'paragraph' }]
      if (['listItem', 'taskItem'].includes(type) && result.content[0].type !== 'paragraph') result.content.unshift({ type: 'paragraph' })
    }
    if (['bulletList', 'orderedList', 'taskList', 'table', 'tableRow'].includes(type) && !result.content.length) return null
    if (type === 'mediaText') {
      const image = result.content?.find(child => child.type === 'mediaImage')
      if (!image) return null
      const blocks = result.content.filter(child => BLOCK_TYPES.has(child.type) && child !== image && child.type !== 'mediaImage' && child.type !== 'mediaText')
      result.content = [image, ...(blocks.length ? blocks : [{ type: 'paragraph' }])]
    }
    return result
  }
  const document = visit(value?.type === 'doc' ? value : emptyContent())
  const blocks = document?.content?.filter(node => BLOCK_TYPES.has(node.type)) || []
  return { type: 'doc', content: blocks.length ? blocks : [{ type: 'paragraph' }] }
}

function walk(node, callback) {
  if (!node || typeof node !== 'object') return
  callback(node)
  if (Array.isArray(node.content)) node.content.forEach(child => walk(child, callback))
}

export function plainText(doc) {
  let text = ''
  function visit(node) {
    if (!node) return
    if (node.type === 'text') text += typeof node.text === 'string' ? node.text : ''
    if (node.type === 'hardBreak') text += '\n'
    if (Array.isArray(node.content)) node.content.forEach(visit)
    if (['paragraph', 'heading', 'codeBlock', 'listItem', 'taskItem', 'tableRow'].includes(node.type)) text += '\n'
  }
  visit(doc)
  return text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

export function excerpt(doc, limit = 160) {
  const text = plainText(doc).replace(/\s+/g, ' ')
  const characters = Array.from(text)
  return characters.length > limit ? characters.slice(0, limit).join('') + '…' : text
}

export function hasContent(doc) {
  if (plainText(doc).trim()) return true
  let image = false
  walk(doc, node => { if (node.type === 'mediaImage' && node.attrs?.mediaId && node.attrs?.state === 'ready') image = true })
  return image
}

export function headings(doc) {
  const result = []
  walk(doc, node => {
    if (node.type === 'heading' && [2, 3, 4].includes(Number(node.attrs?.level))) {
      result.push({ id: `section-${result.length + 1}`, level: Number(node.attrs.level), text: plainText(node) || '无标题章节' })
    }
  })
  return result
}

export function slugify(title) {
  return String(title || '').normalize('NFKC').toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 120).replace(/-+$/g, '')
}

export function collectMediaIds(content) {
  const ids = new Set()
  walk(content, node => { if (node.type === 'mediaImage' && typeof node.attrs?.mediaId === 'string' && node.attrs.mediaId) ids.add(node.attrs.mediaId) })
  return [...ids]
}

export function validatePublication(working) {
  const errors = []
  if (typeof working?.title !== 'string' || !working.title.trim()) errors.push('请填写文章标题。')
  if (!hasContent(working?.content)) errors.push('请填写正文，或插入已处理完成的图片。')
  if (!working?.slug || working.slug.length > 120 || !SLUG_PATTERN.test(working.slug)) errors.push('文章标识仅支持中文、字母、数字，以及单个连字符分隔，最长 120 字符。')
  let incomplete = false
  walk(working?.content, node => {
    if (node.type === 'mediaImage' && (node.attrs?.state !== 'ready' || !node.attrs?.mediaId)) incomplete = true
  })
  if (incomplete) errors.push('有图片尚未处理完成，请等待、重试或移除后再发布。')
  if (working?.cover && !working.cover.mediaId) errors.push('封面尚未处理完成，请重新选择或移除。')
  return errors
}
