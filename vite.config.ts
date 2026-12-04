import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'

const serverTarget = process.env.VIDEOBOOK_SERVER_URL ?? 'http://127.0.0.1:3001'

function clientManualChunk(id: string): string | undefined {
  if (id.includes('/src/components/videobook/NotebookCellInspector')) {
    return 'inspector'
  }
  if (id.includes('/src/components/videobook/MomentSearch')) {
    return 'search-ui'
  }
  if (id.includes('/src/components/videobook/NotebookMediaFullscreen')) {
    return 'fullscreen'
  }
  if (id.includes('/src/components/videobook/JobsScreen')) {
    return 'jobs-ui'
  }
  if (/\/src\/components\/videobook\/Timeline(Editor|Panels|ClipInspector)\./u.test(id)) {
    return 'timeline-editor'
  }
  if (id.includes('/server/src/remotion/graphics/GraphicsOverlay.tsx') || id.includes('/server/src/remotion/captions/caption-fonts.ts')) {
    return 'shared'
  }
  if (
    (id.includes('/src/components/videobook/subtitles/') && !/\/subtitles\/(SubtitlesSheet\.tsx|Subtitles\.css)/u.test(id))
    || id.includes('/server/src/remotion/captions/')
  ) {
    return 'subtitles-editor'
  }
  if (
    (id.includes('/src/components/videobook/graphics/') && !/\/graphics\/(GraphicsSheet\.tsx|Graphics\.css)/u.test(id))
    || id.includes('/server/src/remotion/graphics/')
  ) {
    return 'graphics-editor'
  }
  if (id.includes('/src/components/videobook/confirm/bodies/')) {
    return 'confirm-bodies'
  }
  if (
    id.includes('/src/components/videobook/Goal')
    || id.includes('/src/components/videobook/SimpleGoal')
  ) {
    return 'goal-ui'
  }
  if (
    id.includes('/src/components/videobook/WorkspaceActionSheet')
    || id.includes('/src/components/videobook/WorkspaceGenerationModelField')
    || id.includes('/src/components/videobook/WorkspaceActionField')
  ) {
    return 'workspace-actions'
  }
  if (id.includes('/src/components/videobook/auto-edit/')) {
    return 'auto-edit'
  }
  if (id.includes('/src/components/videobook/ImageEditorWorkspace')) {
    return 'image-editor'
  }
  if (/\/src\/components\/videobook\/(CommandComposer|Composer|SpeakCommandPreview|McpCallRows|RichComposerEditor|VoiceActivity)/u.test(id)) {
    return 'composer'
  }
  if (id.includes('/src/components/')) {
    return 'ui'
  }
  if (id.includes('/server/src/')) {
    return 'shared'
  }
  if (/\/src\/videobook\/use[A-Z-]/u.test(id)) {
    return 'videobook-hooks'
  }
  if (id.includes('/src/videobook/')) {
    return 'videobook'
  }
  if (!id.includes('/node_modules/')) return undefined
  if (id.includes('/@modelcontextprotocol/') || id.includes('/zod/')) {
    return 'vendor-mcp'
  }
  if (
    id.includes('/@xyflow/')
    || id.includes('/d3-')
    || id.includes('/zustand/')
    || id.includes('/use-sync-external-store/')
  ) {
    return 'vendor-flow'
  }
  if (id.includes('/@remotion/') || id.includes('/remotion/')) {
    return 'vendor-remotion'
  }
  if (
    id.includes('/react/')
    || id.includes('/react-dom/')
    || id.includes('/scheduler/')
  ) {
    return 'vendor-react'
  }
  if (id.includes('/lucide-react/')) {
    return 'vendor-icons'
  }
  if (id.includes('/@apicity/')) {
    return 'vendor-apicity'
  }
  return 'vendor'
}

// https://vite.dev/config/
export default defineConfig({
  cacheDir: process.env.VIDEOBOOK_VITE_CACHE_DIR || 'node_modules/.vite',
  plugins: [
    react({
      babel: {
        plugins: ['babel-plugin-react-compiler'],
      },
    }),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
  },
  build: {
    outDir: 'server/ui',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks: clientManualChunk,
      },
    },
  },
  server: {
    hmr: process.env.VIDEOBOOK_VITE_HMR === '0' ? false : undefined,
    watch: process.env.VIDEOBOOK_VITE_HMR === '0' ? null : undefined,
    proxy: {
      '/mcp': {
        target: serverTarget,
        changeOrigin: true,
      },
      '/files': {
        target: serverTarget,
        changeOrigin: true,
      },
      '/archive-files': {
        target: serverTarget,
        changeOrigin: true,
      },
      '/api': {
        target: serverTarget,
        changeOrigin: true,
        ws: true,
      },
    },
  },
  preview: {
    proxy: {
      '/mcp': {
        target: serverTarget,
        changeOrigin: true,
      },
      '/files': {
        target: serverTarget,
        changeOrigin: true,
      },
      '/archive-files': {
        target: serverTarget,
        changeOrigin: true,
      },
      '/api': {
        target: serverTarget,
        changeOrigin: true,
        ws: true,
      },
      '/healthz': {
        target: serverTarget,
        changeOrigin: true,
      },
    },
  },
})
