import { internalQuery } from "../../_generated/server";
import { retired } from "../../_lib/retired";

export const getRawActiveItems = internalQuery({ handler: retired });
