import { describe, expect, test } from "bun:test";
import { createCardNotifier, type Permission } from "../src/notify";

/**
 * The doorbell, without a browser. Every rule the page relies on is a rule here,
 * and each one is checked against fakes rather than a permission prompt: a test
 * that needs a real prompt can only run once, on one machine, by hand.
 */
const harness = (options: { permission?: Permission; hidden?: boolean } = {}) => {
  const shown: Array<{ title: string; body: string; tag: string; click: () => void }> = [];
  const titles: string[] = [];
  const opened: string[] = [];
  let permission = options.permission ?? "granted";
  let hidden = options.hidden ?? true;
  const notifier = createCardNotifier({
    permission: () => permission,
    show: ({ title, body, tag, onClick }) => shown.push({ title, body, tag, click: onClick }),
    isHidden: () => hidden,
    setTitle: (title) => titles.push(title),
    baseTitle: "eva",
    onOpen: (id) => opened.push(id),
  });
  return {
    notifier,
    shown,
    titles,
    opened,
    setPermission: (next: Permission) => {
      permission = next;
    },
    setHidden: (next: boolean) => {
      hidden = next;
    },
  };
};

const card = (id: string, tool = "shell.exec") => ({ id, tool, reason: "outside the workspace" });

describe("the card notifier", () => {
  test("rings once per card, even when the same snapshot arrives again", () => {
    const h = harness();
    h.notifier.sync([card("card_1")]);
    h.notifier.sync([card("card_1")]);
    h.notifier.sync([card("card_1"), card("card_2")]);
    expect(h.shown.map((entry) => entry.tag)).toEqual(["card_1", "card_2"]);
    expect(h.notifier.rung()).toEqual(["card_1", "card_2"]);
  });

  test("says nothing while the page is being looked at", () => {
    const h = harness({ hidden: false });
    expect(h.notifier.sync([card("card_1")]).note).toBeNull();
    expect(h.shown).toHaveLength(0);
    // Looking away later is when it becomes worth telling him.
    h.setHidden(true);
    h.notifier.sync([card("card_1")]);
    expect(h.shown).toHaveLength(1);
  });

  test("the title carries the count while a card is open, allowed or not", () => {
    const h = harness({ permission: "denied" });
    h.notifier.sync([card("card_1"), card("card_2")]);
    h.notifier.sync([]);
    expect(h.titles).toEqual(["(2) eva", "eva"]);
  });

  test("a denied or missing channel is said out loud, with what to do", () => {
    const denied = harness({ permission: "denied" }).notifier.sync([card("card_1")]);
    expect(denied.note).toContain("blocked");
    expect(denied.note).toContain("settings");
    const missing = harness({ permission: "unsupported" }).notifier.sync([card("card_1")]);
    expect(missing.note).toContain("cannot show notifications");
    // Nothing rang, and nothing pretended to.
    const h = harness({ permission: "denied" });
    h.notifier.sync([card("card_1")]);
    expect(h.shown).toHaveLength(0);
  });

  test("a click points at the card and decides nothing", () => {
    const h = harness();
    h.notifier.sync([card("card_7")]);
    h.shown[0]!.click();
    expect(h.opened).toEqual(["card_7"]);
    // The notification carries no decision, and the notifier has no way to make one.
    expect(Object.keys(h.notifier).sort()).toEqual(["note", "rung", "sync"]);
  });

  test("one notification per card survives a reconnect replaying the snapshot", () => {
    const h = harness();
    h.notifier.sync([card("card_1"), card("card_2")]);
    // A reconnect re-sends everything, then the card is answered and another comes.
    h.notifier.sync([card("card_1"), card("card_2")]);
    h.notifier.sync([card("card_2")]);
    h.notifier.sync([card("card_2"), card("card_3")]);
    expect(h.shown.map((entry) => entry.tag)).toEqual(["card_1", "card_2", "card_3"]);
  });
});
