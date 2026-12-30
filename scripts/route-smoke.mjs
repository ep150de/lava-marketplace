#!/usr/bin/env node
/**
 * Route smoke check: loads every page in headless Chrome and fails on
 * uncaught console errors or Next.js error boundaries.
 *
 * Usage:
 *   BASE_URL=http://localhost:3010 node scripts/route-smoke.mjs
 *
 * Requires google-chrome (or CHROME_BIN) and a running server.
 */
import { execFileSync } from "child_process";

const BASE = process.env.BASE_URL || "http://localhost:3010";
const CHROME = process.env.CHROME_BIN || "google-chrome";

const routes = [
  "/",
  "/my-listings",
  "/time-locks",
  "/vault",
  "/entropy",
  "/mint",
  "/activity",
  "/about",
  "/admin",
  "/item/2693c8f9e8540ebfc7ddf7c67e68b7a6a726c9ef0645698bc96d68843326a157i0",
];

// Console lines that are informational, not errors.
const IGNORE = [
  "React DevTools",
  "[HMR]",
  "Fast Refresh",
  "BroadcastChannel",
  "[Nostr]",
  "allow-scripts and allow-same-origin",
];

let failures = 0;

function checkRoute(route) {
  const url = BASE + route;
  let output = "";
  let ok = true;
  try {
    output = execFileSync(
      CHROME,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--enable-logging=stderr",
        "--virtual-time-budget=5000",
        "--dump-dom",
        url,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000 }
    );
  } catch (err) {
    console.log(`FAIL  ${route}  (chrome failed: ${err.message})`);
    failures++;
    return;
  }

  const consoleErrors = output
    .split("\n")
    .filter((line) => line.includes("INFO:CONSOLE"))
    .filter((line) => !IGNORE.some((p) => line.includes(p)))
    .filter((line) => /Uncaught|Error|error/i.test(line))
    .slice(0, 3);

  if (consoleErrors.length > 0) {
    ok = false;
    console.log(`FAIL  ${route}`);
    for (const line of consoleErrors) console.log("      " + line.trim());
  }

  if (output.includes("Application error: a client-side exception")) {
    ok = false;
    console.log(`FAIL  ${route}  (Next.js error boundary)`);
  }

  if (ok) console.log(`PASS  ${route}`);
  if (!ok) failures++;
}

for (const route of routes) checkRoute(route);

// /trust-fund must redirect to /time-locks
try {
  const res = await fetch(BASE + "/trust-fund", { redirect: "manual" });
  const location = res.headers.get("location") || "";
  if (res.status >= 300 && res.status < 400 && location.endsWith("/time-locks")) {
    console.log(`PASS  /trust-fund redirect (${res.status} -> ${location})`);
  } else {
    console.log(`FAIL  /trust-fund redirect (${res.status} -> ${location || "no location"})`);
    failures++;
  }
} catch (err) {
  console.log("FAIL  /trust-fund redirect", err.message);
  failures++;
}

console.log(failures === 0 ? "\nALL ROUTES PASSED" : `\n${failures} ROUTE(S) FAILED`);
process.exitCode = failures === 0 ? 0 : 1;
