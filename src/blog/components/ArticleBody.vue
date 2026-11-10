<script>
import { computed, defineComponent, h, watch } from 'vue'
import { headings, sanitizeContent, safeUrl } from '../utils/content.js'
import MediaFigure from './MediaFigure.vue'
import ArticleCodeBlock from './ArticleCodeBlock.vue'
import '../styles/content.css'

export default defineComponent({
  props: { content: { type: Object, default: () => ({ type: 'doc', content: [] }) }, anchorPrefix: { type: String, default: '' } },
  emits: ['headings'],
  setup(props, { emit }) {
    const document = computed(() => sanitizeContent(props.content))
    const outline = computed(() => headings(document.value).map(item => ({ ...item, id: `${props.anchorPrefix}${item.id}` })))
    watch(outline, value => emit('headings', value), { immediate: true })
    function renderText(node) {
      let value = node.text || ''
      for (const mark of node.marks || []) {
        const tags = { bold: 'strong', italic: 'em', underline: 'u', strike: 's', code: 'code' }
        if (tags[mark.type]) value = h(tags[mark.type], [value])
        else if (mark.type === 'link') {
          const href = safeUrl(mark.attrs?.href)
          if (href) value = h('a', { href, target: /^https?:/i.test(href) ? '_blank' : undefined, rel: 'noopener noreferrer nofollow' }, [value])
        } else if (mark.type === 'textStyle') value = h('span', { style: { color: mark.attrs.color } }, [value])
        else if (mark.type === 'highlight') value = h('mark', { style: { backgroundColor: mark.attrs.color, color: '#202734' } }, [value])
      }
      return value
    }
    return () => {
      let headingIndex = 0
      function renderNode(node, index) {
        if (node.type === 'text') return renderText(node)
        if (node.type === 'hardBreak') return h('br')
        if (node.type === 'horizontalRule') return h('hr')
        if (node.type === 'mediaImage') return h(MediaFigure, { attrs: node.attrs, key: `${node.attrs.mediaId || 'pending'}-${index}` })
        if (node.type === 'codeBlock') return h(ArticleCodeBlock, { code: (node.content || []).map(item => item.text || '').join(''), language: node.attrs?.language || '' })
        // Allocate heading anchors before rendering descendants, matching the
        // depth-first shared outline and keeping repeated headings unique.
        const headingId = node.type === 'heading' ? outline.value[headingIndex++]?.id : undefined
        const children = (node.content || []).map(renderNode)
        const alignment = { style: { textAlign: node.attrs?.textAlign || 'left' } }
        switch (node.type) {
          case 'paragraph': return h('p', alignment, children.length ? children : [h('br')])
          case 'heading': return h(`h${node.attrs.level}`, { ...alignment, id: headingId, tabindex: -1 }, children)
          case 'blockquote': return h('blockquote', children)
          case 'bulletList': return h('ul', children)
          case 'orderedList': return h('ol', { start: node.attrs?.start || 1 }, children)
          case 'listItem': return h('li', children)
          case 'taskList': return h('ul', { 'data-type': 'taskList' }, children)
          case 'taskItem': return h('li', { 'data-type': 'taskItem', 'data-checked': Boolean(node.attrs?.checked) }, [h('label', [h('input', { type: 'checkbox', checked: Boolean(node.attrs?.checked), disabled: true, 'aria-label': node.attrs?.checked ? '已完成' : '未完成' })]), h('div', children)])
          case 'table': return h('div', { class: 'blog-table-scroll', tabindex: 0, role: 'region', 'aria-label': '文章表格，可横向滚动' }, [h('table', [h('tbody', children)])])
          case 'tableRow': return h('tr', children)
          case 'tableCell': case 'tableHeader': return h(node.type === 'tableCell' ? 'td' : 'th', { colspan: node.attrs?.colspan, rowspan: node.attrs?.rowspan, style: node.attrs?.colwidth?.length ? { minWidth: `${node.attrs.colwidth.reduce((total, width) => total + width, 0)}px` } : undefined }, children)
          case 'mediaText': return h('div', { class: 'blog-media-text', 'data-side': node.attrs?.side }, [h('div', { class: 'blog-media-text__content' }, children)])
          default: return null
        }
      }
      return h('div', { class: 'blog-prose' }, document.value.content.map(renderNode))
    }
  },
})
</script>
