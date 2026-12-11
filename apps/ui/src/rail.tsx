/**
 * The chats rail, as an island.
 *
 * It was the last region the page still built by hand: a div per chat, a span
 * per line, a button for the ×. The list itself is simple, but every card has a
 * hover state, an active state and a focus ring, and keeping three of those in
 * agreement with the rest of the page by hand is how they drift apart. So the
 * card is the same Card the approval card uses, the × is the same Button, and the
 * page only says which chats exist and which one is open.
 *
 * Nothing here talks to the runner: opening and deleting are the page's calls
 * (they need the session token and the dialog), so the island hands the id back
 * through the two callbacks below.
 */
import * as React from "react";
import { createRoot } from "react-dom/client";
import { Button } from "./button";
import { Card } from "./card";
import { cn } from "./cn";
import { refuseIsland } from "./bundle-guard";

export type RailChat = { id: string; title: string; when: string };

let chats: RailChat[] = [];
let openId: string | null = null;
let open = (_id: string) => {};
let remove = (_id: string) => {};
let rerender: (() => void) | null = null;

function Rail() {
  const [, bump] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    rerender = () => bump();
    return () => {
      rerender = null;
    };
  }, []);

  if (chats.length === 0) {
    return (
      <p className="m-0 px-0.5 font-mono text-[9px] uppercase tracking-[0.2em] text-[#8E8288]">
        no chats yet
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      {chats.map((chat) => {
        const active = chat.id === openId;
        return (
          <Card
            key={chat.id}
            role="button"
            tabIndex={0}
            aria-label={`open ${chat.title}`}
            aria-current={active ? "true" : undefined}
            onClick={() => open(chat.id)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                open(chat.id);
              }
            }}
            // The active state changes colour and a border's colour, never its
            // width: a rail that reflows when a chat is selected moves the card
            // under the cursor that just selected it.
            className={cn(
              "group cursor-pointer gap-1 rounded-none border-0 border-l-2 border-l-transparent bg-transparent py-2 pl-2.5 pr-2 shadow-none transition-colors",
              "hover:bg-[rgba(243,244,244,0.04)] focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-[#E7A6B6]",
              // The selected chat is a raised plum surface with a light wine edge,
              // not a tint of the accent: the surface is what marks it.
              active && "border-l-[#E7A6B6] bg-[#612D53]",
            )}
          >
            <div className="flex items-start justify-between gap-1.5">
              <span
                className={cn(
                  "min-w-0 flex-1 truncate font-mono text-[11.5px] leading-[1.4]",
                  active ? "text-[#F3F4F4]" : "text-[#b9bfd8]",
                )}
              >
                {chat.title}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                title="delete this chat"
                aria-label={`delete ${chat.title}`}
                onClick={(event) => {
                  // The button is inside the card, so it must not also open it.
                  event.stopPropagation();
                  remove(chat.id);
                }}
                className="-mr-0.5 -mt-1 size-6 shrink-0 text-[13px] leading-none text-[#B9ACB2] opacity-40 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 hover:text-[#F0A0A0]"
              >
                ×
              </Button>
            </div>
            <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-[#B9ACB2]">{chat.when}</span>
          </Card>
        );
      })}
    </div>
  );
}

const slot = document.getElementById("chats");
if (slot && !refuseIsland()) {
  createRoot(slot).render(<Rail />);
  (window as unknown as { evaRail: unknown }).evaRail = {
    setChats(next: RailChat[], nextOpenId: string | null) {
      chats = next;
      openId = nextOpenId;
      rerender?.();
    },
    onOpen(fn: (id: string) => void) {
      open = fn;
    },
    onDelete(fn: (id: string) => void) {
      remove = fn;
    },
  };
}
