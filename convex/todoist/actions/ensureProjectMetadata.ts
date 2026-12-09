import { action } from "../../_generated/server";
import { retired } from "../../_lib/retired";

export const ensureAllProjectsHaveMetadata = action({ handler: retired });
export const ensureProjectHasMetadata = action({ handler: retired });
