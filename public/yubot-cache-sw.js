// Keep this URL available during the migration: existing installations update to
// this worker and relinquish the old, permanently cache-first model responses.
// New visitors do not register a worker. Static resources use HTTP caching.
const LEGACY_CACHE_PREFIX = 'yubot-model-cache-'

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const cacheNames = await caches.keys()
      await Promise.all(
        cacheNames
          .filter((name) => name.startsWith(LEGACY_CACHE_PREFIX))
          .map((name) => caches.delete(name)),
      )
      // Replace the old controller for already-open tabs without reloading them.
      await self.clients.claim()
      await self.registration.unregister()
    })(),
  )
})
