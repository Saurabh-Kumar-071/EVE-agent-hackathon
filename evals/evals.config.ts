import { defineEvalConfig } from "eve/evals";
import { disconnectDatabase } from "../src/db/connection";
import { seedDemoWorkspace } from "../src/services/demo-seed.service";

export default defineEvalConfig({
  maxConcurrency: 2,
  timeoutMs: 60_000,
  async setup() {
    await seedDemoWorkspace({ reset: false });
  },
  async teardown() {
    await disconnectDatabase();
  },
});
