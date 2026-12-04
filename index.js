// index.js - Master Execution Orchestrator & External Cron Trigger

import http from "http";
import crypto from "crypto";
import { runThreeHoursTrade } from "./trade/threeHours.js";
import { sendErrorReport } from "./report.js";

const PORT = process.env.PORT || 3000;
const CRON_SECRET = process.env.CRON_SECRET;

let isTradeRunning = false;

function isAuthorized(req, parsedUrl) {
  if (!CRON_SECRET) return true; // Set CRON_SECRET in Render env vars to lock this down

  const authHeader = req.headers["authorization"] || "";
  const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  const queryToken = parsedUrl.searchParams.get("key") || "";
  const token = bearerToken || queryToken;

  if (!token) return false;

  const a = Buffer.from(token);
  const b = Buffer.from(CRON_SECRET);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const server = http.createServer((req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  if (parsedUrl.pathname === "/trigger") {
    if (!isAuthorized(req, parsedUrl)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: false, error: "Unauthorized" }));
    }

    if (isTradeRunning) {
      res.writeHead(409, { "Content-Type": "application/json" });
      return res.end(JSON.stringify({ ok: false, error: "3Hours cycle already running" }));
    }

    isTradeRunning = true;
    console.log("\n==================================================");
    console.log(`⏰ [CRON TRIGGER] Starting 3Hours cycle at ${new Date().toLocaleTimeString()}`);
    console.log("==================================================");

    // Respond immediately so external cron services (30s timeout) never fail on timeout
    res.writeHead(202, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, status: "started" }));

    runThreeHoursTrade()
      .catch(async (err) => {
        console.error("❌ [MASTER CYCLE ERROR]:", err.message);
        await sendErrorReport("Master Cycle Trigger", err.message);
      })
      .finally(() => {
        isTradeRunning = false;
      });

    return;
  }

  // Health / Keep-Alive route
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("ZenQuant Automation Bot Active\n");
});

server.listen(PORT, () => {
  console.log(`🌐 [SERVER] Listening on port ${PORT} (Health: /, Cron: /trigger)`);
});
