import { describe, expect, test } from "bun:test";
import { removeOnceFree } from "./remove-once-free.ts";

const failingWith = (code: string) => Object.assign(new Error(code), { code });

/** A removal that fails with `code` the first `times` times, then succeeds; counts its tries. */
function removeHeld(code: string, times: number) {
  const tries: string[] = [];
  const remove = async (path: string) => {
    tries.push(path);
    if (tries.length <= times) throw failingWith(code);
  };
  return { remove, tries };
}

describe("removing a folder a closing process still holds", () => {
  test("tries again until Windows lets it go", async () => {
    for (const code of ["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"]) {
      const { remove, tries } = removeHeld(code, 2);
      await removeOnceFree("folder", remove, 500, 1);
      expect(tries).toEqual(["folder", "folder", "folder"]);
    }
  });

  test("fails with Windows' error once the folder stays held past the wait", async () => {
    const { remove } = removeHeld("EBUSY", Infinity);
    await expect(removeOnceFree("folder", remove, 20, 5)).rejects.toMatchObject({ code: "EBUSY" });
  });

  test("fails at once for any other error", async () => {
    const { remove, tries } = removeHeld("ENOENT", Infinity);
    await expect(removeOnceFree("folder", remove, 500, 1)).rejects.toMatchObject({ code: "ENOENT" });
    expect(tries).toHaveLength(1);
  });
});
