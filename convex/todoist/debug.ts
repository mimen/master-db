import { v } from "convex/values";

import { query } from "../_generated/server";
import { retiredByReap22 } from "../_lib/retired";

export const getRecentlyModifiedItems = query({ handler: () => retiredByReap22("todoist/debug:getRecentlyModifiedItems") });

export const getCompletedItems = query({ handler: () => retiredByReap22("todoist/debug:getCompletedItems") });

export const getDeletedItems = query({ handler: () => retiredByReap22("todoist/debug:getDeletedItems") });

export const searchItemByContent = query({
  args: { searchTerm: v.string() },
  handler: () => retiredByReap22("todoist/debug:searchItemByContent"),
});

export const getItemByTodoistId = query({
  args: { todoistId: v.string() },
  handler: () => retiredByReap22("todoist/debug:getItemByTodoistId"),
});

export const getItemStats = query({ handler: () => retiredByReap22("todoist/debug:getItemStats") });

export const getRawSyncData = query({ handler: () => retiredByReap22("todoist/debug:getRawSyncData") });

export const getProjectByName = query({
  args: { name: v.string() },
  handler: () => retiredByReap22("todoist/debug:getProjectByName"),
});

export const getLabelByName = query({
  args: { name: v.string() },
  handler: () => retiredByReap22("todoist/debug:getLabelByName"),
});

export const getDeletedLabels = query({ handler: () => retiredByReap22("todoist/debug:getDeletedLabels") });

export const getSectionByName = query({
  args: { name: v.string() },
  handler: () => retiredByReap22("todoist/debug:getSectionByName"),
});
