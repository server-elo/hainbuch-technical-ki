// HAINBUCH Technical Advisor Server Entrypoint
// Architecture: Modularized into server/ (config, prompts, services, middleware, routes, app)
const { PORT, APP_KEY, ADMIN_KEY } = require("./server/config.cjs");
const { createServer } = require("./server/app.cjs");

process.on("uncaughtException", (err) => {
  console.error(`[fatal] uncaughtException: ${err && err.stack || err}`);
});
process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.stack : String(reason);
  console.error(`[fatal] unhandledRejection: ${msg}`);
});

const server = createServer();

// Match Cloudflare Tunnel upstream connection pooling (60s+) to avoid sporadic 502 races.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 0;

// Loopback only: public traffic arrives via cloudflared on 127.0.0.1. Binding
// all interfaces let LAN clients skip Cloudflare and spoof CF-Connecting-IP.
const HOST = process.env.HOST || "127.0.0.1";

server.listen(PORT, HOST, () => {
  console.log(`HAINBUCH Gemini-only API auf http://${HOST}:${PORT}`);
  if (!APP_KEY) console.warn("[Config] APP_KEY not set — /api/chat + /api/feedback are open.");
  if (!ADMIN_KEY) console.warn("[Config] ADMIN_KEY not set — /api/admin allows loopback without key.");
  try {
    require("./server/services/embeddingService.cjs").warmupEmbeddings();
  } catch {}
});

let histDb = null;
let pushService = null;
try { histDb = require("./lib/db.cjs"); } catch {}
try { pushService = require("./server/services/pushService.cjs"); } catch {}

let shuttingDown = false;
function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[server] ${signal} received — draining active connections…`);
  try { if (pushService && pushService.closeAllSseClients) pushService.closeAllSseClients(); } catch {}
  const closeDb = () => {
    try { if (histDb && histDb.close) histDb.close(); } catch {}
  };
  const forceTimer = setTimeout(() => {
    console.warn("[server] Graceful drain timed out after 15s — forcing exit.");
    closeDb();
    process.exit(0);
  }, 15_000);
  forceTimer.unref?.();
  server.close(() => {
    clearTimeout(forceTimer);
    closeDb();
    console.log("[server] All connections drained and database closed cleanly.");
    process.exit(0);
  });
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));
