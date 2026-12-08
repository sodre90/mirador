import { Database } from "bun:sqlite";

/**
 * Run with bun: prints, as JSON, where the host's database holds a text: the table of each row that does, and for an
 * event, its ACP session update or its own type, as `events:agent_message_chunk`.
 */
type StoredEvent = { type: string; update?: { sessionUpdate?: string } };
type Row = Record<string, unknown>;

const [databasePath, text] = process.argv.slice(2);
const db = new Database(databasePath!, { readonly: true });
const tables = (db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(({ name }) => name);

const asText = (value: unknown) => (value instanceof Uint8Array ? Buffer.from(value).toString("latin1") : String(value));
const holdsText = (row: Row) => Object.values(row).some((value) => asText(value).includes(text!));
function placeOf(table: string, row: Row) {
  if (table !== "events") return table;
  const event = JSON.parse(String(row.event)) as StoredEvent;
  return `events:${event.update?.sessionUpdate ?? event.type}`;
}

const places = tables.flatMap((table) => (db.query(`SELECT * FROM "${table}"`).all() as Row[]).filter(holdsText).map((row) => placeOf(table, row)));
console.log(JSON.stringify(places));
