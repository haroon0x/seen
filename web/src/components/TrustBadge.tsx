import { ShieldCheck, ShieldAlert, User, Sparkles } from "lucide-react";
import type { Trust } from "@shared/types";
import { Badge } from "./primitives";

export function TrustBadge({ trust = "untrusted" }: { trust?: Trust }) {
  if (trust === "user") {
    return (
      <Badge tone="sage">
        <User size={11} strokeWidth={1.8} /> you
      </Badge>
    );
  }
  if (trust === "assistant") {
    return (
      <Badge tone="sky">
        <Sparkles size={11} strokeWidth={1.8} /> seen
      </Badge>
    );
  }
  return (
    <Badge tone="muted">
      <ShieldAlert size={11} strokeWidth={1.8} /> captured
    </Badge>
  );
}

export function LocalBadge() {
  return (
    <Badge tone="sage">
      <ShieldCheck size={11} strokeWidth={1.8} /> local only
    </Badge>
  );
}
