const net = require("node:net");
const http = require("node:http");

function tryListen(port) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();

    server.once("error", reject);
    server.once("listening", () => {
      const address = server.address();
      const resolvedPort =
        address && typeof address === "object" && "port" in address ? address.port : port;

      server.close(() => {
        resolve(resolvedPort);
      });
    });

    // The desktop renderer always binds to IPv4 loopback. Probe that exact
    // address as macOS may otherwise reserve only the IPv6 wildcard and report
    // a false positive while 127.0.0.1 is already occupied.
    server.listen(port, "127.0.0.1");
  });
}

async function findOpenPort(preferredPort = 3000, attempts = 20, signal) {
  for (let offset = 0; offset < attempts; offset += 1) {
    signal?.throwIfAborted();
    const candidatePort = preferredPort + offset;

    try {
      const port = await tryListen(candidatePort);
      signal?.throwIfAborted();
      return port;
    } catch {
      signal?.throwIfAborted();
      continue;
    }
  }

  throw new Error("Unable to find an open localhost port for the desktop app.");
}

function requestHttp(url, timeoutMs = 1000, signal) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { signal }, (res) => {
      let body = "";

      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("end", () => {
        resolve({
          body,
          headers: res.headers,
          statusCode: res.statusCode ?? 0,
        });
      });
    });

    req.setTimeout(timeoutMs);
    req.once("error", reject);
    req.once("timeout", () => {
      req.destroy(new Error(`Timed out requesting ${url}.`));
    });
  });
}

async function findResponsiveServerUrl(
  ports,
  {
    path = "/",
    timeoutMs = 1000,
    signal,
    validateResponse = (response) => response.statusCode >= 200 && response.statusCode < 500,
  } = {},
) {
  for (const port of ports) {
    signal?.throwIfAborted();
    try {
      const response = await requestHttp(`http://127.0.0.1:${port}${path}`, timeoutMs, signal);
      signal?.throwIfAborted();

      if (validateResponse(response)) {
        return `http://127.0.0.1:${port}`;
      }
    } catch {
      signal?.throwIfAborted();
      continue;
    }
  }

  return null;
}

function waitForPort(port, timeoutMs = 90000, {
  path = "/",
  intervalMs = 70,
  requestTimeoutMs = 1500,
  expectedBody,
  signal,
} = {}) {
  return new Promise((resolve, reject) => {
    let request;
    let retry;
    let settled = false;
    const deadline = setTimeout(() => {
      finish(new Error(`Timed out waiting for localhost:${port}.`));
    }, timeoutMs);

    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      clearTimeout(retry);
      signal?.removeEventListener("abort", abort);
      request?.destroy();
      if (error) reject(error);
      else resolve();
    }

    function abort() {
      finish(signal.reason ?? new Error("Renderer startup canceled."));
    }

    function poll() {
      if (settled) return;
      let finished = false;
      function tryAgain() {
        if (finished || settled) return;
        finished = true;
        req.destroy();
        retry = setTimeout(poll, intervalMs);
      }
      const req = http.get({
        hostname: "127.0.0.1",
        port,
        path,
        agent: false,
      }, (res) => {
        res.once("error", tryAgain);
        if (expectedBody === undefined) {
          res.resume();
          finish();
          return;
        }
        if (res.statusCode !== 200) {
          tryAgain();
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
          if (body.length > expectedBody.length) tryAgain();
        });
        res.once("end", () => {
          if (!finished && body === expectedBody) finish();
          else tryAgain();
        });
        res.once("aborted", tryAgain);
      });
      request = req;
      req.setTimeout(requestTimeoutMs, tryAgain);
      req.once("error", tryAgain);
    }

    if (signal?.aborted) abort();
    else {
      signal?.addEventListener("abort", abort, { once: true });
      poll();
    }
  });
}

module.exports = {
  findResponsiveServerUrl,
  findOpenPort,
  waitForPort,
};
