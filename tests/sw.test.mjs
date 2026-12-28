import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const PORTAL_DIR = path.resolve(import.meta.dirname, "..");
const PROJECTS_DIR = path.resolve(PORTAL_DIR, "..");

function createSwHarness(swFilePath, { initialCaches = {}, fetchImpl } = {}) {
  const listeners = new Map();
  const store = new Map();

  for (const [name, entries] of Object.entries(initialCaches)) {
    store.set(name, new Map(Object.entries(entries)));
  }

  const caches = {
    async keys() {
      return [...store.keys()];
    },
    async delete(name) {
      return store.delete(name);
    },
    async open(name) {
      if (!store.has(name)) {
        store.set(name, new Map());
      }
      const bucket = store.get(name);
      return {
        async put(req, res) {
          const key = typeof req === "string" ? req : req.url;
          bucket.set(key, res);
        },
        async match(req) {
          const key = typeof req === "string" ? req : req.url;
          return bucket.get(key);
        },
        async addAll(urls) {
          for (const u of urls) {
            bucket.set(u, new Response("ok", { status: 200 }));
          }
        },
      };
    },
    async match(req) {
      const key = typeof req === "string" ? req : req.url;
      for (const bucket of store.values()) {
        if (bucket.has(key)) return bucket.get(key);
      }
      return undefined;
    },
  };

  const sandbox = {
    URL,
    Request,
    Response,
    Headers,
    AbortController,
    setTimeout,
    clearTimeout,
    console: { log() {}, error() {}, warn() {} },
    caches,
    fetch: fetchImpl || (async () => new Response("ok", { status: 200 })),
    location: new URL("https://aki-exm.github.io/sw.js"),
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  sandbox.self = sandbox;

  const code = fs.readFileSync(swFilePath, "utf8");
  vm.runInNewContext(code, sandbox, { filename: swFilePath });

  return {
    store,
    async dispatchActivate() {
      const promises = [];
      const fn = listeners.get("activate");
      assert.ok(fn, "activate listener must be registered");
      fn({ waitUntil: (p) => promises.push(p) });
      await Promise.all(promises);
    },
    async dispatchFetch(request) {
      let responded = false;
      let responsePromise = null;
      const fn = listeners.get("fetch");
      assert.ok(fn, "fetch listener must be registered");
      fn({
        request,
        respondWith(p) {
          responded = true;
          responsePromise = p;
        },
      });
      return {
        responded,
        response: responded ? await responsePromise : undefined,
      };
    },
  };
}

test("① ポータルSWは自アプリの旧キャッシュのみ削除し、配下アプリのキャッシュを残す", async () => {
  const harness = createSwHarness(path.join(PORTAL_DIR, "sw.js"), {
    initialCaches: {
      "aki-exm-portal-v5": {},
      "aki-exm-portal-v6": {},
      "pour-calc-v5.5.3": {},
      "stair-layout-v1.9.1": {},
    },
  });

  await harness.dispatchActivate();

  assert.equal(harness.store.has("aki-exm-portal-v5"), false);
  assert.equal(harness.store.has("aki-exm-portal-v6"), true);
  assert.equal(harness.store.has("pour-calc-v5.5.3"), true);
  assert.equal(harness.store.has("stair-layout-v1.9.1"), true);
});

test("① 配下2アプリのSWも自アプリの旧キャッシュのみ削除し、他アプリを残す", async () => {
  const calcSw = path.join(PROJECTS_DIR, "Concrete-Pouring-Calculator", "sw.js");
  if (fs.existsSync(calcSw)) {
    const calcHarness = createSwHarness(calcSw, {
      initialCaches: {
        "pour-calc-v5.5.2": {},
        "pour-calc-v5.5.3": {},
        "aki-exm-portal-v2": {},
        "stair-layout-v1.9.1": {},
      },
    });
    await calcHarness.dispatchActivate();
    assert.equal(calcHarness.store.has("pour-calc-v5.5.2"), false);
    assert.equal(calcHarness.store.has("pour-calc-v5.5.3"), true);
    assert.equal(calcHarness.store.has("aki-exm-portal-v2"), true);
    assert.equal(calcHarness.store.has("stair-layout-v1.9.1"), true);
  }

  const stairSw = path.join(PROJECTS_DIR, "stair-layout", "sw.js");
  if (fs.existsSync(stairSw)) {
    const stairHarness = createSwHarness(stairSw, {
      initialCaches: {
        "stair-layout-v1.9": {},
        "stair-layout-v1.9.1": {},
        "aki-exm-portal-v2": {},
        "pour-calc-v5.5.3": {},
      },
    });
    await stairHarness.dispatchActivate();
    assert.equal(stairHarness.store.has("stair-layout-v1.9"), false);
    assert.equal(stairHarness.store.has("stair-layout-v1.9.1"), true);
    assert.equal(stairHarness.store.has("aki-exm-portal-v2"), true);
    assert.equal(stairHarness.store.has("pour-calc-v5.5.3"), true);
  }
});

test("② オフライン時にクエリ付きURL（/?source=pwa）でもindex.htmlキャッシュへフォールバックする", async () => {
  const cachedHtml = new Response("<html><title>現場ツール一覧</title></html>", {
    status: 200,
    headers: { "Content-Type": "text/html" },
  });

  const harness = createSwHarness(path.join(PORTAL_DIR, "sw.js"), {
    initialCaches: {
      "aki-exm-portal-v6": {
        "https://aki-exm.github.io/index.html": cachedHtml,
      },
    },
    fetchImpl: async () => {
      throw new Error("Offline");
    },
  });

  const { responded, response } = await harness.dispatchFetch({
    method: "GET",
    mode: "navigate",
    url: "https://aki-exm.github.io/?source=pwa",
  });

  assert.equal(responded, true);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /現場ツール一覧/);
});

test("② 弱電波でfetchが応答しない場合、タイムアウトで打ち切ってキャッシュを返す", async () => {
  const cachedHtml = new Response("<html><title>現場ツール一覧</title></html>", {
    status: 200,
    headers: { "Content-Type": "text/html" },
  });

  const code = fs
    .readFileSync(path.join(PORTAL_DIR, "sw.js"), "utf8")
    .replace("NETWORK_TIMEOUT_MS = 3000", "NETWORK_TIMEOUT_MS = 30");

  const tmpSw = path.join(PORTAL_DIR, "tests", ".tmp-sw-timeout.js");
  fs.writeFileSync(tmpSw, code, "utf8");

  try {
    let aborted = false;
    const harness = createSwHarness(tmpSw, {
      initialCaches: {
        "aki-exm-portal-v6": {
          "https://aki-exm.github.io/": cachedHtml,
        },
      },
      fetchImpl: (_req, opts) =>
        new Promise((_resolve, reject) => {
          opts.signal.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    });

    const { responded, response } = await harness.dispatchFetch({
      method: "GET",
      mode: "navigate",
      url: "https://aki-exm.github.io/",
    });

    assert.equal(aborted, true);
    assert.equal(responded, true);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /現場ツール一覧/);
  } finally {
    fs.rmSync(tmpSw, { force: true });
  }
});

test("② 配下アプリへのアクセスはポータルSWが横取りしない", async () => {
  const harness = createSwHarness(path.join(PORTAL_DIR, "sw.js"));

  for (const subPath of [
    "https://aki-exm.github.io/daily-genba/",
    "https://aki-exm.github.io/Concrete-Pouring-Calculator/",
    "https://aki-exm.github.io/stair-layout/",
    "https://aki-exm.github.io/tamemasu-cad/",
    "https://aki-exm.github.io/AutoLISP/",
    "https://aki-exm.github.io/genba-todo/",
  ]) {
    const { responded } = await harness.dispatchFetch({
      method: "GET",
      mode: "navigate",
      url: subPath,
    });
    assert.equal(responded, false, `${subPath} should not be intercepted`);
  }
});

test("③・④ manifest・HTML・CSS・PNGアイコンの設定整合性", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(PORTAL_DIR, "manifest.json"), "utf8")
  );
  assert.equal(manifest.display, "minimal-ui");

  const html = fs.readFileSync(path.join(PORTAL_DIR, "index.html"), "utf8");
  assert.equal(html.includes("apple-mobile-web-app-capable"), false);
  assert.equal(html.includes('id="pwa-tip"'), true);

  const css = fs.readFileSync(path.join(PORTAL_DIR, "style.css"), "utf8");
  assert.equal(css.includes("env(safe-area-inset-left)"), true);
  assert.equal(css.includes("env(safe-area-inset-right)"), true);

  for (const [file, size] of [
    ["icon-192.png", 192],
    ["icon-512.png", 512],
  ]) {
    const buf = fs.readFileSync(path.join(PORTAL_DIR, file));
    assert.equal(buf.readUInt32BE(16), size);
    assert.equal(buf.readUInt32BE(20), size);
  }
});
