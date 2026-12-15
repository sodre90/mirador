import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { logSlowQueries } from "../host/slow-queries.ts";

function watchedDatabase(msPerQuery: number) {
  const db = new Database(":memory:");
  db.run("CREATE TABLE secrets (name TEXT, value TEXT)");
  const lines: string[] = [];
  let clock = 0;
  logSlowQueries(db, { log: (line) => lines.push(line), slowMs: 200, now: () => (clock += msPerQuery) });
  return { db, lines };
}

function saveTheSecret(db: Database) {
  db.query("INSERT INTO secrets (name, value)\n   VALUES (?, ?)").run("token", "s3cr3t");
}

describe("slow store queries", () => {
  test("one that takes long enough is logged with how long it took, the code that asked and its SQL, not the values bound to it", () => {
    const { db, lines } = watchedDatabase(250);
    saveTheSecret(db);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toStartWith("slow store query, 250 ms, from saveTheSecret slow-queries.test.ts:");
    expect(lines[0]).toEndWith(": INSERT INTO secrets (name, value) VALUES (?, ?)");
    expect(lines[0]).not.toContain("s3cr3t");
  });

  test("a quick one is not logged, and what it reads still comes back", () => {
    const { db, lines } = watchedDatabase(10);
    saveTheSecret(db);
    expect(db.query("SELECT value FROM secrets WHERE name = ?").get("token")).toEqual({ value: "s3cr3t" });
    expect(db.query("SELECT name FROM secrets").all()).toEqual([{ name: "token" }]);
    expect(db.query("SELECT name FROM secrets").values()).toEqual([["token"]]);
    expect(lines).toEqual([]);
  });

  test("the store logs them on stderr, so a command that opens it prints only its own answer on stdout", () => {
    const databasePath = join(mkdtempSync(join(tmpdir(), "slow-store-")), "state.sqlite");
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "command-on-a-slow-store.ts"), databasePath]);
    expect(JSON.parse(run.stdout.toString())).toEqual({ answer: 42 });
    expect(run.stderr.toString()).toContain("slow store query, 1000 ms, from ");
  });
});
