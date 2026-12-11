import { expect, test } from "vitest";

import { internal } from "../../../_generated/api";
import { readTest } from "../../../readFixture.vitest";

test("extractProjectMetadata rejects with retiredByReap22 (stage 1)", async () => {
  const t = readTest();
  const extract = internal.todoist.computed.mutations.extractProjectMetadata.extractProjectMetadata;

  await expect(t.mutation(extract, {})).rejects.toThrow(
    "retiredByReap22: todoist/computed/mutations/extractProjectMetadata:extractProjectMetadata",
  );
  await expect(t.mutation(extract, { projectId: "prj00000000000000" })).rejects.toThrow(
    "retiredByReap22: todoist/computed/mutations/extractProjectMetadata:extractProjectMetadata",
  );
});
