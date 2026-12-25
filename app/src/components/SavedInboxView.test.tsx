// @vitest-environment jsdom
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, test, vi } from "vitest"

const mockSetStatus = vi.fn()
const mockSetNotes = vi.fn()
const mockToastError = vi.fn()

let mockItems: Record<string, unknown>[] = []

vi.mock("convex/react", () => ({
  useQuery: () => [],
  usePaginatedQuery: () => ({ results: mockItems, status: "Exhausted", loadMore: vi.fn() }),
  useMutation: (ref: string) => (ref === "setStatus" ? mockSetStatus : mockSetNotes),
}))

vi.mock("@/convex/_generated/api", () => ({
  api: {
    saved: {
      public: {
        tagCounts: "tagCounts",
        list: "list",
        setStatus: "setStatus",
        setNotes: "setNotes",
      },
    },
  },
}))

vi.mock("sonner", () => ({
  toast: { error: (...args: unknown[]) => mockToastError(...args) },
}))

import { SavedInboxView } from "./SavedInboxView"

describe("SavedInboxView", () => {
  beforeEach(() => {
    mockSetStatus.mockReset()
    mockSetNotes.mockReset()
    mockToastError.mockReset()
    mockItems = [
      {
        _id: "saved-1",
        platform: "x",
        author: "Alex",
        url: "javascript:alert(1)",
        text: "Unsafe link item",
        media: [
          { type: "image", src: "javascript:alert(2)" },
          { type: "image", src: "data:text/html,<script>alert(1)</script>" },
          { type: "image", src: "https://cdn.example.com/ok.jpg" },
        ],
        tags: ["music"],
        status: "new",
        notes: "initial",
      },
      {
        _id: "saved-2",
        platform: "x",
        author: "Sam",
        url: "https://example.com/post",
        text: "Safe link item",
        media: [],
        tags: [],
        status: "new",
        notes: "",
      },
    ]
  })

  test("allows only http/https href/media schemes, preserves focused notes during remote updates, and reports status errors", async () => {
    const user = userEvent.setup()
    const { rerender } = render(<SavedInboxView />)

    // Only the safe https item renders an Open link, and only the https media renders.
    const links = screen.getAllByRole("link", { name: /open/i })
    expect(links).toHaveLength(1)
    expect(links[0]?.getAttribute("href")).toBe("https://example.com/post")
    const images = document.querySelectorAll("img")
    expect(images).toHaveLength(1)
    expect(images[0]?.getAttribute("src")).toBe("https://cdn.example.com/ok.jpg")

    // Editing notes stays intact if a remote subscription update arrives while focused.
    const textarea = screen.getAllByPlaceholderText("Notes")[0] as HTMLTextAreaElement
    await user.click(textarea)
    await user.type(textarea, " draft")
    mockItems = [{ ...mockItems[0], notes: "remote update" }, mockItems[1]!]
    rerender(<SavedInboxView />)
    expect(textarea.value).toBe("initial draft")

    // Status mutation error shows a toast instead of an unhandled rejection.
    mockSetStatus.mockRejectedValueOnce(new Error("Network offline"))
    await user.click(screen.getAllByRole("button", { name: "Keep" })[0]!)
    expect(mockToastError).toHaveBeenCalledWith("Network offline")
  })
})
