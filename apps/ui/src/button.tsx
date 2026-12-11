import * as React from "react";
import { cn } from "./cn";

/**
 * The one piece of shadcn's Button this project needs: the message scroller uses
 * it for its scroll affordance. Written here rather than vendored because the
 * registry version pulls Radix's Slot, and the page has no Radix anywhere else.
 */
const variants = {
  secondary: "border border-border bg-muted text-foreground hover:bg-accent",
  outline: "border border-border bg-transparent text-foreground hover:bg-muted",
  ghost: "border-0 bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
} as const;

const sizes = {
  "icon-sm": "size-8 rounded-full [&_svg]:size-4",
  sm: "h-8 rounded-full px-3 text-xs",
} as const;

export function Button({
  className,
  variant = "secondary",
  size = "sm",
  ...props
}: React.ComponentProps<"button"> & { variant?: keyof typeof variants; size?: keyof typeof sizes }) {
  return (
    <button
      data-slot="button"
      className={cn(
        "inline-flex appearance-none items-center justify-center gap-1.5 bg-transparent transition-colors disabled:pointer-events-none disabled:opacity-50",
        variants[variant],
        sizes[size],
        className
      )}
      {...props}
    />
  );
}
