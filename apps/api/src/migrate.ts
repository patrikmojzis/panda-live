import {readdir, readFile} from "node:fs/promises";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {db} from "./db.js";

const migrationsDir = fileURLToPath(new URL("../migrations", import.meta.url));

await db.query(`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )
`);

const files = (await readdir(migrationsDir))
  .filter((file) => file.endsWith(".sql"))
  .sort((a, b) => a.localeCompare(b));

for (const file of files) {
  const exists = await db.query("SELECT 1 FROM schema_migrations WHERE name = $1", [file]);
  if (exists.rows.length) {
    continue;
  }

  const sql = await readFile(join(migrationsDir, file), "utf8");
  await db.query("BEGIN");
  try {
    await db.query(sql);
    await db.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
    await db.query("COMMIT");
    console.info(`[db] applied ${file}`);
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

await db.end();
