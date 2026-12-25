import { afterAll, expect, mock, test } from "bun:test";

if (process.env.COMMA_OFFLINE_BAR_CHILD !== "1") {
  test("the offline bar", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.filename], {
      cwd: import.meta.dir, env: { ...process.env, COMMA_OFFLINE_BAR_CHILD: "1" }, stdout: "pipe", stderr: "pipe",
    });
    const [stdout, stderr, exit] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ exit, output: exit ? stdout + stderr : "" }).toEqual({ exit: 0, output: "" });
  });
} else {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<div id='root'></div>");
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, ShadowRoot: dom.window.ShadowRoot, IS_REACT_ACT_ENVIRONMENT: true });
  afterAll(() => dom.window.close());
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  // The page's own markup, not a stand-in: what a screen reader hears depends on it.
  const web = await import("react-native-web" as string) as object;
  mock.module("react-native", () => web);
  mock.module("@expo/vector-icons/Ionicons", () => ({
    default: ({ name, ...rest }: { name: string; "aria-hidden"?: boolean }) => createElement("i", { "aria-hidden": rest["aria-hidden"] }, name),
  }));
  mock.module("@/hooks/use-theme", () => ({ useTheme: () => ({ backgroundElement: "#eee", textSecondary: "#555" }) }));
  const { OfflineBar } = await import("./offline-bar");

  const container = document.getElementById("root")!;
  const icon = () => container.querySelector("[aria-hidden]")?.textContent;
  const words = () => { const copy = container.cloneNode(true) as HTMLElement; copy.querySelector("[aria-hidden]")?.remove(); return copy.textContent; };

  test("says what is true, and says each change once", async () => {
    const root = createRoot(container);
    const show = (state: "offline" | "behind" | null, empty = false) =>
      act(async () => { root.render(createElement(OfflineBar, { offline: state === "offline", behind: state === "behind", empty })); });
    await show(null);
    const region = container.querySelector("[role=status]")!;
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(words()).toBe("");

    const spoken: (string | null)[] = [];
    const observer = new dom.window.MutationObserver((records) => {
      for (const { target } of records) if (!(target.parentElement ?? (target as Element)).closest("[aria-hidden]")) spoken.push(words());
    });
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    const behind = "Catching up. Newer messages may be missing.";
    const offline = "Offline. Messages send when you reconnect.";
    await show("behind");
    expect(icon()).toBe("cloud-download-outline");
    await show("behind");
    await show("offline");
    expect(icon()).toBe("cloud-offline-outline");
    await show("behind");
    expect(spoken).toEqual([behind, offline, behind]);
    expect(container.querySelector("[role=status]"), "a region that was swapped would not be heard").toBe(region);

    await show("offline", true);
    expect(words()).toBe("Offline. Reconnecting…");
    await show(null);
    expect(words()).toBe("");
    observer.disconnect();
    await act(async () => { root.unmount(); });
  });
}
