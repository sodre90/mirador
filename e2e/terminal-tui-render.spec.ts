import { expect, test } from "@playwright/test";
import { addWorkspace, signIn, startConversation } from "./helpers.ts";
import { promptMark } from "./terminal-shell.ts";
import { TestHost } from "./test-host.ts";

const host = new TestHost();

test.beforeAll(() => host.start());
test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

const posixTuiScript = String.raw`
stty -echo
draw() {
  set -- $(stty size); h=$1; w=$2
  i=1
  while [ $i -le $h ]; do printf '\033[%d;1H\033[KROW-%d-%d' $i $i $w; i=$((i+1)); done
  printf '\033[%d;1H\033[KSTATUS' $h
}
printf '\033[?1049h\033[2J'
prev=""
while :; do
  cur=$(stty size)
  [ "$cur" != "$prev" ] && { prev=$cur; draw; }
  sleep 0.2
done
`.trim();

/** The same program in PowerShell, which reads the size from the console that ConPTY keeps at the terminal's. */
const powershellTuiScript = String.raw`$e = [char]27; [Console]::Write("$e[?1049h$e[2J"); $prev = ''; while ($true) { $h = [Console]::WindowHeight; $w = [Console]::WindowWidth; if ("$h $w" -ne $prev) { $prev = "$h $w"; for ($i = 1; $i -le $h; $i++) { [Console]::Write("$e[$i;1H$e[KROW-$i-$w") }; [Console]::Write("$e[$h;1H$e[KSTATUS") }; Start-Sleep -Milliseconds 200 }`;

test("a full-screen program keeps painting every row after the terminal grows and shrinks", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  await startConversation(page);
  await page.getByRole("button", { name: "Show terminal" }).click();
  await expect(page.locator(".terminal-pane .xterm-rows")).toContainText(promptMark);
  await page.locator(".terminal-pane .xterm-screen").click();

  const rows = page.locator(".terminal-pane .xterm-rows > div");
  const paintedEverywhere = async () => {
    const texts = await rows.evaluateAll((els) => els.map((el) => el.textContent ?? ""));
    const blank = texts
      .map((text, index) => [index, text] as const)
      .filter(([, text]) => !text.trim());
    return { rowCount: texts.length, blank, lastRow: texts.at(-1)?.trim() ?? "" };
  };

  await page.keyboard.type(`${process.platform === "win32" ? powershellTuiScript : posixTuiScript}\n`);
  await expect.poll(paintedEverywhere, { message: "the program paints every row to begin with" }).toEqual(
    expect.objectContaining({ blank: [], lastRow: "STATUS" }),
  );
  const startRows = (await paintedEverywhere()).rowCount;

  const viewport = page.viewportSize()!;
  const resizeTo = async (height: number, rowsMatch: (count: number) => boolean) => {
    await page.setViewportSize({ ...viewport, height });
    await expect
      .poll(
        async () => {
          const state = await paintedEverywhere();
          return { ...state, resized: rowsMatch(state.rowCount) };
        },
        { message: `painting is complete at height ${height}` },
      )
      .toEqual(expect.objectContaining({ resized: true, blank: [], lastRow: "STATUS" }));
  };

  await resizeTo(viewport.height + 300, (count) => count > startRows);
  await resizeTo(viewport.height, (count) => count === startRows);
  await resizeTo(viewport.height - 200, (count) => count < startRows);
  await resizeTo(viewport.height + 150, (count) => count > startRows);
});
