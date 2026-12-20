# HAINBUCH Technical Advisor

Technical workholding & machining advisor (**„Frag den Fred“**) for HAINBUCH GmbH Spannende Technik — combining deterministic engineering calculations, structured HAINBUCH catalog/BA tables, hybrid semantic + BM25 retrieval, and real-time Voice Live across Web, Desktop (Windows, macOS, Linux), and Mobile (Android, iOS).

Live Web App & Downloads: https://hainbuchki.web.app

## Architecture

- `server/` — Node.js backend (`lite-server.cjs`, REST + NDJSON streaming + WebSocket Voice Live proxy, SQLite history & auth, hybrid vector + BM25 retrieval, deterministic ISO 286 / physics / ROI calculators, post-verifier)
- `src/` — React 19 + TypeScript + Vite frontend (Firebase Hosting)
- `src-tauri/` — Native Rust / Tauri 2 desktop app (Windows NSIS/MSI, macOS Universal DMG, Linux DEB/AppImage)
- `android/` & `ios/` — Native Capacitor 9 mobile apps
- `catalog/` & `data/` — HAINBUCH product catalog, shop SKUs, BA spec tables, CNC spindle data, metal norm tables, maintenance & conversion matrices
- `tests/` — Unit & integration test suite (`npm test`)

## Development

```bash
npm install
cp .env.example .env
npm run dev      # backend API (port 3002)
npm run build    # production frontend bundle
npm test         # run unit & integration tests
```

## Configuration (`.env`)

See [.env.example](.env.example) for all supported environment variables (`LLM_URL`, `MODEL_ID`, `BASE_URL`, `APP_KEY`, `ADMIN_KEY`, rate limits, and optional auth settings).
