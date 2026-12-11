/**
 * The page's one dialog, as a shadcn Dialog.
 *
 * apps/ui/app.js asks for it imperatively (`window.evaDialog.show({...})`) and
 * gets a promise back, because the page is not React and the questions it asks
 * are sequential. Everything visual — overlay, focus trap, escape, the panel —
 * comes from the component.
 */
import * as React from "react";
import { createRoot } from "react-dom/client";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./dialog";
import { Button } from "./button";
import { refuseIsland } from "./bundle-guard";

export type Ask = {
  kind?: string;
  title: string;
  text?: string;
  confirm?: boolean;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Called instead of resolving when the confirm button is pressed. */
  onConfirm?: () => void;
  /**
   * A pinned dialog is a live status, not a question: no close button, and
   * escape does not dismiss it. It goes away when the runner says so.
   */
  pinned?: boolean;
};

let current: Ask | null = null;
let answer: ((value: boolean | undefined) => void) | null = null;
let bump: (() => void) | null = null;
const notify = () => bump?.();

function settle(value: boolean | undefined) {
  const done = answer;
  answer = null;
  current = null;
  notify();
  done?.(value);
}

function Host() {
  const [, force] = React.useReducer((n: number) => n + 1, 0);
  React.useEffect(() => {
    bump = () => force();
    return () => {
      bump = null;
    };
  }, []);

  const ask = current;
  return (
    <Dialog
      open={ask !== null}
      onOpenChange={(open) => {
        if (!open && !current?.pinned) settle(false);
      }}
    >
      <DialogContent
        showCloseButton={!ask?.pinned}
        className="max-w-[520px] border-[#4A3D43] bg-[#0b0b13] text-[#F3F4F4]"
      >
        <DialogHeader className="gap-1.5">
          <DialogTitle className="m-0 font-mono text-[10px] font-normal uppercase tracking-[0.24em] text-[#ff6b6b]">
            {ask?.kind ?? ""}
          </DialogTitle>
          <DialogDescription className="m-0 text-[15px] font-normal text-[#F3F4F4]">
            {ask?.title ?? ""}
          </DialogDescription>
        </DialogHeader>
        {ask?.text ? (
          <pre className="m-0 whitespace-pre-wrap break-words rounded-sm border-l-2 border-[#7a2530] bg-[#0f0f18] px-3 py-2.5 font-mono text-[12px] leading-[1.6] text-[#F3F4F4]">
            {ask.text}
          </pre>
        ) : null}
        <div className="mt-1 flex items-center justify-end gap-2">
          {ask?.confirm ? (
            <Button
              variant="secondary"
              size="sm"
              className="h-8 border border-[#6B5560] bg-[#3A3A3A] px-4 font-mono text-[10px] uppercase tracking-[0.18em] text-[#F3F4F4] hover:border-[#7A6270] hover:bg-[#444444] hover:text-[#FFFFFF]"
              onClick={() => settle(false)}
            >
              {ask?.cancelLabel ?? "cancel"}
            </Button>
          ) : null}
          <Button
            size="sm"
            className="h-8 border border-[#7a2530] bg-[#1a0f14] px-4 font-mono text-[10px] uppercase tracking-[0.18em] text-[#ff8f8f] hover:border-[#a13440] hover:bg-[#241318] hover:text-[#ffb3b3]"
            onClick={() => {
              if (current?.onConfirm) {
                const run = current.onConfirm;
                settle(undefined);
                run();
                return;
              }
              settle(ask?.confirm ? true : undefined);
            }}
          >
            {ask?.confirmLabel ?? "close"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

if (!refuseIsland()) {
  const host = document.createElement("div");
  document.body.append(host);
  createRoot(host).render(<Host />);

  (window as unknown as { evaDialog: unknown }).evaDialog = {
  show(ask: Ask): Promise<boolean | undefined> {
    // A second question replaces the first: the page asks one thing at a time.
    if (answer) settle(undefined);
    current = ask;
    notify();
    return new Promise((resolve) => {
      answer = resolve;
    });
  },
  /** Replace the body of the open dialog, for a live countdown. */
  setText(text: string) {
    if (!current) return;
    current = { ...current, text };
    notify();
  },
  /** Close without an answer, for a wait that ended on its own. */
  close() {
    if (current) settle(undefined);
  },
  isOpen() {
    return current !== null;
  },
};
}
