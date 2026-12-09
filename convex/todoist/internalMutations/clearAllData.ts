import type { TableNames } from "../../_generated/dataModel";
import { internalMutation } from "../../_generated/server";

export const clearAllData = internalMutation({
  args: {},
  handler: async (ctx) => {
    // Get all todoist-related tables
    const tables = [
      "todoist_items",
      "todoist_projects",
      "todoist_sections",
      "todoist_labels",
      "todoist_notes",
      "todoist_project_metadata",
      "todoist_reminders",
    ] as const satisfies readonly TableNames[];

    // Clear each table
    for (const table of tables) {
      console.warn(`Clearing table: ${table}`);

      const documents = await ctx.db.query(table).collect();

      // Delete each document
      for (const doc of documents) {
        await ctx.db.delete(doc._id);
      }

      console.warn(`Cleared ${documents.length} documents from ${table}`);
    }

    return { success: true };
  },
});
