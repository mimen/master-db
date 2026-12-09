import { Doc } from "../../_generated/dataModel";

/** A task carries its project's metadata when labelled `project-metadata` or its content starts with `*`. */
export function isMetadataTask(task: Pick<Doc<"todoist_items">, "content" | "labels">): boolean {
  return task.labels.includes("project-metadata") || task.content.startsWith("*");
}
