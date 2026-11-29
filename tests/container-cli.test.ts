import { expect, test } from "bun:test";
import { containerCli } from "../host/sandbox/container-cli.ts";

const printsHomeAndExtra = ["-e", "console.log(process.env.HOME, process.env.EXTRA ?? 'none')"];

test("the container tool runs with this computer's environment, and with what a run gives it besides", async () => {
  const cli = containerCli(process.execPath);
  expect((await cli.run(printsHomeAndExtra)).stdout.trim()).toBe(`${process.env.HOME} none`);
  expect((await cli.run(printsHomeAndExtra, { environment: { EXTRA: "given" } })).stdout.trim()).toBe(`${process.env.HOME} given`);
});
