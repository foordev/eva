/**
 * The two controls on the page that a person touches: the composer, and the
 * allow/deny pair on an approval card. Both are shadcn components; the page
 * keeps the transport and the decision route, and this file only renders.
 */
import * as React from "react";
import { createRoot } from "react-dom/client";
import { Button } from "./button";
import { Input } from "./input";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "./card";
import { createCardNotifier, type Permission } from "./notify";
import { refuseIsland } from "./bundle-guard";

export type Approval = {
  id: string;
  tool: string;
  tier: string;
  reason: string;
  input: unknown;
  rule: string;
  job?: string | null;
};

type Sink = {
  onSend: ((text: string) => void) | null;
  /** One decision names the card it answers: several can be open at once. */
  onDecide: ((id: string, decision: "allow" | "deny") => void) | null;
};

const sink: Sink = { onSend: null, onDecide: null };
let cards: Approval[] = [];
let bump: (() => void) | null = null;
const notify = () => bump?.();

function Composer() {
  const [text, setText] = React.useState("");
  const ref = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <form
      className="flex w-full items-center gap-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        const value = text.trim();
        if (!value) return;
        setText("");
        sink.onSend?.(value);
      }}
    >
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 rounded-full bg-[#E7A6B6] shadow-[0_0_8px_#E7A6B6]"
      />
      <Input
        ref={ref}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="say something"
        aria-label="message"
        autoComplete="off"
        spellCheck={false}
        className="h-9 flex-1 border-0 bg-transparent px-0 font-sans text-[13.5px] text-[#F3F4F4] shadow-none placeholder:text-[#5c6180] focus-visible:ring-0"
      />
      <Button
        type="submit"
        variant="secondary"
        size="sm"
        className="h-8 border border-[#853953] bg-[#612D53] px-4 font-mono text-[10px] uppercase tracking-[0.22em] text-[#F3F4F4] hover:border-[#853953] hover:bg-[#853953] hover:text-white"
      >
        send
      </Button>
    </form>
  );
}

/**
 * The cards waiting for a decision. A single step can ask for several tools at
 * once, so this is a list: one card per tool call, each answered on its own, and
 * answering one does not touch the others.
 */
function ApprovalCards() {
  const [, force] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    bump = () => force();
    return () => {
      bump = null;
    };
  }, []);
  if (cards.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {cards.map((card) => (
        <ApprovalCard key={card.id} card={card} />
      ))}
    </div>
  );
}

function ApprovalCard({ card }: { card: Approval }) {
  const [decided, setDecided] = React.useState<null | "allow" | "deny">(null);
  const decide = (decision: "allow" | "deny") => {
    setDecided(decision);
    sink.onDecide?.(card.id, decision);
  };
  return (
    <Card data-card-id={card.id} className="gap-3 border-[#4A3D43] bg-[#232323] py-4 text-[#F3F4F4] ring-0">
      <CardHeader className="px-4">
        <CardTitle className="flex items-center gap-2 font-mono text-[11px] font-normal tracking-[0.08em] text-[#F3F4F4]">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-[#F0C48A]" />
          {card.tool}
          <span className="text-[#C4B8BE]">[{card.tier}]</span>
        </CardTitle>
        <CardDescription className="text-[12.5px] leading-[1.6] text-[#B9ACB2]">
          {card.reason}
        </CardDescription>
      </CardHeader>
      <CardContent className="px-4">
        <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-[#4A3D43] bg-[#1E1E1E] px-3 py-2 font-mono text-[11.5px] leading-[1.55] text-[#EDE8EB]">
          {JSON.stringify(card.input, null, 2)}
        </pre>
        <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.16em] text-[#B9ACB2]">
          {card.rule}
          {card.job ? ` · ${card.job.slice(0, 40)}` : ""}
        </p>
      </CardContent>
      <CardFooter className="justify-end gap-2 px-4">
        <Button
          variant="secondary"
          size="sm"
          disabled={decided !== null}
          onClick={() => decide("deny")}
          className="h-8 border border-[#4A3D43] bg-transparent px-4 font-mono text-[10px] uppercase tracking-[0.18em] text-[#B9ACB2] hover:border-[#6B5A61] hover:text-[#F3F4F4]"
        >
          deny
        </Button>
        <Button
          size="sm"
          disabled={decided !== null}
          onClick={() => decide("allow")}
          className="h-8 border border-[#E7A6B6] bg-[#E7A6B6] px-4 font-mono text-[10px] uppercase tracking-[0.18em] text-[#2C2C2C] hover:border-[#F0BECC] hover:bg-[#F0BECC]"
        >
          allow once
        </Button>
      </CardFooter>
    </Card>
  );
}

/**
 * The doorbell, wired to the browser. The rules live in ./notify.ts and are
 * tested there; this only hands it the real Notification, the real visibility
 * and the real title. A notification can focus the tab and point at a card, and
 * that is all it can do: the decision is still a button on the card.
 */
const doorbell = createCardNotifier({
  permission: (): Permission => {
    if (typeof Notification === "undefined") return "unsupported";
    return Notification.permission as Permission;
  },
  show: ({ title, body, tag, onClick }) => {
    const raised = new Notification(title, { body, tag });
    raised.onclick = () => {
      window.focus();
      onClick();
      raised.close();
    };
  },
  // Either one alone is enough: a visible tab in an unfocused window is not being
  // looked at, and a focused window on a hidden tab is not either.
  isHidden: () => document.visibilityState === "hidden" || !document.hasFocus(),
  setTitle: (title) => {
    document.title = title;
  },
  baseTitle: "eva",
  onOpen: (cardId) => {
    const card = document.querySelector(`[data-card-id="${cardId}"]`);
    card?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  },
});

const composerSlot = document.getElementById("composer");
const cardSlot = document.getElementById("card-slot");
if (!refuseIsland()) {
  if (composerSlot) createRoot(composerSlot).render(<Composer />);
  if (cardSlot) createRoot(cardSlot).render(<ApprovalCards />);

  (window as unknown as { evaNotify: unknown }).evaNotify = {
    sync(cards: Array<{ id: string; tool: string; reason?: string | null }>) {
      return doorbell.sync(cards);
    },
    permission: (): Permission => {
      if (typeof Notification === "undefined") return "unsupported";
      return Notification.permission as Permission;
    },
    /** Asked from a click, never on load. A denied answer is never asked again. */
    async request(): Promise<{ permission: Permission; note: string | null }> {
      if (typeof Notification === "undefined") return { permission: "unsupported", note: doorbell.note("unsupported") };
      if (Notification.permission !== "default") {
        return { permission: Notification.permission as Permission, note: doorbell.note(Notification.permission as Permission) };
      }
      const permission = (await Notification.requestPermission()) as Permission;
      return { permission, note: doorbell.note(permission) };
    },
  };

  (window as unknown as { evaControls: unknown }).evaControls = {
  onSend(fn: (text: string) => void) {
    sink.onSend = fn;
  },
  onDecide(fn: (id: string, decision: "allow" | "deny") => void) {
    sink.onDecide = fn;
  },
  setCards(next: Approval[]) {
    cards = next;
    notify();
  },
};
}
