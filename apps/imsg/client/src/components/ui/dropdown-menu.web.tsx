import type { JSX } from "react";

import { deferred } from "@/components/lazy-surfaces";

import type { DropdownMenuProps } from "./dropdown";

/** Loads right after the first paint: no menu opens before the page has drawn, so its code stays out of the first visit. */
export const DropdownMenu = deferred(
  () => import("./dropdown-listbox").then((m) => m.DropdownListbox),
  () => <></>,
  undefined,
  true,
) as <T extends string | number>(props: DropdownMenuProps<T>) => JSX.Element;
