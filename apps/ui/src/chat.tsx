import * as React from "react";
import { Message, MessageContent, MessageGroup, MessageHeader } from "./message";
import { Response } from "./response";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "./message-scroller";

/**
 * A turn in the transcript. "note" is the page talking about the run rather than
 * the assistant answering: a run that stopped at a ceiling, or a tool call that
 * was denied. It has no label and no panel, because it is not a message from
 * anyone and must not be mistaken for an answer.
 */
export type Turn = { id: string; role: "user" | "assistant" | "note"; text: string };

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
            {turns.map((turn) =>
              turn.role === "note" ? (
                <MessageScrollerItem key={turn.id} scrollAnchor={false}>
                  <p className="msg-note">{turn.text}</p>
                </MessageScrollerItem>
              ) : (
                <MessageScrollerItem key={turn.id} scrollAnchor={turn.role === "user"}>
                  <Message align={turn.role === "user" ? "end" : "start"}>
                    <MessageContent>
                      <MessageHeader className="m-0 px-0 font-mono text-[9px] uppercase tracking-[0.26em] text-[#B9ACB2]">
                        {turn.role === "user" ? "you" : "eva"}
                      </MessageHeader>
                      {/* The panel: every message is a block on the HUD rather
                          than bare text, and the role is the fill, not a tail. A
                          panel is never a bubble: no tail, no pill, a 3px corner
                          and one hairline. The label stays outside it. */}
                      <div className="msg-panel" data-role={turn.role}>
                        {turn.role === "user" ? (
                          <UserBody text={turn.text} />
                        ) : (
                          <Response className="m-0 min-w-0 text-[13.5px] leading-[1.65] text-[#F3F4F4]">
                            {turn.text}
                          </Response>
                        )}
                      </div>
                    </MessageContent>
                  </Message>
                </MessageScrollerItem>
              ),
            )}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}

/**
 * What the person typed, as they typed it. Their words are not markdown: a
 * message that says `a * b` should read as `a * b`, not turn half of it italic.
 */
function UserBody({ text }: { text: string }) {
  return (
    <MessageGroup className="m-0 min-w-0 items-end gap-2 text-[13.5px] leading-[1.65] text-right">
      {text.split("\n\n").map((block, index) => (
        <p key={index} className="m-0 whitespace-pre-wrap break-words text-[#F3F4F4]">
          {block}
        </p>
      ))}
    </MessageGroup>
  );
}
