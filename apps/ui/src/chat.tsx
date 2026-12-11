import * as React from "react";
import { Message, MessageContent, MessageHeader, MessageGroup } from "./message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "./message-scroller";
import { cn } from "./cn";

export type Turn = { id: string; role: "user" | "assistant"; text: string; at: string };

/**
 * The chat column. The message list, the spacing and the scroll behaviour come
 * from shadcn's AI Elements Message and Message Scroller; only the type, colour
 * and the label above each turn are ours.
 */
export function ChatThread({ turns }: { turns: Turn[] }) {
  return (
    <MessageScrollerProvider>
      <MessageScroller className="min-h-0 flex-1">
        <MessageScrollerViewport>
          <MessageScrollerContent className="gap-6 px-1 pb-10 pt-6">
            {turns.map((turn) => (
              <MessageScrollerItem key={turn.id} scrollAnchor={turn.role === "user"}>
                <Message align={turn.role === "user" ? "end" : "start"}>
                  <MessageContent>
                    <MessageHeader className="font-mono text-[10px] uppercase tracking-[0.24em]">
                      {turn.role === "user" ? "you" : "eva"}
                    </MessageHeader>
                    <Body text={turn.text} end={turn.role === "user"} />
                  </MessageContent>
                </Message>
              </MessageScrollerItem>
            ))}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

/** Plain text with the one shape the transcript needs: a list of lines. */
function Body({ text, end }: { text: string; end: boolean }) {
  const blocks = text.split("\n\n");
  return (
    <MessageGroup className={cn("text-[15px] leading-[1.7]", end && "items-end text-right")}>
      {blocks.map((block, i) => {
        const lines = block.split("\n");
        const isList = lines.every((l) => l.startsWith("- "));
        if (!isList) return <p key={i} className="text-foreground/90">{block}</p>;
        return (
          <ul key={i} className="flex flex-col gap-1">
            {lines.map((l, j) => (
              <li key={j} className="text-foreground/90">{l.slice(2)}</li>
            ))}
          </ul>
        );
      })}
    </MessageGroup>
  );
}
