import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import type { SeenBoot } from "@shared/types";
import { App } from "./App";
import { UiProvider, Splash, BootError } from "./components/UiProvider";
import { getBoot } from "./lib/api";
import "./styles.css";

function Root() {
  const [boot, setBoot] = useState<SeenBoot | null>(window.__SEEN_BOOT__ ?? null);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    getBoot()
      .then(setBoot)
      .catch((err: Error) => setError(err));
  }, []);

  if (error) return <BootError error={error} />;
  if (!boot) return <Splash />;

  return (
    <BrowserRouter>
      <UiProvider>
        <App boot={boot} />
      </UiProvider>
    </BrowserRouter>
  );
}

const container = document.getElementById("root");
if (!container) throw new Error("Root element missing");
createRoot(container).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
