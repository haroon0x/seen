import type { DB } from "../db";
import type { SeenConfig } from "../config";
import type { LLMClient } from "../llm/types";
import type { LogFn } from "../core/logger";
import type { SchedulerHandle } from "../derive/scheduler";

export interface ApiState {
  db: DB;
  config: SeenConfig;
  token: string;
  port: number;
  startedAt: number;
  home: string;
  llm: LLMClient;
  scheduler: SchedulerHandle | null;
  log: LogFn;
  reload(): void;
}
