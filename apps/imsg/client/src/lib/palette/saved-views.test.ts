import { expect, mock, test } from "bun:test";

if (process.env.COMMA_SAVED_VIEWS_CHILD !== "1") {
  test("a filter saved before the stored ones load joins them, on screen and in storage", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_SAVED_VIEWS_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  }, 30_000);
} else {
  const { DEFAULT_REFINEMENTS } = await import("@/lib/inbox-model");
  const view = (name: string) => ({ name, state: "all" as const, type: "all" as const, refinements: DEFAULT_REFINEMENTS });
  let disk = JSON.stringify({ byLens: {}, views: [{ ...view("VIP"), id: "1" }, { ...view("Work"), id: "2" }] });
  mock.module("@react-native-async-storage/async-storage", () => ({
    default: { getItem: async () => { const read = disk; await Bun.sleep(5); return read; }, setItem: async (_: string, value: string) => { disk = value; } },
  }));
  const { hydrateInboxFilters, inboxFilterSnapshot, saveView } = await import("./saved-views");

  test("nothing stored is lost to an early save", async () => {
    const loading = hydrateInboxFilters();
    saveView(view("New"));
    await loading;
    const names = (views: { name: string }[]) => views.map((saved) => saved.name);
    expect(names(inboxFilterSnapshot().views)).toEqual(["VIP", "Work", "New"]);
    expect(names(JSON.parse(disk).views)).toEqual(["VIP", "Work", "New"]);
  });
}
