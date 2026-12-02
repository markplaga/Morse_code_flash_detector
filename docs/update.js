// PWA-UPDATE-SYSTEM v2
const $ = id => document.getElementById(id);

export function setupUpdates(canReload) {
  const panel = $("updatePanel");
  if (!window.isSecureContext || !("serviceWorker" in navigator)) return;
  const serviceWorker = navigator.serviceWorker;
  const release = document.querySelector('meta[name="app-release"]').content;
  const base = new URL("./", document.baseURI);
  const laterKey = "morse-reader.update-later";
  const fiveMinutes = 5 * 60 * 1000;
  const hour = 60 * 60 * 1000;
  let registration, registering, checking;
  let lastCheck = 0;
  let dismissed, applying = false, changing = false;
  let offer = null;
  try { dismissed = sessionStorage.getItem(laterKey); } catch {}

  const status = message => { $("updateStatus").textContent = message; };

  function rpc(worker, message, timeout = 2200) {
    if (!worker) return Promise.resolve(null);
    return new Promise(resolve => {
      const channel = new MessageChannel();
      const timer = setTimeout(() => finish(null), timeout);
      function finish(result) {
        clearTimeout(timer);
        channel.port1.close();
        resolve(result);
      }
      channel.port1.onmessage = event => finish(event.data);
      try { worker.postMessage(message, [channel.port2]); }
      catch { finish(null); }
    });
  }

  async function workerRelease(worker) {
    return (await rpc(worker, { type: "GET_RELEASE" }))?.release || null;
  }

  function showOffer(next) {
    offer = next;
    $("updateOffer").hidden = !next;
    if (!next) return;
    $("declineUpdate").hidden = next.refresh;
    $("acceptUpdate").textContent = next.refresh ? "Refresh" : "Update now";
    $("updateLabel").textContent = next.refresh
      ? "A new release is active. Stop any session and clear the output before refreshing."
      : next.release ? "Update ready (" + next.release + ")." : "An update is ready.";
  }

  async function present(manual = false) {
    if (applying) return false;
    const controller = serviceWorker.controller;
    const current = await workerRelease(controller);
    if (applying || serviceWorker.controller !== controller) return false;
    if (current && current !== release) {
      showOffer({ worker: controller, release: current, refresh: true });
      return true;
    }
    const waiting = registration?.waiting;
    if (!waiting) {
      showOffer(null);
      return false;
    }
    const next = await workerRelease(waiting);
    if (applying || registration.waiting !== waiting) return false;
    if (manual && next && next === dismissed) {
      dismissed = null;
      try { sessionStorage.removeItem(laterKey); } catch {}
    }
    showOffer(next !== release && (manual || !next || next !== dismissed)
      ? { worker: waiting, release: next, refresh: false } : null);
    return true;
  }

  function observe(worker) {
    if (!worker) return;
    worker.addEventListener("statechange", () => {
      if (worker.state === "installed" || worker.state === "redundant") void present();
    });
  }

  function register() {
    if (registration) return Promise.resolve(registration);
    registering ||= serviceWorker.register(new URL("sw.js", base), {
      scope: base.href,
      updateViaCache: "none",
    }).then(result => {
      registration = result;
      result.addEventListener("updatefound", () => observe(result.installing));
      observe(result.installing);
      void present();
      return result;
    }).finally(() => { registering = null; });
    return registering;
  }

  function waitForInstall(worker) {
    if (!worker || !["installing", "parsed"].includes(worker.state)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error("Installation took too long")), 10000);
      function finish(error) {
        clearTimeout(timer);
        worker.removeEventListener("statechange", onChange);
        error ? reject(error) : resolve();
      }
      function onChange() {
        if (worker.state === "redundant") finish(new Error("Installation failed"));
        else if (["installed", "activating", "activated"].includes(worker.state)) finish();
      }
      worker.addEventListener("statechange", onChange);
      onChange();
    });
  }

  async function publishedRelease() {
    const url = new URL("version.json", base);
    url.searchParams.set("check", Date.now().toString());
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 7000);
    try {
      const response = await fetch(url, { cache: "no-store", signal: abort.signal });
      if (!response.ok) throw new Error("Version metadata unavailable");
      const metadata = await response.json();
      if (typeof metadata.release !== "string" || !metadata.release) throw new Error("Invalid release");
      return metadata.release;
    } finally {
      clearTimeout(timer);
    }
  }

  async function runCheck() {
    const reg = await register();
    await reg.update();
    await waitForInstall(reg.installing);
    return publishedRelease();
  }

  async function check(manual = false) {
    if (applying) return;
    if (manual) status("Checking for updates…");
    if (!checking) {
      lastCheck = Date.now();
      checking = runCheck().catch(() => null).finally(() => { checking = null; });
    }
    const remote = await checking;
    if (applying) return;
    const available = await present(manual);
    if (applying) return;
    if (!remote) {
      if (manual) status("Could not verify updates. Check your connection and try again.");
    } else if (available) {
      if (offer?.release && !offer.refresh && offer.release !== remote) {
        showOffer(null);
        if (manual) status("The available update does not match the published release. Try again later.");
      } else if (manual) status("");
    } else if (manual) {
      const active = await workerRelease(registration?.active);
      status(remote === release && active === release
        ? "You have the current version."
        : "The published update is not ready. Try again later.");
    }
  }

  function controllerChange() {
    let listener, timer;
    const promise = new Promise(resolve => {
      listener = () => resolve(true);
      serviceWorker.addEventListener("controllerchange", listener, { once: true });
      timer = setTimeout(() => resolve(false), 9000);
    });
    return {
      promise,
      cancel() {
        clearTimeout(timer);
        serviceWorker.removeEventListener("controllerchange", listener);
      },
    };
  }

  async function accept() {
    const next = offer;
    if (!next || applying || changing) return;
    if (!canReload()) {
      status("Stop the camera or flasher, copy and clear any output, and make sure settings can be saved before updating.");
      return;
    }
    applying = true;
    $("acceptUpdate").disabled = true;
    $("declineUpdate").disabled = true;
    let change;
    try {
      let expected = next.release;
      if (!next.refresh) {
        status("Verifying the update…");
        expected = await workerRelease(next.worker);
        if (!expected || expected === release || expected !== await publishedRelease() ||
            registration.waiting !== next.worker) {
          status("Could not verify this update. Check for updates and try again.");
          return;
        }
        if (!canReload()) {
          status("Stop the camera or flasher, copy and clear any output, and make sure settings can be saved before updating.");
          return;
        }
        change = controllerChange();
        const reply = await rpc(next.worker, { type: "SKIP_WAITING", release: expected }, 4500);
        if (reply?.status === "other-windows") {
          status("Close other Morse Reader windows before updating.");
          return;
        }
        if (reply?.status === "failed" || !await change.promise) {
          status("The update did not activate. Try again or choose Later.");
          return;
        }
      }
      const controller = serviceWorker.controller;
      if (await workerRelease(controller) !== expected || serviceWorker.controller !== controller || !canReload()) {
        status("Your session is still open. Copy and clear any output before refreshing.");
        return;
      }
      changing = true;
      location.reload();
    } catch {
      status("Could not verify this update. Check your connection and try again.");
    } finally {
      change?.cancel();
      applying = false;
      $("acceptUpdate").disabled = changing;
      $("declineUpdate").disabled = changing;
      if (!changing) void present();
    }
  }

  $("checkUpdate").onclick = () => void check(true);
  $("acceptUpdate").onclick = () => void accept();
  $("declineUpdate").onclick = () => {
    dismissed = offer?.release;
    if (dismissed) {
      try { sessionStorage.setItem(laterKey, dismissed); } catch {}
    }
    showOffer(null);
    status("");
  };
  serviceWorker.addEventListener("controllerchange", () => { if (!applying) void present(); });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && Date.now() - lastCheck >= fiveMinutes) void check();
  });
  setInterval(() => {
    if (!document.hidden && Date.now() - lastCheck >= hour) void check();
  }, 60 * 1000);
  panel.hidden = false;
  void check();
}
