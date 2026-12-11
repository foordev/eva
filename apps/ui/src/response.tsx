/**
 * What the model wrote, rendered as markdown.
 *
 * Answers come back with headings, lists, bold and code, and the transcript used
 * to print the asterisks. This is AI Elements' Response: Streamdown, which is
 * the renderer the registry pairs with that component, wrapped so it inherits the
 * page's type.
 *
 * Streamdown is chosen for one reason beyond markdown: it is built for text that
 * is still arriving. A half-written fence, a list with no last item yet and a
 * bold run that has not closed all render as what they are so far, instead of
 * flashing raw syntax and reflowing on every delta.
 */
import * as React from "react";
import { Streamdown } from "streamdown";
import { cn } from "./cn";

export type ResponseProps = React.ComponentProps<typeof Streamdown>;

export function Response({ className, ...props }: ResponseProps) {
  return <Streamdown className={cn("response", className)} {...props} />;
}
