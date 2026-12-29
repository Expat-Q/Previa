import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { createApp } from "./app.js";
import { reconcileUnresolvedExecutions } from "./orchestrator.js";

// Load .env from monorepo root (or current working directory)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });
dotenv.config();

const port = Number(process.env.PORT ?? "4000") || 4000;
const { app, db, testnetConfigured, testnetConfig, setServerBaseUrl } =
  createApp({ port });

if (
  process.env.NODE_ENV === "production" &&
  process.env.ALLOW_EPHEMERAL_DB !== "1"
) {
  if (db.dbPath === ":memory:" || !path.isAbsolute(db.dbPath)) {
    db.close();
    throw new Error(
      `FATAL: DATABASE_PATH="${db.dbPath}" must be an absolute persistent path when NODE_ENV=production (set ALLOW_EPHEMERAL_DB=1 to override).`,
    );
  }
  const readiness = db.checkReadiness();
  if (!readiness.ok || !readiness.writable) {
    db.close();
    throw new Error(
      `FATAL: Database at "${db.dbPath}" failed startup readiness/writability check (writable=${readiness.writable}, schemaVersion=${readiness.schemaVersion}).`,
    );
  }
}

const runUnresolvedReconciler = async () => {
  if (!testnetConfigured || !testnetConfig) return;
  try {
    const summary = await reconcileUnresolvedExecutions({
      db,
      testnetConfig,
    });
    if (summary.checked > 0) {
      console.log(
        `[EvidenceBudget Server] Reconciled unresolved executions: checked=${summary.checked}, confirmed=${summary.confirmed}, failed=${summary.failed}, unresolved=${summary.unresolved}`,
      );
    }
  } catch (err) {
    console.error(
      "[EvidenceBudget Server] Unresolved execution reconciler error:",
      err,
    );
  }
};

const server = app.listen(port, () => {
  const baseUrl = `http://127.0.0.1:${port}`;
  setServerBaseUrl(baseUrl);
  console.log(
    `[EvidenceBudget Server] Listening on ${baseUrl} (mode=${testnetConfigured ? "testnet" : "simulated"}, db=${db.dbPath})`,
  );
  if (testnetConfigured) {
    void runUnresolvedReconciler();
  }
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

// Periodic reconciler for interrupted SUBMITTED_UNKNOWN / RECOVERY_REQUIRED executions
const unresolvedReconcileTimer = testnetConfigured
  ? setInterval(() => {
      void runUnresolvedReconciler();
    }, 5 * 60 * 1000)
  : null;
unresolvedReconcileTimer?.unref();

let shuttingDown = false;
const shutdown = (exitCode = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(walCheckpointTimer);
  if (unresolvedReconcileTimer) {
    clearInterval(unresolvedReconcileTimer);
  }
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
