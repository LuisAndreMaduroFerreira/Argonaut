import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { AppStateProvider } from "./hooks/useAppState";
import { MissionsProvider } from "./hooks/useMissions";
import { DialogsProvider } from "./hooks/useDialogs";
import { SessionProvider } from "./hooks/useSession";
// The fonts ship with the app, so nothing is fetched from outside and they work offline.
import "@fontsource-variable/newsreader/opsz.css";
import "@fontsource-variable/newsreader/opsz-italic.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./styles/index.css";

// The browser version (another machine, over HTTPS) keeps a copy of the app, so it opens even
// while the Windows PC is off (public/sw.js). Never on the PC itself.
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
if ("serviceWorker" in navigator && window.isSecureContext && !LOCAL_HOSTS.has(location.hostname)) {
  void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
}

const container = document.getElementById("root");
if (!container) {
  throw new Error("Root element #root not found");
}

createRoot(container).render(
  <StrictMode>
    <DialogsProvider>
      {/* Signed in (or this PC) before anything loads; see useSession. */}
      <SessionProvider>
        <AppStateProvider>
          <MissionsProvider>
            <App />
          </MissionsProvider>
        </AppStateProvider>
      </SessionProvider>
    </DialogsProvider>
  </StrictMode>,
);
