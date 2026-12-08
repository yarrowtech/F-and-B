// Caches the built app so it opens without internet. Production build only:
// the Vite dev server has no precache list.
export const registerOfflineCache = () => {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", async () => {
    try {
      await navigator.serviceWorker.register("/push-sw.js", { scope: "/" });
      const registration = await navigator.serviceWorker.ready;
      registration.active?.postMessage("cache-app");
    } catch (error) {
      console.error("Offline cache setup failed", error);
    }
  });
};
