<script>
import { computed, defineComponent, h } from 'vue'
import { ElButton, ElMessage } from 'element-plus'
import { createLowlight } from 'lowlight'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import json from 'highlight.js/lib/languages/json'
import css from 'highlight.js/lib/languages/css'
import xml from 'highlight.js/lib/languages/xml'
import python from 'highlight.js/lib/languages/python'
import bash from 'highlight.js/lib/languages/bash'

const lowlight = createLowlight({ javascript, typescript, json, css, xml, python, bash })
const aliases = { js: 'javascript', ts: 'typescript', html: 'xml', shell: 'bash', sh: 'bash', py: 'python' }
function renderToken(node) {
  if (node.type === 'text') return node.value
  // Highlighter output is still rendered as VNodes, never executable HTML.
  return h('span', { class: node.properties?.className || [] }, (node.children || []).map(renderToken))
}
export default defineComponent({
  props: { code: { type: String, default: '' }, language: { type: String, default: '' } },
  setup(props) {
    const tokens = computed(() => {
      const language = aliases[props.language] || props.language
      if (!lowlight.registered(language) || props.code.length > 100000) return [props.code]
      try { return lowlight.highlight(language, props.code).children.map(renderToken) } catch { return [props.code] }
    })
    async function copy() {
      try {
        if (!navigator.clipboard?.writeText) throw new Error('unavailable')
        await navigator.clipboard.writeText(props.code)
        ElMessage.success('代码已复制')
      } catch { ElMessage.error('复制失败，请选中代码后手动复制。') }
    }
    return () => h('div', { class: 'blog-code' }, [
      h('div', { class: 'blog-code__toolbar' }, [h('span', props.language || '纯文本'), h(ElButton, { size: 'small', text: true, onClick: copy, 'aria-label': '复制代码' }, () => '复制')]),
      h('pre', { tabindex: 0, 'aria-label': `${props.language || '纯文本'}代码` }, [h('code', tokens.value)]),
    ])
  },
})
</script>
