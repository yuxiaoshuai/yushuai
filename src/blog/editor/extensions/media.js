import { Node, mergeAttributes } from '@tiptap/core'
import { VueNodeViewRenderer } from '@tiptap/vue-3'
import MediaImageView from '../MediaImageView.vue'
import MediaTextView from '../MediaTextView.vue'

// Documents store media IDs, never temporary object URLs or image binary data.
export const MediaImage = Node.create({
  name: 'mediaImage',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addStorage() { return { actions: null } },
  addAttributes() {
    return {
      mediaId: { default: null, parseHTML: element => element.getAttribute('data-media-id') }, width: { default: null }, height: { default: null },
      displayWidth: { default: 100 }, align: { default: 'center' },
      alt: { default: '' }, caption: { default: '' }, state: { default: 'ready' },
      uploadId: { default: null }, error: { default: '' },
    }
  },
  // Only our own structured media can be restored from HTML. Pasted remote image
  // URLs are not silently persisted as if they were local, available image files.
  parseHTML() { return [{ tag: 'figure[data-blog-media]', getAttrs: (element) => element.dataset.mediaId ? { mediaId: element.dataset.mediaId } : false }] },
  renderHTML({ HTMLAttributes }) { return ['figure', mergeAttributes(HTMLAttributes, { 'data-blog-media': '', 'data-media-id': HTMLAttributes.mediaId, class: 'blog-media' })] },
  addNodeView() { return VueNodeViewRenderer(MediaImageView) },
})

export const MediaText = Node.create({
  name: 'mediaText',
  group: 'block',
  content: 'mediaImage (paragraph | heading | blockquote | bulletList | orderedList | taskList | codeBlock | horizontalRule | table)+',
  defining: true,
  isolating: true,
  addAttributes() { return { side: { default: 'left' } } },
  parseHTML() { return [{ tag: 'div[data-blog-media-text]', getAttrs: element => ({ side: element.getAttribute('side') === 'right' ? 'right' : 'left' }) }] },
  renderHTML({ HTMLAttributes }) { return ['div', mergeAttributes(HTMLAttributes, { 'data-blog-media-text': '', class: 'blog-media-text', 'data-side': HTMLAttributes.side }), 0] },
  addNodeView() { return VueNodeViewRenderer(MediaTextView) },
})
