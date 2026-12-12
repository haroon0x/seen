/// <reference types="vite/client" />
import type { SeenBoot } from "@shared/types";

declare global {
  interface Window {
    __SEEN_BOOT__?: SeenBoot;
  }
}

export {};
