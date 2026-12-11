/**
 * The live page's chat column, mounted as an island.
 *
 * apps/ui/app.js owns the page and the stream; this file owns the transcript and
 * renders it with shadcn's AI Elements components. The two talk through the
 * three calls on window.evaChat, which is the whole interface: set the list, add
 * a turn, replace a turn's text as it streams.
 */
import * as React from "react";
import { createRoot } from "react-dom/client";
import { ChatThread, type Turn } from "./chat";
import { refuseIsland } from "./bundle-guard";

let turns: Turn[] = [];
let rerender: (() => void) | null = null;

function Island() {
  const [, bump] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    rerender = () => bump();
    return () => {
      rerender = null;
    };
  }, []);
  return <ChatThread turns={turns} />;
}

const slot = document.getElementById("thread");
if (slot && !refuseIsland()) {
  createRoot(slot).render(<Island />);
  (window as unknown as { evaChat: unknown }).evaChat = {
    setTurns(next: Turn[]) {
      turns = next;
      rerender?.();
    },
    append(turn: Turn) {
      turns = [...turns, turn];
      rerender?.();
    },
    setText(id: string, text: string) {
      turns = turns.map((turn) => (turn.id === id ? { ...turn, text } : turn));
      rerender?.();
    },
  };
}
