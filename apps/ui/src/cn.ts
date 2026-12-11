import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** The one helper every shadcn component expects: merge classes, last one wins. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
