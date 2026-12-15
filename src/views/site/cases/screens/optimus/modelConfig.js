import { prepareConnection } from './dialogue.js'

const database = 'yushuai.optimus.v1'
const storeName = 'settings'
const recordId = 'model'

// Resolve writes only after commit. The encrypted data and its CryptoKey are
// replaced (or removed) together, without touching other site preferences.
function transact(mode, operation) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(database, 1)
    open.onupgradeneeded = () => open.result.createObjectStore(storeName)
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction(storeName, mode)
        tx.onabort = () => reject(tx.error)
        const request = operation(tx.objectStore(storeName))
        tx.oncomplete = () => resolve(request.result)
      } catch (error) {
        reject(error)
      } finally {
        db.close()
      }
    }
  })
}

export async function saveModelConfig(config) {
  const { protocol, base, model, key } = prepareConnection(config)
  const plaintext = JSON.stringify({ protocol, base, model, key })
  // Encrypt the endpoint with the credential so it cannot be swapped independently.
  // A non-exportable key still permits decryption by scripts on this origin.
  const cryptoKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    cryptoKey,
    new TextEncoder().encode(plaintext),
  )
  await transact('readwrite', (store) => store.put({ cryptoKey, iv, ciphertext }, recordId))
}

export async function loadModelConfig() {
  const record = await transact('readonly', (store) => store.get(recordId))
  if (record === undefined) return null
  const { cryptoKey, iv, ciphertext } = record
  const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, ciphertext)
  return prepareConnection(JSON.parse(new TextDecoder().decode(bytes)))
}

export async function clearModelConfig() {
  await transact('readwrite', (store) => store.delete(recordId))
}
