import { onBeforeUnmount, toValue, watchEffect } from 'vue'

export function useBlogSeo(title, description) {
  const previousTitle = document.title
  let meta = document.querySelector('meta[name="description"]')
  const previousDescription = meta?.getAttribute('content') || ''
  const created = !meta
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'description'
    document.head.appendChild(meta)
  }
  let ownedTitle = ''
  let ownedDescription = ''
  watchEffect(() => {
    ownedTitle = `${toValue(title) || '博客'} · YuShuai`
    ownedDescription = String(toValue(description) || 'YuShuai 的博客。').slice(0, 180)
    document.title = ownedTitle
    meta.setAttribute('content', ownedDescription)
  })
  onBeforeUnmount(() => {
    if (document.title === ownedTitle) document.title = previousTitle
    if (meta.getAttribute('content') === ownedDescription) {
      if (created) meta.remove()
      else meta.setAttribute('content', previousDescription)
    }
  })
}
