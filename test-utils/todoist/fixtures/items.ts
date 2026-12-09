import { Id } from "../../../convex/_generated/dataModel";

export function createMockTodoistItem(overrides: Record<string, unknown> = {}) {
  return {
    todoist_id: '123',
    content: 'Test task',
    description: '',
    project_id: 'inbox',
    section_id: undefined,
    parent_id: undefined,
    child_order: 1,
    priority: 1,
    due: undefined,
    labels: [],
    assignee_id: undefined,
    assigner_id: undefined,
    comment_count: 0,
    checked: false,
    is_deleted: false,
    added_at: new Date().toISOString(),
    completed_at: undefined,
    user_id: 'test-user',
    sync_version: 1,
    is_project_metadata: false,
    ...overrides,
  };
}

// Mock for database record (includes Convex fields)
export function createMockTodoistItemDB(overrides: Record<string, unknown> = {}) {
  const base = createMockTodoistItem(overrides);
  return {
    _id: `test-${Date.now()}-${Math.random()}` as Id<"todoist_items">,
    _creationTime: Date.now(),
    ...base,
    ...overrides,
  };
}