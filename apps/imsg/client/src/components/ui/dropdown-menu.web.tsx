import type { JSX } from "react";

import { deferred } from "@/components/lazy-surfaces";

import type { DropdownMenuProps } from "./dropdown";

const Listbox = deferred(() => import("./dropdown-listbox").then((m) => m.DropdownListbox), () => <></>, undefined, true);

/** Loads right after the first paint: no menu opens before the page has drawn, so its code stays out of the first visit. */
export const DropdownMenu = Listbox as <T extends string | number>(props: DropdownMenuProps<T>) => JSX.Element;
/** A press asks again, in case that first load failed. */
export const loadDropdownMenu = (): Promise<unknown> => Listbox.preload();
