/** The room each of these files or folders takes on disk, in bytes, as `du` counts its blocks, nothing followed; one not there is left out. */
export async function diskUsageOf(paths: string[]): Promise<Map<string, number>> {
  if (paths.length === 0) return new Map();
  const du = Bun.spawn(["du", "-sk", ...paths], { stdout: "pipe", stderr: "ignore" });
  const [printed] = await Promise.all([new Response(du.stdout).text(), du.exited]);
  return new Map(
    printed.split("\n").flatMap((line) => {
      const counted = /^(\d+)\t(.+)$/.exec(line);
      return counted ? [[counted[2]!, Number(counted[1]) * 1024] as const] : [];
    }),
  );
}
