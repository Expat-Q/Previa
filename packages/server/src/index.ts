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

const server = app.listen(port, () => {
  const baseUrl = `http://127.0.0.1:${port}`;
  setServerBaseUrl(baseUrl);
  console.log(
    `[EvidenceBudget Server] Listening on ${baseUrl} (mode=${testnetConfigured ? "testnet" : "simulated"}, db=${db.dbPath})`,
  );
});

const shutdown = () => {
  server.close(() => {
    db.close();
    process.exit(0);
  });
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
