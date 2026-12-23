(() => {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // Offline caching is optional; ignore registration failures gracefully.
      });
    });
  }

  let deferredPrompt = null;
  const installBtn = document.getElementById("install-btn");
  const pwaTip = document.getElementById("pwa-tip");

  const isInstalledMode =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: minimal-ui), (display-mode: standalone)").matches;

  if (isInstalledMode && pwaTip) {
    pwaTip.hidden = true;
  }

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event;
    if (installBtn) {
      installBtn.hidden = false;
    }
  });

  if (installBtn) {
    installBtn.addEventListener("click", async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      try {
        await deferredPrompt.userChoice;
      } finally {
        deferredPrompt = null;
        installBtn.hidden = true;
      }
    });
  }

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    if (installBtn) {
      installBtn.hidden = true;
    }
    if (pwaTip) {
      pwaTip.hidden = true;
    }
  });
})();
