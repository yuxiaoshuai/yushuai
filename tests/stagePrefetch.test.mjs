import assert from 'node:assert/strict'
import test from 'node:test'
import { createStagePrefetch } from '../src/utils/modelKit/loaders/stagePrefetch.js'

const tick = () => new Promise((resolve) => setImmediate(resolve))
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

test('first stage has priority; next preparation overlaps presentation only when requested', async () => {
  const requests = []
  const first = deferred()
  const queue = createStagePrefetch(['face', 'head', 'body'], (stage) => {
    requests.push(stage)
    return stage === 'face' ? first.promise : Promise.resolve(stage)
  }, () => assert.fail('owned stage disposed'))
  const taking = queue.take(0)
  await tick()
  assert.deepEqual(requests, ['face'])
  first.resolve('face')
  assert.equal(await taking, 'face')
  queue.prepare(1)
  queue.prepare(1)
  await tick()
  assert.deepEqual(requests, ['face', 'head'])
  assert.equal(await queue.take(1), 'head')
  queue.cancel()
})

test('closing disposes prepared and late results exactly once, but never the visible stage', async () => {
  const late = deferred()
  const disposed = []
  const queue = createStagePrefetch(['face', 'head', 'body'], (stage) =>
    stage === 'body' ? late.promise : Promise.resolve(stage), (value) => disposed.push(value))
  assert.equal(await queue.take(0), 'face')
  queue.prepare(1)
  queue.prepare(2)
  await tick()
  queue.cancel()
  late.resolve('body')
  await tick()
  queue.cancel()
  assert.deepEqual(disposed.sort(), ['body', 'head'])
  assert.equal(await queue.take(0), null)
})

test('background failure is handled until consumed and a new run can retry', async () => {
  const failed = deferred()
  const queue = createStagePrefetch(['face'], () => failed.promise, () => {})
  queue.prepare(0)
  await tick()
  failed.reject(new Error('offline'))
  await tick()
  await assert.rejects(queue.take(0), /offline/)
  queue.cancel()
  const retry = createStagePrefetch(['face'], async () => 'face', () => {})
  assert.equal(await retry.take(0), 'face')
})

test('closing before queued work starts prevents the download', async () => {
  const queue = createStagePrefetch(['face'], () => assert.fail('unexpected download'), () => {})
  const taking = queue.take(0)
  queue.cancel()
  assert.equal(await taking, null)
})
