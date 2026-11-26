import { appendFile, mkdir } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import { parseBodyValue } from "./parser.js";
import { redactHeaders } from "./redactor.js";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Collect request/response body stream chunks up to a safe cap.
 * @param {import("node:stream").Readable} stream
 * @param {number} [maxBytes=5242880]
 * @returns {Promise<Buffer>}
 */
function readStream(stream, maxBytes = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    stream.on("data", (chunk) => {
      total += chunk.length;
      if (total <= maxBytes) {
        chunks.push(chunk);
      }
    });
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
  });
}

/**
 * Check if a request path matches an ignored prefix.
 * @param {string} reqPath
 * @param {string[]} ignorePrefixes
 */
function shouldIgnorePath(reqPath, ignorePrefixes) {
  return ignorePrefixes.some((prefix) => reqPath.startsWith(prefix));
}

/**
 * Start a live HTTP reverse proxy that forwards traffic to `targetUrl`
 * and logs captured HTTP exchanges in NDJSON format.
 * @param {object} options
 */
export async function startProxyRecorder({
  targetUrl,
  port = 4000,
  host = "127.0.0.1",
  captureFile,
  ignorePaths = [],
  onCapture,
}) {
  const target = new URL(targetUrl);
  const transport = target.protocol === "https:" ? https : http;
  const resolvedCaptureFile = path.resolve(captureFile);
  await mkdir(path.dirname(resolvedCaptureFile), { recursive: true });

  let capturedCount = 0;

  const server = http.createServer(async (req, res) => {
    const startedAt = performance.now();
    const rawUrl = req.url || "/";
    const parsedReqUrl = new URL(rawUrl, `http://${req.headers.host || "localhost"}`);

    let reqBuffer;
    try {
      reqBuffer = await readStream(req);
    } catch (err) {
      res.statusCode = 400;
      res.end(`Proxy read error: ${err.message}`);
      return;
    }

    const forwardHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const lower = k.toLowerCase();
      if (!HOP_BY_HOP.has(lower) && lower !== "host" && lower !== "accept-encoding") {
        forwardHeaders[k] = v;
      }
    }
    forwardHeaders.host = target.host;

    const targetPath =
      target.pathname === "/"
        ? rawUrl
        : `${target.pathname.replace(/\/$/, "")}${rawUrl}`;

    const proxyReq = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === "https:" ? 443 : 80),
        method: req.method,
        path: targetPath,
        headers: forwardHeaders,
      },
      async (proxyRes) => {
        try {
          const resBuffer = await readStream(proxyRes);
          const durationMs = Math.round(performance.now() - startedAt);

          const cleanResHeaders = {};
          for (const [k, v] of Object.entries(proxyRes.headers)) {
            if (!HOP_BY_HOP.has(k.toLowerCase())) {
              cleanResHeaders[k] = v;
            }
          }

          if (!shouldIgnorePath(parsedReqUrl.pathname, ignorePaths)) {
            const reqContentType = String(req.headers["content-type"] || "");
            const resContentType = String(proxyRes.headers["content-type"] || "");

            const query = {};
            for (const [k, v] of parsedReqUrl.searchParams.entries()) {
              query[k] = v;
            }

            const record = {
              timestamp: new Date().toISOString(),
              method: (req.method || "GET").toUpperCase(),
              baseUrl: `${target.protocol}//${target.host}`,
              path: parsedReqUrl.pathname,
              query,
              durationMs,
              request: {
                headers: redactHeaders(req.headers),
                rawHeaders: redactHeaders(req.headers),
                contentType: reqContentType.split(";")[0].trim(),
                body: parseBodyValue(reqBuffer.toString("utf8"), reqContentType),
              },
              response: {
                status: proxyRes.statusCode || 200,
                headers: redactHeaders(proxyRes.headers),
                contentType: resContentType.split(";")[0].trim(),
                body: parseBodyValue(resBuffer.toString("utf8"), resContentType),
              },
            };

            await appendFile(resolvedCaptureFile, `${JSON.stringify(record)}\n`, "utf8");
            capturedCount += 1;
            if (onCapture) {
              onCapture(record, capturedCount);
            }
          }

          res.writeHead(proxyRes.statusCode || 502, cleanResHeaders);
          res.end(resBuffer);
        } catch (err) {
          if (!res.headersSent) {
            res.statusCode = 502;
          }
          res.end(`Proxy response error: ${err.message}`);
        }
      },
    );

    proxyReq.on("error", (err) => {
      if (!res.headersSent) {
        res.statusCode = 502;
        res.setHeader("content-type", "application/json");
      }
      res.end(JSON.stringify({ error: "Bad Gateway", message: err.message }));
    });

    if (reqBuffer.length > 0) {
      proxyReq.write(reqBuffer);
    }
    proxyReq.end();
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;

  return {
    server,
    listenUrl: `http://${host}:${actualPort}`,
    targetUrl: target.toString().replace(/\/$/, ""),
    captureFile: resolvedCaptureFile,
    getCapturedCount: () => capturedCount,
    async close() {
      server.closeIdleConnections?.();
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
        server.closeAllConnections?.();
      });
    },
  };
}
