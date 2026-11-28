import { AppDatabase } from "./db";

function parseArgs(argv: string[]): { seedFile?: string; dbPath: string } {
  let seedFile: string | undefined;
  let dbPath = process.env.PHONE_AGENT_DB || "data/phone-agent.db";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if ((arg === "--file" || arg === "-f") && argv[i + 1]) {
      seedFile = argv[++i];
    } else if (arg.startsWith("--file=")) {
      seedFile = arg.slice("--file=".length);
    } else if (arg === "--db" && argv[i + 1]) {
      dbPath = argv[++i]!;
    } else if (arg.startsWith("--db=")) {
      dbPath = arg.slice("--db=".length);
    }
  }
  return { seedFile, dbPath };
}

const { seedFile, dbPath } = parseArgs(process.argv.slice(2));
const db = new AppDatabase(dbPath, seedFile ? { seedPath: seedFile } : {});
const result = db.applySeedConfig(seedFile);
db.db.close();

console.log(
  `[seed] Database: ${dbPath}\n` +
    `[seed] Source:   ${result.source}\n` +
    `[seed] Added:    personas=${result.added_personas}, libraries=${result.added_libraries}, collect_templates=${result.added_collect_templates}, saved_tasks=${result.added_saved_tasks}`,
);
