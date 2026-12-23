const CACHE = "family-income-v-20261223a";
const PRECACHE = /*PRECACHE_START*/["./","apple-touch-icon.png","badge-96.png","favicon-16.png","favicon-32.png","favicon.ico","icon-192.png","icon-512.png","maskable-192.png","maskable-512.png","index.html","lib/family-logic.js","logo.svg","manifest.webmanifest","notif-icon-192.png"]/*PRECACHE_END*/;

const EXTRA_URLS = [
  "https://cdn.tailwindcss.com",
  "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap",
];

const RUNTIME_HOSTS = new Set(["cdn.tailwindcss.com", "fonts.googleapis.com", "fonts.gstatic.com"]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(PRECACHE);
      await Promise.all(
        EXTRA_URLS.map(async (url) => {
          try {
            const response = await fetch(url, { mode: "cors", credentials: "omit" });
            if (response && response.ok) await cache.put(url, response);
          } catch {
            // A CDN miss must not block install. The fetch handler caches it on the next visit.
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

const PUSH_DB = "family-income-push";
const PUSH_STORE = "kv";

function pushB64ToUint8(s) {
  let str = String(s || "").replace(/-/g, "+").replace(/_/g, "/");
  while (str.length % 4) str += "=";
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function openPushDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(PUSH_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PUSH_STORE)) db.createObjectStore("kv");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function readPushConfig() {
  return openPushDb().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(PUSH_STORE, "readonly");
    const req = tx.objectStore(PUSH_STORE).get("config");
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  }));
}

async function registerPushWithServer(cfg, sub) {
  if (!cfg || !cfg.url || !cfg.key || !sub) return;
  const json = sub.toJSON();
  await fetch(cfg.url, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify({
      action: "pushSubscribe",
      key: cfg.key,
      subscription: { endpoint: json.endpoint, keys: json.keys || {} },
      device: cfg.device || "",
    }),
    redirect: "follow",
    cache: "no-store",
    credentials: "omit",
  });
}

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    const cfg = await readPushConfig().catch(() => null);
    const key = (event.oldSubscription && event.oldSubscription.options && event.oldSubscription.options.applicationServerKey)
      || (cfg && cfg.publicKey ? pushB64ToUint8(cfg.publicKey) : null);
    if (!key) {
      const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      clients.forEach((client) => client.postMessage({ type: "push-subscription-changed" }));
      return;
    }
    const sub = await self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: key,
    });
    if (cfg && cfg.enabled !== false) await registerPushWithServer(cfg, sub);
    const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    clients.forEach((client) => client.postMessage({ type: "push-subscription-changed" }));
  })());
});

self.addEventListener("push", (event) => {
  // Payload-less VAPID pushes have no event.data. The text is generic on purpose:
  // encrypting a body needs AES-GCM, which this Apps Script sender does not do.
  let title = "Family Income";
  let body = "Reminder — open the app to log income.";
  if (event.data) {
    try {
      const data = event.data.json();
      if (data && data.title) title = String(data.title);
      if (data && data.body) body = String(data.body);
    } catch {
      try {
        const text = event.data.text();
        if (text) body = text;
      } catch { /* keep the generic body */ }
    }
  }
  const icon = new URL("notif-icon-192.png", self.registration.scope).href;
  const badge = new URL("badge-96.png", self.registration.scope).href;
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon,
    badge,
    data: { url: "./" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || "./", self.registration.scope).href;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of all) {
      if ("focus" in client) {
        await client.focus();
        return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(target);
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  // Never cache the cloud-sync backend (Apps Script and its redirect host).
  if (/(^|\.)script\.google\.com$|(^|\.)googleusercontent\.com$/.test(url.hostname)) return;
  const sameOrigin = url.origin === self.location.origin;
  if (!sameOrigin && !RUNTIME_HOSTS.has(url.hostname)) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(self.registration.scope, copy)).catch(() => {});
          return response;
        })
        .catch(async () =>
          (await caches.match(self.registration.scope)) ||
          (await caches.match(new URL("index.html", self.registration.scope))) ||
          Response.error(),
        ),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(request);
      try {
        const response = await fetch(request);
        if (response && (response.ok || response.type === "opaque")) {
          cache.put(request, response.clone()).catch(() => {});
        }
        return response;
      } catch (error) {
        if (cached) return cached;
        throw error;
      }
    })(),
  );
});
