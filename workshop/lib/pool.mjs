// Per-frame work spread over the processor's cores. The answers come back in the order they were asked for, so the
// number of cores never changes a result.
import os from 'node:os'
import { Worker } from 'node:worker_threads'

export const CORES = Math.max(1, Math.min(12, os.availableParallelism() - 2))
const JOBS = new URL('./frame-jobs.mjs', import.meta.url)

/** kind and shared pick and set up the job in frame-jobs.mjs. Typed arrays in shared are copied once for all workers. */
export function framePool(
  kind,
  shared,
  size = CORES,
) {
  const workerData = {
      kind,
      shared: Object.fromEntries(Object.entries(shared).map(([k, v]) => [k, share(v)])),
    },
    idle = [],
    all = [],
    waiting = []
  let failure = null
  const fail = (e) => {
    failure = e
    for (const w of all) w.job?.reject(e)
    for (const next of waiting.splice(0)) next()
  }
  const free = (w) => {
    idle.push(w)
    waiting.shift()?.()
  }
  function add() {
    const w = { thread: new Worker(JOBS, { workerData }), job: null }
    w.thread.on('message', (answer) => {
      const { job } = w
      w.job = null
      job.resolve(answer)
      free(w)
    })
    w.thread.on('error', fail)
    all.push(w)
    return w
  }
  return {
    size,
    // Waits until a worker is free, so a fast decoder cannot fill the memory. Returns { answer }, a promise.
    async give(task) {
      while (!failure && !idle.length && all.length >= size)
        await new Promise((resolve) => waiting.push(resolve))
      if (failure) throw failure
      const w = idle.pop() || add(),
        answer = new Promise((resolve, reject) => (w.job = { resolve, reject }))
      answer.catch(() => {}) // also thrown to whoever waits for it
      w.thread.postMessage(task)
      return { answer }
    },
    close: () => Promise.all(all.map((w) => w.thread.terminate())),
  }
}

/** Runs every task and returns the answers in order. */
export async function inPool(kind, shared, tasks, onDone = (_share) => {}) {
  const pool = framePool(kind, shared),
    answers = []
  let done = 0
  try {
    for await (const task of tasks) {
      const { answer } = await pool.give(task)
      answers.push(answer.then((a) => (onDone(++done), a)))
      answers.at(-1).catch(() => {})
    }
    return await Promise.all(answers)
  } finally {
    await pool.close()
  }
}

export function share(v) {
  if (!ArrayBuffer.isView(v) || v.buffer instanceof SharedArrayBuffer) return v
  const Type = /** @type {any} */ (v).constructor,
    out = new Type(new SharedArrayBuffer(v.byteLength))
  out.set(v)
  return out
}
