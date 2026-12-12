import { useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { api } from "./lib/api";
import type { SeenBoot } from "@shared/types";
import { Shell } from "./components/Shell";
import { Today } from "./pages/Today";
import { Ask } from "./pages/Ask";
import { Timeline } from "./pages/Timeline";
import { WikiHome } from "./pages/WikiHome";
import { WikiPageView } from "./pages/WikiPage";
import { SearchPage } from "./pages/Search";
import { Settings } from "./pages/Settings";

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, [pathname]);
  return null;
}

export function App({ boot }: { boot: SeenBoot }) {
  useEffect(() => {
    if (boot.timezoneConfigured) return;
    const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!browserTz || browserTz === boot.timezone) return;
    // The daemon may run in WSL/UTC while the browser is in the user's zone.
    // Setting this once keeps chronicle period keys aligned with "my day".
    api("/api/settings", { method: "PATCH", body: JSON.stringify({ timezone: browserTz }) })
      .then(() => window.location.reload())
      .catch(() => {
        // a timezone mismatch is not fatal
      });
  }, [boot.timezone, boot.timezoneConfigured]);

  return (
    <>
      <ScrollToTop />
      <Routes>
        <Route element={<Shell boot={boot} />}>
          <Route index element={<Today />} />
          <Route path="ask" element={<Ask />} />
          <Route path="timeline" element={<Timeline />} />
          <Route path="wiki" element={<WikiHome />} />
          <Route path="wiki/:slug" element={<WikiPageView />} />
          <Route path="search" element={<SearchPage />} />
          <Route path="settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </>
  );
}
