import { describe, expect, it } from "vitest"

import { listDefinitions } from "./listDefinitions"
import type { ListPresentationContext } from "./types"

function description(key: "inbox" | "project" | "priority" | "label", taskCount: number) {
  const context = {
    taskCount,
    params: { projectId: "p-1", level: 1, label: "errand" },
    support: { projectsWithMetadata: [], labels: [] },
  } as unknown as ListPresentationContext<never>
  return (listDefinitions[key].getHeader as (c: typeof context) => { description?: string })(context).description
}

describe("list header task counts", () => {
  it("says one task, not one tasks", () => {
    expect(description("inbox", 1)).toBe("1 task to process")
    expect(description("project", 1)).toBe("1 task in this project")
    expect(description("priority", 1)).toMatch(/^1 task with P[1-4] priority$/)
    expect(description("label", 1)).toBe("1 task with @errand label")
  })

  it("keeps the plural for other counts", () => {
    expect(description("inbox", 0)).toBe("0 tasks to process")
    expect(description("project", 2)).toBe("2 tasks in this project")
  })
})
