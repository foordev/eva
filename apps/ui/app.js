/**
 * The page. It renders what the runner sends and nothing else: no optimistic
 * states, no cards of its own, no guessing from what it happens to be doing.
 *
 * Silence is not calm: a stream that has said nothing for two seconds is
 * `offline`, never the last state held on screen.
 */
(function () {
  const token = decodeURIComponent(location.hash.slice(1));
  const orb = new Orb(document.getElementById("orb"));
  const thread = document.getElementById("thread");
  const input = document.getElementById("input");
  const form = document.getElementById("composer");
  const stopButton = document.getElementById("stop");
  const cardSlot = document.getElementById("card-slot");
  const chatsBox = document.getElementById("chats");
  const dialog = document.getElementById("dialog");

  let seq = 0;
  let state = "offline";
  let card = null;
  let lastSeen = 0;
  let streaming = null;
  let voice = { stt: false, tts: false };
  let recorder = null;
  let chunks = [];
  let lastAnswer = "";
  let slowTimer = null;

  const ptt = document.getElementById("ptt");
  const player = document.getElementById("player");
  const note = document.getElementById("bar-note");

  const el = (id) => document.getElementById(id);
  let openChatId = null;
  let shownError = null;
  const STATE_NOTE = {
    idle: "runner up, nothing in flight",
    thinking: "a model call is in flight",
    acting: "a tool is running",
    waiting_approval: "a card is waiting for you",
    waiting: "waiting on the provider",
    speaking: "speaking",
    listening: "microphone open",
    error: "the last run failed",
    offline: "no stream from the runner",
  };

  function applyState(next, detail) {
    state = next;
    document.body.dataset.state = next;
    orb.setState(next);
    const note = detail ? `${STATE_NOTE[next] || next} · ${detail}` : STATE_NOTE[next] || next;
    el("state-name").textContent = next.replace("_", " ");
    el("state-note").textContent = note;
    el("bar-text").textContent = next.replace("_", " ");
    el("head-state").textContent = next.replace("_", " ");
    el("t-state").textContent = next.replace("_", " ");
    el("bar-dot").className = `dot ${next === "waiting_approval" ? "" : next === "error" ? "error" : next === "idle" ? "" : "running"}`;
    stopButton.disabled = next === "idle" || next === "offline";
  }

  // The transcript itself is React: apps/ui/src/thread.tsx mounts the shadcn
  // Message Scroller into #thread and exposes these three calls. The page keeps
  // the stream and the chrome; the components keep the list and the scrolling.
  const chat = () => window.evaChat;
  let turnId = 0;
  function addMessage(role, text) {
    const id = `turn-${(turnId += 1)}`;
    chat()?.append({ id, role: role === "user" ? "user" : "assistant", text });
    document.querySelector(".presence").classList.add("compact");
    return id;
  }

  function renderCard() {
    cardSlot.replaceChildren();
    // The section only exists when there is something to decide: an empty
    // "needs you" is the same lie as a calm orb over a blocked run.
    document.getElementById("needs").hidden = !card;
    if (!card) return;
    const box = document.createElement("div");
    box.className = "card ask";
    const row = document.createElement("div");
    row.className = "card-row";
    const dot = document.createElement("span");
    dot.className = "dot";
    dot.style.background = "var(--amber)";
    const name = document.createElement("span");
    name.className = "card-name";
    name.textContent = card.tool;
    const tier = document.createElement("span");
    tier.className = "card-meta";
    tier.textContent = `[${card.tier}]`;
    row.append(dot, name, tier);

    const why = document.createElement("p");
    why.className = "card-why";
    why.textContent = card.reason;

    const inputBox = document.createElement("pre");
    inputBox.className = "card-input";
    inputBox.textContent = JSON.stringify(card.input, null, 2);

    const meta = document.createElement("span");
    meta.className = "card-meta";
    meta.textContent = `${card.rule}${card.job ? ` · ${card.job.slice(0, 40)}` : ""}`;

    const actions = document.createElement("div");
    actions.className = "card-actions";
    const deny = document.createElement("button");
    deny.type = "button";
    deny.textContent = "deny";
    const allow = document.createElement("button");
    allow.type = "button";
    allow.className = "allow";
    allow.textContent = "allow once";
    const decide = async (decision) => {
      allow.disabled = true;
      deny.disabled = true;
      const response = await fetch("/api/decision", {
        method: "POST",
        headers: { "x-eva-session": token, "content-type": "application/json" },
        body: JSON.stringify({ id: card.id, hash: card.hash, decision }),
      }).catch(() => null);
      if (!response || !response.ok) {
        deny.disabled = false;
        allow.disabled = false;
      }
    };
    deny.addEventListener("click", () => decide("deny"));
    allow.addEventListener("click", () => decide("allow"));
    actions.append(deny, allow);

    box.append(row, why, inputBox, meta, actions);
    cardSlot.append(box);
    deny.focus();
  }

  // One dialog for the page: an error, or a confirmation. It is the only place
  // that asks for a decision, and it can only answer yes or no to a question the
  // runner raised.
  function showDialog(options) {
    document.getElementById("dialog-kind").textContent = options.kind || "";
    document.getElementById("dialog-title").textContent = options.title;
    document.getElementById("dialog-text").textContent = options.text || "";
    const cancel = document.getElementById("dialog-cancel");
    const confirm = document.getElementById("dialog-confirm");
    cancel.hidden = !options.confirm;
    cancel.textContent = options.cancelLabel || "cancel";
    confirm.textContent = options.confirmLabel || "close";
    return new Promise((resolve) => {
      const done = (value) => {
        dialog.close();
        resolve(value);
      };
      cancel.onclick = () => done(false);
      confirm.onclick = () => done(options.confirm ? true : undefined);
      dialog.oncancel = (event) => {
        event.preventDefault();
        done(false);
      };
      dialog.showModal();
      (options.confirm ? cancel : confirm).focus();
    });
  }

  // A rate limit is a wait, not a failure, so it gets a dialog with a live
  // countdown and one button that stops the run. It closes itself the moment
  // the runner says something else happened, so it never sits over an answer.
  let waitingTimer = null;
  function closeWaiting() {
    if (waitingTimer === null) return;
    clearInterval(waitingTimer);
    waitingTimer = null;
    if (dialog.open) dialog.close();
  }

  function showWaiting(event) {
    const asked = Math.round(event.askedMs / 1000);
    const wait = Math.round(event.waitMs / 1000);
    const until = Date.now() + event.waitMs;
    const line = () => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      const capped = event.capped ? ` (capped from ${asked}s)` : "";
      return `${event.provider} is rate limiting. eva waits ${wait}s${capped}, then tries again: attempt ${event.attempt + 1} of ${event.attempts}. ${left}s left.`;
    };
    document.getElementById("dialog-kind").textContent = "waiting on the provider";
    document.getElementById("dialog-title").textContent = "Not stuck, waiting";
    const text = document.getElementById("dialog-text");
    text.textContent = line();
    const cancel = document.getElementById("dialog-cancel");
    const confirm = document.getElementById("dialog-confirm");
    cancel.hidden = true;
    confirm.textContent = "stop the run";
    confirm.onclick = () => {
      closeWaiting();
      void fetch("/api/stop", {
        method: "POST",
        headers: { "x-eva-session": token, "content-type": "application/json" },
        body: "{}",
      }).catch(() => null);
    };
    dialog.oncancel = (e) => e.preventDefault();
    if (!dialog.open) dialog.showModal();
    clearInterval(waitingTimer);
    waitingTimer = setInterval(() => {
      if (Date.now() >= until) {
        text.textContent = `${event.provider} is still limiting. Sending the retry now.`;
        return;
      }
      text.textContent = line();
    }, 500);
  }

  function renderChats(chats) {
    chatsBox.replaceChildren();
    for (const chat of chats || []) {
      const box = document.createElement("div");
      box.className = "card chat";
      const title = document.createElement("div");
      title.className = "card-title";
      title.textContent = (chat.title || "untitled").slice(0, 60);
      const when = document.createElement("div");
      when.className = "card-when";
      const stamp = chat.last_message_at || chat.created_at;
      when.textContent = `${chat.messages} message${chat.messages === 1 ? "" : "s"} · ${stamp ? new Date(stamp).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : ""}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "remove";
      remove.title = "delete this chat";
      remove.setAttribute("aria-label", `delete ${title.textContent}`);
      remove.textContent = "×";
      remove.addEventListener("click", async () => {
        const yes = await showDialog({
          kind: "delete",
          title: "Delete this chat?",
          text: `${title.textContent}\n\nThe messages and the runs in it go. What eva learned as facts stays.`,
          confirm: true,
          confirmLabel: "delete",
        });
        if (!yes) return;
        await fetch("/api/conversations/delete", {
          method: "POST",
          headers: { "x-eva-session": token, "content-type": "application/json" },
          body: JSON.stringify({ id: chat.id }),
        }).catch(() => null);
      });
      box.classList.toggle("active", chat.id === openChatId);
      box.tabIndex = 0;
      box.setAttribute("role", "button");
      box.setAttribute("aria-label", `open ${title.textContent}`);
      const open = async () => {
        if (chat.id === openChatId) return;
        const response = await fetch("/api/conversations/open", {
          method: "POST",
          headers: { "x-eva-session": token, "content-type": "application/json" },
          body: JSON.stringify({ id: chat.id }),
        }).catch(() => null);
        if (response && response.status === 409) {
          await showDialog({
            kind: "busy",
            title: "A run is going",
            text: "This chat cannot be opened while a run is writing into another one. Stop the run, then open it.",
          });
        }
      };
      box.addEventListener("click", open);
      box.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          void open();
        }
      });
      // The delete button sits inside the card, so it must not also open it.
      remove.addEventListener("click", (event) => event.stopPropagation());
      box.append(remove, title, when);
      chatsBox.append(box);
    }
  }

  function handle(event) {
    lastSeen = performance.now();
    if (event.type === "snapshot") {
      const snap = event.snapshot;
      seq = snap.seq;
      el("t-seq").textContent = String(seq);
      el("t-stream").textContent = "live";
      applyState(snap.state);
      const turns = (snap.transcript || [])
        .filter((message) => message.role === "user" || message.role === "assistant")
        .map((message, index) => ({
          id: `saved-${index}`,
          role: message.role === "user" ? "user" : "assistant",
          text: message.content,
        }));
      chat()?.setTurns(turns);
      document.querySelector(".presence").classList.toggle("compact", turns.length > 0);
      openChatId = snap.openId || null;
      if (snap.error && snap.error !== shownError) {
        shownError = snap.error;
        void showDialog({
          kind: "run failed",
          title: "The run stopped before it answered",
          text: snap.error,
        });
      }
      if (snap.waiting) {
        showWaiting({ ...snap.waiting, waitMs: snap.waiting.remainingMs });
      } else {
        closeWaiting();
      }
      card = snap.card;
      renderCard();
      renderChats(snap.conversations);
      el("t-run").textContent = snap.runId ? snap.runId.slice(0, 14) : "none";
      if (snap.model) {
        el("t-model").textContent = String(snap.model);
        el("head-model").textContent = String(snap.model);
      }
      if (snap.voice) {
        voice = snap.voice;
        // The control exists only when a recogniser does. A button that cannot
        // open a microphone is a lie about the microphone.
        ptt.hidden = !voice.stt;
      }
      const lastAssistant = (snap.transcript || []).filter((m) => m.role === "assistant").at(-1);
      if (lastAssistant) lastAnswer = lastAssistant.content;
      if (typeof snap.facts === "number") el("t-facts").textContent = String(snap.facts);
      if (typeof snap.wakes === "number") el("t-wakes").textContent = String(snap.wakes);
      return;
    }

    if (event.type === "waiting") showWaiting(event);
    if (event.type === "state" || event.type === "message-end" || event.type === "text") closeWaiting();
    if (event.type === "state" && event.seq > seq) {
      seq = event.seq;
      el("t-seq").textContent = String(seq);
      applyState(event.state, event.detail);
      if (event.runId) el("t-run").textContent = String(event.runId).slice(0, 14);
      if (event.state === "acting") orb.pulse();
      return;
    }

    if (event.type === "card") {
      card = event.card;
      renderCard();
      return;
    }

    if (event.type === "card-cleared") {
      card = null;
      renderCard();
      return;
    }

    if (event.type === "message") {
      addMessage(event.role, event.text);
      // A user turn is complete; the reply is a turn of its own, created by the
      // first delta, so text is never appended to the question.
      streaming = null;
      return;
    }

    if (event.type === "text") {
      if (!streaming) streaming = { id: addMessage("assistant", ""), text: "" };
      streaming.text += event.delta;
      chat()?.setText(streaming.id, streaming.text);
      return;
    }

    if (event.type === "message-end") {
      streaming = null;
      if (event.error) {
        // A failure gets a dialog, not a line in the transcript: it is not part
        // of the conversation, and it must be impossible to scroll past.
        void showDialog({
          kind: "run failed",
          title: "The run stopped before it answered",
          text: event.error,
          confirmLabel: "dismiss",
        });
      } else if (lastAnswer && voice.tts) {
        void speak(lastAnswer);
      }
      return;
    }

    if (event.type === "chats") {
      renderChats(event.chats);
      return;
    }
  }

  function connect() {
    const source = new EventSource(`/events?t=${encodeURIComponent(token)}`);
    source.onmessage = (message) => {
      try {
        handle(JSON.parse(message.data));
      } catch {
        /* a malformed frame is dropped, not rendered */
      }
    };
    source.onerror = () => {
      el("t-stream").textContent = "reconnecting";
    };
  }

  // The watchdog: a stream that has gone quiet is offline, whatever it last said.
  setInterval(() => {
    if (state === "offline") return;
    if (performance.now() - lastSeen > 2000) applyState("offline");
  }, 500);

  async function speak(text) {
    const response = await fetch("/api/speak", {
      method: "POST",
      headers: { "x-eva-session": token, "content-type": "application/json" },
      body: JSON.stringify({ text }),
    }).catch(() => null);
    if (!response || !response.ok) return;
    const { url } = await response.json();
    player.src = `${url}?t=${encodeURIComponent(token)}`;
    player.play().catch(() => {
      /* a browser that refuses to play is a text-only answer, not an error */
    });
  }

  // The runner decides what the states mean; the page only reports the facts it
  // owns, which are that the microphone is open and that sound is playing.
  const report = (path, body) =>
    fetch(path, {
      method: "POST",
      headers: { "x-eva-session": token, "content-type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => null);

  player.addEventListener("playing", () => report("/api/playback", { playing: true }));
  player.addEventListener("ended", () => report("/api/playback", { playing: false }));
  player.addEventListener("error", () => report("/api/playback", { playing: false }));

  async function startTalking() {
    if (!voice.stt || recorder) return;
    // Barge-in: the same gesture that opens the mic stops whatever is speaking.
    if (!player.paused) {
      player.pause();
      player.currentTime = 0;
      report("/api/playback", { playing: false });
    }
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      note.textContent = "no microphone: text still works";
      voice.stt = false;
      ptt.hidden = true;
      return;
    }
    if (typeof MediaRecorder === "undefined") {
      note.textContent = "this browser cannot record: text still works";
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    chunks = [];
    recorder = new MediaRecorder(stream);
    recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size > 0) chunks.push(event.data);
    });
    recorder.start();
    ptt.dataset.open = "true";
    note.textContent = "";
    await report("/api/listening", { open: true });
  }

  async function stopTalking() {
    if (!recorder) return;
    const active = recorder;
    recorder = null;
    ptt.dataset.open = "false";
    const stopped = new Promise((resolve) => active.addEventListener("stop", resolve, { once: true }));
    active.stop();
    active.stream.getTracks().forEach((track) => track.stop());
    await stopped;
    await report("/api/listening", { open: false });
    const blob = new Blob(chunks, { type: active.mimeType || "audio/webm" });
    if (blob.size === 0) return;
    slowTimer = setTimeout(() => {
      note.textContent = "still transcribing";
    }, 4000);
    const response = await fetch("/api/voice", {
      method: "POST",
      headers: { "x-eva-session": token, "content-type": blob.type },
      body: blob,
    }).catch(() => null);
    clearTimeout(slowTimer);
    note.textContent = "";
    if (!response || !response.ok) {
      note.textContent = "the recogniser did not answer";
      return;
    }
    const { text } = await response.json();
    if (!text) {
      // One line, and nothing goes to the model.
      note.textContent = "didn't catch that";
      setTimeout(() => {
        if (note.textContent === "didn't catch that") note.textContent = "";
      }, 2500);
      return;
    }
    await sendText(text);
  }

  ptt.addEventListener("pointerdown", (event) => {
    event.preventDefault();
    ptt.setPointerCapture(event.pointerId);
    void startTalking();
  });
  ptt.addEventListener("pointerup", (event) => {
    event.preventDefault();
    void stopTalking();
  });
  ptt.addEventListener("pointercancel", () => void stopTalking());

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    await sendText(text);
  });

  async function sendText(text) {
    lastAnswer = "";
    const response = await fetch("/api/message", {
      method: "POST",
      headers: { "x-eva-session": token, "content-type": "application/json" },
      body: JSON.stringify({ text }),
    }).catch(() => null);
    if (!response || !response.ok) addMessage("assistant", "the runner did not take that message");
  }

  stopButton.addEventListener("click", async () => {
    await fetch("/api/stop", {
      method: "POST",
      headers: { "x-eva-session": token, "content-type": "application/json" },
      body: "{}",
    }).catch(() => null);
  });

  applyState("offline");
  connect();
  input.focus();

  // Telemetry that the runner does not need to stream: the clock, and the fact
  // that this page is a page and not a promise.
  setInterval(() => {
    el("t-clock").textContent = new Date().toLocaleTimeString([], { hour12: false });
  }, 1000);
})();
