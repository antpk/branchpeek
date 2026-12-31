// A small client of Chrome's DevTools protocol, over the pipe of
// --remote-debugging-pipe: no port is opened. It records what every page and
// frame asks for and complains about, and takes screenshots.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

/** The longest any one step may take, in milliseconds. */
export const PATIENCE = 15_000;

// The protocol's answers are used as they come.
// biome-ignore lint/suspicious/noExplicitAny: no types for the protocol
type Answer = any;

export type Seen = {
  /**
   * Every address asked for, by any page or frame. `refused` says that the
   * content security policy stopped it before it was sent.
   */
  requests: { url: string; refused: boolean }[];
  /** Every answer's address, status and headers, their names in lower case. */
  responses: {
    url: string;
    status: number;
    headers: Record<string, string>;
  }[];
  /** Addresses of workers' scripts that were started. */
  workers: string[];
  /** Console errors, uncaught exceptions and the browser's own errors. */
  errors: { text: string; url: string }[];
  /** What scripts said or asked: `console.log`, `alert` and the like. */
  said: string[];
  /** Addresses of pages that were opened by a page. */
  popups: string[];
};

type Connection = {
  send(method: string, params?: object, session?: string): Promise<Answer>;
  on(
    listener: (method: string, params: Answer, session?: string) => void,
  ): void;
};

function connect(process: ChildProcess): Connection {
  const input = process.stdio[3] as Writable;
  const output = process.stdio[4] as Readable;
  let id = 0;
  const waiting = new Map<
    number,
    { resolve(result: Answer): void; reject(error: Error): void }
  >();
  const listeners: Parameters<Connection["on"]>[0][] = [];
  let text = "";
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    const parts = (text + chunk).split("\0");
    text = parts.pop() as string;
    for (const part of parts) {
      const message = JSON.parse(part);
      const asked = waiting.get(message.id);
      if (asked) {
        waiting.delete(message.id);
        if (message.error) asked.reject(new Error(message.error.message));
        else asked.resolve(message.result);
      } else {
        for (const listener of listeners) {
          listener(message.method, message.params, message.sessionId);
        }
      }
    }
  });
  const gone = () => {
    for (const { reject } of waiting.values()) {
      reject(new Error("the browser went away"));
    }
    waiting.clear();
  };
  output.on("close", gone);
  input.on("error", gone);
  return {
    send(method, params = {}, sessionId) {
      const mine = ++id;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(mine);
          reject(new Error(`no answer to ${method}`));
        }, PATIENCE);
        waiting.set(mine, {
          resolve: (result) => {
            clearTimeout(timer);
            resolve(result);
          },
          reject: (error) => {
            clearTimeout(timer);
            reject(error);
          },
        });
        input.write(
          `${JSON.stringify({ id: mine, method, params, sessionId })}\0`,
        );
      });
    },
    on: (listener) => listeners.push(listener),
  };
}

export type Page = {
  goto(url: string): Promise<void>;
  reload(): Promise<void>;
  /** The value of a JavaScript expression in the page. */
  evaluate(expression: string): Promise<Answer>;
  /** Waits until the expression is truthy, and returns its value. */
  waitFor(expression: string, what?: string): Promise<Answer>;
  /** A real click of the mouse at a place in the window. */
  clickAt(x: number, y: number): Promise<void>;
  /** A real turn of the mouse wheel at a place in the window. */
  wheelAt(x: number, y: number, down: number): Promise<void>;
  /** Ends the page's process, as for a page that no longer answers. */
  crash(): Promise<void>;
  /** The window's width and the colour scheme. */
  look(width: number, scheme: "light" | "dark"): Promise<void>;
  /** A PNG of the window. */
  screenshot(): Promise<Buffer>;
};

/** The document of one frame inside the page, in this process or another. */
export type Frame = {
  /** Brings the frame into view, and says where in the window it is. */
  reveal(): Promise<{ x: number; y: number }>;
  /** The value of a JavaScript expression in the frame. */
  evaluate(expression: string): Promise<Answer>;
};

export type Browser = {
  page: Page;
  seen: Seen;
  /** The frames that are up now. */
  frames(): Frame[];
  close(): Promise<void>;
};

async function launch(binary: string, args: string[]) {
  const profile = await mkdtemp(join(tmpdir(), "bp-browser-"));
  const child = spawn(
    binary,
    [
      "--remote-debugging-pipe",
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-default-apps",
      "--disable-sync",
      "--mute-audio",
      ...args,
    ],
    {
      stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: profile,
        TMPDIR: tmpdir(),
      },
    },
  );
  let complaint = "";
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    complaint = (complaint + chunk).slice(-20_000);
  });
  const ended = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
    child.once("error", (error) => {
      complaint += error.message;
      resolve();
    });
  });
  const connection = connect(child);
  const close = async () => {
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
    await connection.send("Browser.close").catch(() => child.kill("SIGKILL"));
    await ended;
    clearTimeout(timer);
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  };
  try {
    await connection.send("Browser.getVersion");
  } catch {
    await close();
    return { failed: complaint };
  }
  return { connection, close };
}

/**
 * Starts the browser with a fresh profile. Everything it asks of any address but
 * `direct` (a host and port) goes to the proxy, so nothing can leave unseen.
 */
export async function startBrowser(
  binary: string,
  proxy: { address: string; direct: string },
): Promise<Browser> {
  const args = [
    `--proxy-server=http://${proxy.address}`,
    // Without `<-loopback>` other ports of this machine would pass the proxy by.
    `--proxy-bypass-list=<-loopback>;${proxy.direct}`,
  ];
  let started = await launch(binary, args);
  // Ubuntu 24.04, as in CI, has AppArmor deny an unpacked browser the user
  // namespaces its process sandbox needs. Only then is it turned off. A frame's
  // `sandbox` attribute and CSP, which the tests rely on, are not affected.
  if (!started.connection && /No usable sandbox/.test(started.failed ?? "")) {
    started = await launch(binary, [...args, "--no-sandbox"]);
  }
  const { connection, close } = started;
  if (!connection) {
    throw new Error(`the browser did not start:\n${started.failed}`);
  }

  const seen: Seen = {
    requests: [],
    responses: [],
    workers: [],
    errors: [],
    said: [],
    popups: [],
  };
  // Each frame's script context: its session, its number there and its frame.
  const contexts = new Map<
    string,
    { session: string; contextId: number; frameId: string }
  >();
  const forget = (session: string) => {
    for (const [name, context] of contexts) {
      if (context.session === session) contexts.delete(name);
    }
  };
  const pages: string[] = [];
  let loads = 0;
  let crashes = 0;
  // To mark a request when it is refused.
  const asked = new Map<string, Seen["requests"][number]>();

  // Each new page, frame or worker waits until it is being watched.
  const watch = async (session: string, type: string) => {
    const send = (method: string, params?: object) =>
      connection.send(method, params, session);
    // Not every kind of target has every domain.
    const domains = ["Network.enable", "Runtime.enable", "Log.enable"];
    if (type === "page" || type === "iframe") domains.push("Page.enable");
    await Promise.all([
      ...domains.map((domain) => send(domain).catch(() => {})),
      send("Target.setAutoAttach", {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
      }).catch(() => {}),
    ]);
    await send("Runtime.runIfWaitingForDebugger").catch(() => {});
  };

  connection.on((method, params, session) => {
    if (method === "Target.attachedToTarget") {
      const { sessionId, targetInfo } = params;
      if (targetInfo.type === "page") pages.push(sessionId);
      if (targetInfo.type.endsWith("worker")) seen.workers.push(targetInfo.url);
      void watch(sessionId, targetInfo.type);
    } else if (method === "Target.detachedFromTarget") {
      forget(params.sessionId);
    } else if (method === "Runtime.executionContextCreated") {
      const { id, auxData } = params.context;
      if (auxData?.isDefault) {
        contexts.set(`${session} ${id}`, {
          session: session as string,
          contextId: id,
          frameId: auxData.frameId,
        });
      }
    } else if (method === "Runtime.executionContextDestroyed") {
      contexts.delete(`${session} ${params.executionContextId}`);
    } else if (method === "Runtime.executionContextsCleared") {
      forget(session as string);
    } else if (method === "Network.responseReceived") {
      const { url, status, headers } = params.response;
      seen.responses.push({
        url,
        status,
        headers: Object.fromEntries(
          Object.entries(headers as Record<string, string>).map(
            ([name, value]) => [name.toLowerCase(), value],
          ),
        ),
      });
    } else if (method === "Target.targetCreated") {
      const { type, openerId, url } = params.targetInfo;
      if (type === "page" && openerId) seen.popups.push(url);
    } else if (method === "Network.requestWillBeSent") {
      const request = { url: params.request.url, refused: false };
      seen.requests.push(request);
      asked.set(`${session} ${params.requestId}`, request);
    } else if (method === "Network.loadingFailed") {
      const request = asked.get(`${session} ${params.requestId}`);
      if (request && params.blockedReason === "csp") request.refused = true;
    } else if (method === "Network.webSocketCreated") {
      seen.requests.push({ url: params.url, refused: false });
    } else if (method === "Runtime.consoleAPICalled") {
      const text = params.args
        .map((arg: Answer) => String(arg.value ?? arg.description ?? ""))
        .join(" ");
      const url = params.stackTrace?.callFrames[0]?.url ?? "";
      if (params.type === "error" || params.type === "assert") {
        seen.errors.push({ text, url });
      }
      seen.said.push(text);
    } else if (method === "Runtime.exceptionThrown") {
      const { text, exception, url } = params.exceptionDetails;
      seen.errors.push({
        text: `${text} ${exception?.description ?? ""}`,
        url: url ?? "",
      });
    } else if (method === "Log.entryAdded") {
      const { level, text, url } = params.entry;
      if (level === "error") seen.errors.push({ text, url: url ?? "" });
    } else if (method === "Page.javascriptDialogOpening") {
      seen.said.push(params.message);
      void connection
        .send("Page.handleJavaScriptDialog", { accept: false }, session)
        .catch(() => {});
    } else if (method === "Page.loadEventFired" && session === pages[0]) {
      loads++;
    } else if (method === "Inspector.targetCrashed" && session === pages[0]) {
      crashes++;
    }
  });

  const until = async (what: string, done: () => Promise<Answer>) => {
    const deadline = Date.now() + PATIENCE;
    for (;;) {
      const value = await done();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  try {
    await connection.send("Target.setDiscoverTargets", { discover: true });
    await connection.send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    });
    await connection.send("Target.createTarget", { url: "about:blank" });
    await until("a page", async () => pages[0]);
  } catch (error) {
    await close();
    throw error;
  }
  const main = pages[0] as string;
  const send = (method: string, params?: object) =>
    connection.send(method, params, main);
  // Says when the page's process ends.
  await send("Inspector.enable");

  const evaluateIn = async (
    session: string,
    expression: string,
    contextId?: number,
  ) => {
    const { result, exceptionDetails } = await connection.send(
      "Runtime.evaluate",
      { expression, contextId, returnByValue: true, awaitPromise: true },
      session,
    );
    if (exceptionDetails) {
      throw new Error(
        `in the page: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`,
      );
    }
    return result.value;
  };
  const evaluate = (expression: string) => evaluateIn(main, expression);
  const load = async (method: string, params?: object) => {
    const before = loads;
    const { errorText } = (await send(method, params)) ?? {};
    if (errorText) throw new Error(`could not load: ${errorText}`);
    await until("the page to load", async () => loads > before);
  };

  const page: Page = {
    goto: (url) => load("Page.navigate", { url }),
    reload: () => load("Page.reload"),
    evaluate,
    // While a page is being replaced there is nothing to evaluate in.
    waitFor: (expression, what = expression) =>
      until(what, () => evaluate(expression).catch(() => null)),
    async clickAt(x, y) {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await send("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button: "left",
          clickCount: 1,
        });
      }
    },
    async wheelAt(x, y, deltaY) {
      await send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x,
        y,
        deltaX: 0,
        deltaY,
      });
    },
    async crash() {
      const before = crashes;
      // A page stuck in a script takes no order to crash, so its process is
      // killed: each renderer this browser says is its own.
      const { processInfo } = await connection.send(
        "SystemInfo.getProcessInfo",
      );
      for (const { type, id } of processInfo) {
        if (type === "renderer") process.kill(id, "SIGKILL");
      }
      await until("the page to crash", async () => crashes > before);
    },
    async look(width, scheme) {
      await send("Emulation.setDeviceMetricsOverride", {
        width,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value: scheme }],
      });
    },
    async screenshot() {
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      return Buffer.from(data, "base64");
    },
  };
  const { frameTree } = await send("Page.getFrameTree");
  const frames = () =>
    [...contexts.values()]
      .filter(({ frameId }) => frameId !== frameTree.frame.id)
      .map(({ session, contextId, frameId }) => ({
        evaluate: (expression: string) =>
          evaluateIn(session, expression, contextId),
        async reveal() {
          const { backendNodeId } = await send("DOM.getFrameOwner", {
            frameId,
          });
          await send("DOM.scrollIntoViewIfNeeded", { backendNodeId });
          const { model } = await send("DOM.getBoxModel", { backendNodeId });
          return { x: model.content[0], y: model.content[1] };
        },
      }));
  return { page, seen, frames, close };
}
