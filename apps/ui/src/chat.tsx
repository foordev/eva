import * as React from "react";
import { Message, MessageContent, MessageGroup, MessageHeader } from "./message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "./message-scroller";

export type Turn = { id: string; role: "user" | "assistant"; text: string };

/**
 * The chat column. The list, the spacing, the stick-to-bottom behaviour and the
 * scrollbar all come from shadcn's AI Elements Message and Message Scroller.
 * What is ours is the type, the colour and the label above each turn.
 */
export function ChatThread({ turns }: { turns: Turn[] }) {
  return (
    <MessageScrollerProvider defaultScrollPosition="end" autoScroll>
      <MessageScroller className="min-h-0 flex-1">
        <MessageScrollerViewport className="px-1">
          <MessageScrollerContent className="gap-6 pb-6 pt-2">
            {turns.map((turn) => (
              <MessageScrollerItem key={turn.id} scrollAnchor={turn.role === "user"}>
                <Message align={turn.role === "user" ? "end" : "start"}>
                  <MessageContent>
                    <MessageHeader className="m-0 px-0 font-mono text-[9px] uppercase tracking-[0.26em] text-[#6e7390]">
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

/**
 * Plain text, with the one shape the transcript needs: blank-line paragraphs and
 * dash lists. Resets are written out because this page does not load Tailwind's
 * preflight: the page's own chrome is hand-set and a global reset would move it.
 */
function Body({ text, end }: { text: string; end: boolean }) {
  const blocks = text.split("\n\n");
  return (
    <MessageGroup
      className={`m-0 min-w-0 gap-2 text-[13.5px] leading-[1.65] ${end ? "items-end text-right" : ""}`}
    >
      {blocks.map((block, index) => {
        const lines = block.split("\n");
        const isList = lines.length > 1 && lines.every((line) => line.startsWith("- "));
        if (!isList) {
          return (
            <p key={index} className="m-0 whitespace-pre-wrap break-words text-[#dfe3f4]">
              {block}
            </p>
          );
        }
        return (
          <ul key={index} className="m-0 flex list-none flex-col gap-1 p-0">
            {lines.map((line, i) => (
              <li key={i} className="m-0 p-0 text-[#dfe3f4]">
                {line.slice(2)}
              </li>
            ))}
          </ul>
        );
      })}
    </MessageGroup>
  );
}
