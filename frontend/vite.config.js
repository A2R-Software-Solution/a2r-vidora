import { cpSync, createReadStream, existsSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Files pdf.js fetches while it reads some PDFs (character maps, standard fonts,
// image decoders), served from our own site under /pdfjs/.
function pdfjsAssets() {
  const source = resolve(import.meta.dirname, 'node_modules/pdfjs-dist')
  const folders = ['cmaps', 'standard_fonts', 'wasm']
  let config
  return {
    name: 'pdfjs-assets',
    configResolved(resolved) { config = resolved },
    configureServer(server) {
      server.middlewares.use('/pdfjs', (request, response, next) => {
        const [folder, name] = request.url.split('?')[0].split('/').slice(1)
        const file = folders.includes(folder) && name && resolve(source, folder, basename(name))
        if (!file || !existsSync(file)) return next()
        if (file.endsWith('.wasm')) response.setHeader('Content-Type', 'application/wasm')
        if (file.endsWith('.js')) response.setHeader('Content-Type', 'text/javascript')
        createReadStream(file).pipe(response)
      })
    },
    writeBundle() {
      if (config.build.ssr) return
      for (const folder of folders) {
        cpSync(resolve(source, folder), resolve(config.root, config.build.outDir, 'pdfjs', folder), { recursive: true })
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), pdfjsAssets()],
  build: {
    rollupOptions: {
      output: {
        assetFileNames: ({ names }) => `assets/[name]-[hash]${names[0]?.endsWith('.mjs') ? '.js' : '[extname]'}`,
      },
    },
  },
})
