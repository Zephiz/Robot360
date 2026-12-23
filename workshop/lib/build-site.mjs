// buildSite on its own thread, so the server keeps sending video while every visit is read.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import { buildSite } from './site.mjs'

export const buildSiteBeside = (id, options) =>
  new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { id, options } })
    worker.once('message', ({ site, error }) => (error ? reject(new Error(error)) : resolve(site)))
    worker.once('error', reject)
  })
if (!isMainThread && workerData?.id) {
  try {
    parentPort.postMessage({ site: buildSite(workerData.id, workerData.options) })
  } catch (e) {
    parentPort.postMessage({ error: e.message })
  }
}
