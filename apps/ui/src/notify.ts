/**
 * The doorbell.
 *
 * An approval card is only useful if it is seen, and the card is on a tab that
 * may be behind three others. This tells the browser to raise a notification
 * when a card arrives, and only then: a notification per state change is noise
 * that gets muted, and a muted channel is the same as no channel.
 *
 * Everything here is injected rather than reached for, so the rules can be
 * tested without a browser, a permission prompt or a visible window: `permission`,
 * `show`, `isHidden`, `setTitle` and `onOpen` are all the caller's. The rules are
 * the point, and they are:
 *
 *  - one notification per card id, so a reconnect or a re-render cannot ring twice;
 *  - nothing at all while the page is visible or focused, because then the card
 *    itself is the notification;
 *  - never a way to decide: the notification's click focuses the tab and points at
 *    the card, and the decision is still made by pressing the card's button;
 *  - a permission that is denied or an API that is missing is said out loud, in a
 *    line on the page, because a silent channel reads as a channel that works.
 */

export type Permission = "granted" | "denied" | "default" | "unsupported";

export type CardLike = { id: string; tool: string; reason?: string | null };

export type NotifierDeps = {
  /** The browser's answer, or "unsupported" when there is no Notification API. */
  permission: () => Permission;
  /** Raise one notification. The caller owns the real Notification object. */
  show: (input: { title: string; body: string; tag: string; onClick: () => void }) => void;
  /** True when the tab is hidden or the window is not focused. */
  isHidden: () => boolean;
  setTitle: (title: string) => void;
  /** The title with no cards open. */
  baseTitle: string;
  /** Where a click should take the eye: the card, in the rail. */
  onOpen: (cardId: string) => void;
};

/** What the page says about a channel it cannot use. Each one ends in a next step. */
const NOTES: Record<Permission, string | null> = {
  granted: null,
  default: "alerts are off. Use enable alerts to be told when a card arrives, or leave the tab pinned: the title carries the count.",
  denied:
    "alerts are blocked for this page. Allow notifications for this site in the browser's settings to be told when a card arrives; the title still carries the count.",
  unsupported:
    "this browser cannot show notifications here, so nothing will pop up. The title carries the count while a card is open.",
};

export type CardNotifier = {
  /**
   * Call with the cards now on screen, whenever they change or the tab's
   * visibility changes. Returns the line the page should show, if any.
   */
  sync: (cards: CardLike[]) => { note: string | null };
  /** The line for a permission, after asking for it. */
  note: (permission: Permission) => string | null;
  /** The ids that have already rung, for a test and for nothing else. */
  rung: () => string[];
};

export function createCardNotifier(deps: NotifierDeps): CardNotifier {
  // Ids, not cards: a reconnect replays a snapshot with the same cards, and a
  // re-render passes the same ids again. Neither may ring a second time.
  const rung = new Set<string>();

  const sync = (cards: CardLike[]): { note: string | null } => {
    // The title is the channel that always works: a pinned tab shows the count
    // whether or not notifications are allowed, and whether or not it is focused.
    deps.setTitle(cards.length > 0 ? `(${cards.length}) ${deps.baseTitle}` : deps.baseTitle);

    const permission = deps.permission();
    if (permission !== "granted") return { note: NOTES[permission] };
    // He is looking at it. The card is the notification.
    if (!deps.isHidden()) return { note: null };

    for (const card of cards) {
      if (rung.has(card.id)) continue;
      rung.add(card.id);
      const reason = card.reason ? `: ${card.reason}` : "";
      deps.show({
        title: "eva needs a decision",
        body: `${card.tool}${reason}`,
        tag: card.id,
        onClick: () => deps.onOpen(card.id),
      });
    }
    return { note: null };
  };

  return { sync, note: (permission) => NOTES[permission], rung: () => [...rung] };
}
