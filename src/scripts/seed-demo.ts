import { seedDemoWorkspace } from "@/services/demo-seed.service";
import { disconnectDatabase } from "@/db/connection";

async function main() {
  const result = await seedDemoWorkspace({ reset: process.argv.includes("--reset") });
  console.log("Seeded demo workspace:", JSON.stringify(result, null, 2));
  await disconnectDatabase();
}

main().catch((err) => {
  console.error("Failed to seed demo workspace:", err);
  process.exit(1);
});
