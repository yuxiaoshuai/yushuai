export const DATABASE_NAME = 'yushuai-blog-local-v1'
export const DATABASE_VERSION = 1

export function userError(message, code = 'VALIDATION') {
  const error = new Error(message)
  error.code = code
  return error
}

export function storageError(error) {
  if (error?.code && typeof error.code === 'string') return error
  if (error?.name === 'QuotaExceededError') {
    return userError('浏览器存储空间不足，请释放空间后重试；编辑内容仍保留在当前页面。', 'STORAGE_FULL')
  }
  return userError('本地存储失败，请检查浏览器是否允许存储并重试。', 'STORAGE_ERROR')
}

export function createDatabase({ indexedDB: suppliedIndexedDB, name = DATABASE_NAME } = {}) {
  let connection
  return async function openDatabase() {
    const factory = suppliedIndexedDB || globalThis.indexedDB
    if (!factory) throw userError('当前浏览器不支持本地文章存储，请使用支持 IndexedDB 的浏览器。', 'STORAGE_UNAVAILABLE')
    if (!connection) {
      connection = new Promise((resolve, reject) => {
        const request = factory.open(name, DATABASE_VERSION)
        request.onupgradeneeded = () => {
          const db = request.result
          if (!db.objectStoreNames.contains('articles')) db.createObjectStore('articles', { keyPath: 'id' })
          if (!db.objectStoreNames.contains('media')) db.createObjectStore('media', { keyPath: 'mediaId' })
          if (!db.objectStoreNames.contains('terms')) db.createObjectStore('terms', { keyPath: 'id' })
        }
        request.onsuccess = () => {
          const db = request.result
          db.onversionchange = () => { db.close(); connection = undefined }
          resolve(db)
        }
        request.onerror = () => { connection = undefined; reject(storageError(request.error)) }
        request.onblocked = () => { connection = undefined; reject(userError('其他标签页正在使用旧版存储，请关闭后重试。', 'STORAGE_BLOCKED')) }
      })
    }
    return connection
  }
}

export const openDatabase = createDatabase()

export function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

// Resolve only on transaction completion: a successful put request alone does
// not mean the browser has committed the write (for example, a quota failure).
export async function inTransaction(open, stores, mode, work) {
  let transaction
  let completed
  try {
    const db = await open()
    transaction = db.transaction(stores, mode)
    completed = new Promise((resolve, reject) => {
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error || userError('本地保存已取消，请重试。', 'STORAGE_ABORTED'))
    })
    // Install rejection handling before awaiting requests inside the transaction.
    completed.catch(() => {})
    const result = await work(transaction)
    await completed
    return result
  } catch (error) {
    try { transaction?.abort() } catch { /* Already committed or aborted. */ }
    if (completed) await completed.catch(() => {})
    throw storageError(error)
  }
}
