import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { createApp } from "./app.js";

// Load .env from monorepo root (or current working directory)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });
dotenv.config();

const port = Number(process.env.PORT ?? "4000") || 4000;
const { app, db, testnetConfigured, setServerBaseUrl } = createApp({ port });

if (
  process.env.NODE_ENV === "production" &&
  (db.dbPath === ":memory:" || !path.isAbsolute(db.dbPath))
) {
  console.warn(
    `[EvidenceBudget Server] WARNING: DATABASE_PATH="${db.dbPath}" is not an absolute persistent path in production.`,
  );
}

const server = app.listen(port, () => {
  const baseUrl = `http://127.0.0.1:${port}`;
  setServerBaseUrl(baseUrl);
  console.log(
    `[EvidenceBudget Server] Listening on ${baseUrl} (mode=${testnetConfigured ? "testnet" : "simulated"}, db=${db.dbPath})`,
  );
});

// Periodic WAL checkpoint so the WAL file stays bounded under continuous writes
const walCheckpointTimer = setInterval(() => {
  try {
    db.checkpointWal();
  } catch (err) {
    console.error("[EvidenceBudget Server] Periodic WAL checkpoint failed:", err);
  }
}, 15 * 60 * 1000);
walCheckpointTimer.unref();

let shuttingDown = false;
const shutdown = (exitCode = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(walCheckpointTimer);
  server.close(() => {
    try {
      db.checkpointWal();
    } catch (err) {
      console.error("[EvidenceBudget Server] Shutdown WAL checkpoint failed:", err);
    }
    db.close();
    process.exit(exitCode);
  });
};

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));
process.on("unhandledRejection", (reason) => {
  console.error("[EvidenceBudget Server] Unhandled Promise rejection:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("[EvidenceBudget Server] Uncaught exception:", err);
  shutdown(1);
});
