// The work one pool worker does for each frame or block of frames (pool.mjs).
import { parentPort, workerData } from 'node:worker_threads'
import { countBlock, searchBlock, trackBlock } from './bodyshift.mjs'
import { fitJob, yawOffsets } from './calib.mjs'
import { edgeYaw } from './edgealign.mjs'

const { kind, shared } = workerData
const JOBS = {
  heading: () => (frame) => yawOffsets({ ...shared, frames: [frame] })[0],
  edges: () => (frame) => edgeYaw({ ...shared, frames: [frame] })[0],
  body: () => (block) => trackBlock(shared, block),
  turns: () => (block) => searchBlock(shared, block),
  levels: () => (use) => countBlock(shared, use),
  fit: () => fitJob(shared),
}
const job = JOBS[kind]()
parentPort.on('message', (task) => parentPort.postMessage(job(task)))
