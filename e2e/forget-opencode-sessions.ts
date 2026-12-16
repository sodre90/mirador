/** Run with Bun (bun:sqlite is not there in Playwright's Node): forgets every session of the opencode database at the path given, in the table its version keeps them in. */
import { Database } from "bun:sqlite";

const SESSION_TABLES = ["session", "session_v2"];

const database = new Database(process.argv[2]!);
database.run("PRAGMA busy_timeout = 5000");
const tables = database.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => name);
const sessionTables = SESSION_TABLES.filter((table) => tables.includes(table));
if (sessionTables.length === 0) throw new Error(`no session table in ${process.argv[2]}: ${tables.join(", ")}`);
for (const table of sessionTables) database.run(`DELETE FROM ${table}`);
database.close();
