import { v } from "convex/values";

import { internalMutation } from "../../../_generated/server";

/**
 * Extracts project metadata from special tasks.
 * Tasks with 'project-metadata' label or starting with '*' are treated as metadata carriers; writers store that as
 * is_project_metadata (isMetadataTask).
 */
export const extractProjectMetadata = internalMutation({
  args: {
    projectId: v.optional(v.string()), // If provided, only extract for this project
  },
  handler: async (ctx, args) => {
    const { projectId } = args;
    const metadataTasks = await ctx.db.query("todoist_items").withIndex("project_metadata", q => {
      const live = q.eq("is_project_metadata", true).eq("is_deleted", false);
      return projectId ? live.eq("project_id", projectId) : live;
    }).collect();

    // Within one project the index returns creation order, so the earliest task wins a sync_version tie.
    // Group by project
    const tasksByProject = new Map<string, typeof metadataTasks[0]>();

    for (const task of metadataTasks) {
      if (!task.project_id) continue;

      // Keep the most recently updated task per project
      const existing = tasksByProject.get(task.project_id);
      if (!existing || (task.sync_version > existing.sync_version)) {
        tasksByProject.set(task.project_id, task);
      }
    }

    // Update or create metadata for each project
    for (const [projectId, task] of tasksByProject) {
      const existingMetadata = await ctx.db
        .query("todoist_project_metadata")
        .withIndex("by_project", q => q.eq("project_id", projectId))
        .first();
      if (existingMetadata && !(task.sync_version > existingMetadata.sync_version)) continue;

      // Check if project exists
      const project = await ctx.db
        .query("todoist_projects")
        .withIndex("by_todoist_id", q => q.eq("todoist_id", projectId))
        .first();

      if (!project) continue;

      // Determine project type from labels
      let projectType: "area-of-responsibility" | "project-type" | undefined;
      if (task.labels.includes("area-of-responsibility")) {
        projectType = "area-of-responsibility";
      } else if (task.labels.includes("project-type")) {
        projectType = "project-type";
      }

      const metadataData = {
        project_id: projectId,
        priority: task.priority,
        scheduled_date: task.due?.date,
        description: task.description,
        project_type: projectType,
        source_task_id: task.todoist_id,
        last_updated: Date.now(),
        sync_version: Date.now(),
      };

      if (existingMetadata) {
        await ctx.db.patch(existingMetadata._id, metadataData);
      } else {
        // Create new
        await ctx.db.insert("todoist_project_metadata", metadataData);
      }
    }

    return {
      processedProjects: tasksByProject.size,
      metadataTasksFound: metadataTasks.length,
    };
  },
});