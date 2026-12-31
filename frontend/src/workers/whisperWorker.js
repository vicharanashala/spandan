// Whisper in the teacher's browser (WebGPU), off the main thread so the console never freezes.
// The library, its ONNX runtime and the model are served from our own server (/spandan/models/,
// filled by scripts/fetch-browser-whisper.sh), never from a CDN; the browser caches them after the
// first download. browserTranscriber.js drives this worker and decides browser vs server.

let transcriber = null
// One window at a time: a WebGPU session cannot run two inferences at once.
let queue = Promise.resolve()

const post = (msg) => self.postMessage(msg)

// 10 s of very quiet noise, used to warm up (shader compile) and time the device.
const warmupAudio = () => {
  const pcm = new Float32Array(16000 * 10)
  for (let i = 0; i < pcm.length; i++) pcm[i] = (Math.random() - 0.5) * 0.002
  return pcm
}

// Same decoding as the server where the library allows: English, transcribe. return_timestamps
// keeps windows that start mid-sentence from collapsing to a single word (prototype, 2026-12-23).
const run = (pcm) => transcriber(pcm, { language: 'english', task: 'transcribe', return_timestamps: true })

async function load({ runtimeUrl, modelBaseUrl, modelId }) {
  // fp16 on WebGPU only: no-WebGPU devices stay on the server (no WASM path), so check before
  // downloading anything.
  const adapter = self.navigator?.gpu ? await self.navigator.gpu.requestAdapter() : null
  if (!adapter) return post({ type: 'unsupported', reason: 'no-webgpu' })
  if (!adapter.features.has('shader-f16')) return post({ type: 'unsupported', reason: 'no-f16' })

  const { pipeline, env } = await import(/* @vite-ignore */ runtimeUrl + 'transformers.min.js')
  env.allowRemoteModels = false
  env.allowLocalModels = true
  env.localModelPath = modelBaseUrl
  env.useBrowserCache = true
  env.backends.onnx.wasm.wasmPaths = {
    mjs: runtimeUrl + 'ort-wasm-simd-threaded.asyncify.mjs',
    wasm: runtimeUrl + 'ort-wasm-simd-threaded.asyncify.wasm'
  }

  const files = new Map()
  transcriber = await pipeline('automatic-speech-recognition', modelId, {
    device: 'webgpu',
    // One dtype for every part. A per-file map ({ encoder_model, decoder_model_merged }) works for loading,
    // but the library's progress pre-check keys Whisper's encoder as 'model', missed it, fell back to fp32
    // and asked for onnx/encoder_model.onnx (a 404 on every console open; prod logs 2026-12-24).
    dtype: 'fp16',
    progress_callback: (p) => {
      if (p.status !== 'progress' || !p.total) return
      files.set(p.file, { loaded: p.loaded, total: p.total })
      let loaded = 0
      let total = 0
      for (const f of files.values()) { loaded += f.loaded; total += f.total }
      post({ type: 'progress', loaded, total })
    }
  })

  // The first run compiles shaders and is slow; time the second.
  await run(warmupAudio())
  const started = performance.now()
  await run(warmupAudio())
  post({ type: 'ready', warmupMs: Math.round(performance.now() - started) })
}

self.onmessage = ({ data }) => {
  if (data.type === 'load') {
    load(data).catch((error) => post({ type: 'load-error', message: error?.message || String(error) }))
    return
  }
  if (data.type === 'transcribe') {
    const { id, pcm } = data
    queue = queue.then(async () => {
      try {
        if (!transcriber) throw new Error('Model not loaded')
        const started = performance.now()
        const out = await run(pcm)
        post({ type: 'result', id, text: out?.text || '', ms: Math.round(performance.now() - started) })
      } catch (error) {
        post({ type: 'error', id, message: error?.message || String(error) })
      }
    })
  }
}
