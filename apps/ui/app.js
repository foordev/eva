/**
 * The page. It renders what the runner sends and nothing else: no optimistic
 * states, no cards of its own, no guessing from what it happens to be doing.
 *
 * Silence is not calm: a stream that has said nothing for two seconds is
 * `offline`, never the last state held on screen.
 */
(function () {
  const token = decodeURIComponent(location.hash.slice(1));

  // The transcript, the dialog and the controls are React islands served as
  // separate bundles (apps/ui/dist, built by `bun run build:ui`). If one is
  // missing the page cannot show a conversation, and the worst possible outcome
  // is a calm "no messages yet" over a broken bundle: that reads as an empty
  // chat rather than as a page that failed to load. So say it, in the thread,
  // and keep the rest of the page alive.
  const pageVersion = document.querySelector('meta[name="eva-bundle"]')?.getAttribute("content") ?? null;
  const scriptVersion = window.evaBundleVersion ?? null;
  const missing = ["evaChat", "evaControls", "evaDialog"].filter((name) => !window[name]);
  if (missing.length > 0) {
    const box = document.getElementById("thread");
    if (box) {
      const note = document.createElement("p");
      note.className = "island-missing";
      // Three different failures, three different sentences: a bundle built for
      // another page, a bundle that never loaded, and a page older than its
      // scripts. One message for all three is how a stale bundle stays a mystery.
      if (scriptVersion && pageVersion && scriptVersion !== pageVersion) {
        note.textContent =
          `this page is the ${pageVersion.slice(0, 8)} build and its scripts are the ${scriptVersion.slice(0, 8)} build, ` +
          "so they do not match and the scripts are not running. run `bun run build:ui`, then reload.";
        document.body.dataset.islands = "mismatch";
      } else if (scriptVersion && !pageVersion) {
        note.textContent =
          `these scripts are the ${scriptVersion.slice(0, 8)} build and this page is older than them, ` +
          "so they are not running. pull, run `bun run build:ui`, then reload.";
        document.body.dataset.islands = "mismatch";
      } else {
        note.textContent =
          `this page's scripts did not load (${missing.join(", ")}), so the conversation cannot render. ` +
          "build them with `bun run build:ui`, then reload.";
        document.body.dataset.islands = "missing";
      }
      box.append(note);
    }
  }
  const face = new Face(document.getElementById("face"));
  const thread = document.getElementById("thread");
  const stopButton = document.getElementById("stop");
  const chatsBox = document.getElementById("chats");
  /** The last list the runner sent, so a delete can name the chat it removes. */
  let currentChats = [];

  let seq = 0;
  let state = "offline";
  let cards = [];
  let lastSeen = 0;
  let connected = false;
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
    face.setState(next);
    const note = detail ? `${STATE_NOTE[next] || next} · ${detail}` : STATE_NOTE[next] || next;
    el("state-name").textContent = next.replace("_", " ");
    el("state-note").textContent = note;
    el("bar-text").textContent = next.replace("_", " ");
    // The bar carries the reason the page is not live, and drops it when it is.
    if (next === "offline") el("bar-note").textContent = note;
    else if (el("bar-note").textContent === STATE_NOTE.offline) el("bar-note").textContent = "";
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
  function addNote(text) {
    const id = `turn-${(turnId += 1)}`;
    chat()?.append({ id, role: "note", text });
    return id;
  }

  function addMessage(role, text) {
    const id = `turn-${(turnId += 1)}`;
    chat()?.append({ id, role: role === "user" ? "user" : "assistant", text });
    document.querySelector(".presence").classList.add("compact");
    return id;
  }

  // The inventory lives on its own route, and it takes the session token like
  // the stream does: a link with no token would be a page that cannot be read.
  const inventoryLink = document.getElementById("head-inventory");
  if (inventoryLink) inventoryLink.setAttribute("href", `/inventory?t=${encodeURIComponent(token)}`);

  // The cards are shadcn's Card, mounted by src/controls.tsx. This function only
  // says which cards are on screen; each decision goes back over the same route
  // it always did, with the id and hash the runner minted for that card. One
  // step can ask for several tools, so this is a list and not a single card.
  function renderCards() {
    // The section only exists when there is something to decide: an empty
    // "needs you" is the same lie as a calm orb over a blocked run.
    document.getElementById("needs").hidden = cards.length === 0;
    window.evaControls?.setCards(
      cards.map((card) => ({
        id: card.id,
        tool: card.tool,
        tier: card.tier,
        reason: card.reason,
        input: card.input,
        rule: card.rule,
        job: card.job ?? null,
      })),
    );
  }

  // The doorbell: told about the cards now on screen, and nothing else. It rings
  // once per card, only while the tab is hidden, and it never decides anything.
  function syncNotify() {
    const result = window.evaNotify?.sync(
      cards.map((card) => ({ id: card.id, tool: card.tool, reason: card.reason })),
    );
    const noteEl = document.getElementById("notify-note");
    const box = document.getElementById("notify");
    const enable = document.getElementById("notify-enable");
    const permission = window.evaNotify?.permission() ?? "unsupported";
    if (noteEl) noteEl.textContent = result?.note ?? "";
    if (box) box.hidden = !result?.note && permission !== "default";
    if (enable) enable.hidden = permission !== "default";
  }

  document.addEventListener("visibilitychange", syncNotify);
  window.addEventListener("focus", syncNotify);
  window.addEventListener("blur", syncNotify);

  document.getElementById("notify-enable")?.addEventListener("click", async () => {
    // A real gesture, because the browser requires one and because asking on load
    // is how a person ends up blocking the prompt without reading it.
    const answer = await window.evaNotify?.request();
    const noteEl = document.getElementById("notify-note");
    const box = document.getElementById("notify");
    const enable = document.getElementById("notify-enable");
    if (noteEl) noteEl.textContent = answer?.note ?? "";
    if (box) box.hidden = !answer?.note;
    if (enable) enable.hidden = true;
    syncNotify();
  });

  window.evaControls?.onDecide(async (id, decision) => {
    const card = cards.find((entry) => entry.id === id);
    if (!card) return;
    await fetch("/api/decision", {
      method: "POST",
      headers: { "x-eva-session": token, "content-type": "application/json" },
      body: JSON.stringify({ id: card.id, hash: card.hash, decision }),
    }).catch(() => null);
  });

  // One dialog for the page: an error, a confirmation, or a wait. It is the only
  // place that asks for a decision, and it can only answer yes or no to a
  // question the runner raised. The panel itself is shadcn's Dialog, mounted by
  // apps/ui/src/dialog-island.tsx; the page only says what to ask.
  function showDialog(options) {
    return window.evaDialog?.show(options) ?? Promise.resolve(undefined);
  }

  // A rate limit is a wait, not a failure, so it gets the same dialog with a live
  // countdown and one button that stops the run. It closes itself the moment the
  // runner says something else happened, so it never sits over an answer.
  let waitingTimer = null;
  function closeWaiting() {
    if (waitingTimer === null) return;
    clearInterval(waitingTimer);
    waitingTimer = null;
    window.evaDialog?.close();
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
    void window.evaDialog?.show({
      kind: "waiting on the provider",
      title: "Not stuck, waiting",
      text: line(),
      confirmLabel: "stop the run",
      pinned: true,
      onConfirm: () => {
        closeWaiting();
        void fetch("/api/stop", {
          method: "POST",
          headers: { "x-eva-session": token, "content-type": "application/json" },
          body: "{}",
        }).catch(() => null);
      },
    });
    clearInterval(waitingTimer);
    waitingTimer = setInterval(() => {
      if (Date.now() >= until) {
        window.evaDialog?.setText(`${event.provider} is still limiting. Sending the retry now.`);
        return;
      }
      window.evaDialog?.setText(line());
    }, 500);
  }

  /**
   * The rail is an island now: this only says which chats exist and which one is
   * open. Opening and deleting stay here, because they need the session token and
   * the dialog.
   */
  function renderChats(chats) {
    currentChats = chats || [];
    const rail = window.evaRail;
    if (!rail) return;
    rail.setChats(
      (chats || []).map((chat) => {
        const stamp = chat.last_message_at || chat.created_at;
        return {
          id: chat.id,
          title: (chat.title || "untitled").slice(0, 60),
          when: `${chat.messages} message${chat.messages === 1 ? "" : "s"} · ${
            stamp
              ? new Date(stamp).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
              : ""
          }`,
        };
      }),
      openChatId,
    );
  }

  async function openChat(id) {
    if (id === openChatId) return;
    const response = await fetch("/api/conversations/open", {
      method: "POST",
      headers: { "x-eva-session": token, "content-type": "application/json" },
      body: JSON.stringify({ id }),
    }).catch(() => null);
    if (response && response.status === 409) {
      await showDialog({
        kind: "busy",
        title: "A run is going",
        text: "This chat cannot be opened while a run is writing into another one. Stop the run, then open it.",
      });
    }
  }

  async function deleteChat(id) {
    const chat = chatsBox ? currentChats.find((entry) => entry.id === id) : null;
    const title = (chat && chat.title) || "this chat";
    const yes = await showDialog({
      kind: "delete",
      title: "Delete this chat?",
      text: `${title}\n\nThe messages and the runs in it go. What eva learned as facts stays.`,
      confirm: true,
      confirmLabel: "delete",
    });
    if (!yes) return;
    await fetch("/api/conversations/delete", {
      method: "POST",
      headers: { "x-eva-session": token, "content-type": "application/json" },
      body: JSON.stringify({ id }),
    }).catch(() => null);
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
      cards = snap.cards ?? (snap.card ? [snap.card] : []);
      renderCards();
      syncNotify();
      renderChats(snap.conversations);
      el("t-run").textContent = snap.runId ? snap.runId.slice(0, 14) : "none";
      if (snap.model) {
        el("t-model").textContent = String(snap.model);
        el("head-model").textContent = String(snap.model);
      }
      el("t-override").textContent = snap.override ? "ignored" : "none";
      const overrideNote = el("override-note");
      overrideNote.hidden = !snap.override;
      overrideNote.textContent = snap.override
        ? `the roles override was ignored, so the config's model is answering: ${snap.override}`
        : "";
      // A role with nothing to answer on says why, in the same place the
      // override reason appears. "no model" alone sends people to the wrong file.
      const modelNote = el("model-note");
      if (modelNote) {
        modelNote.hidden = !snap.modelProblem;
        modelNote.textContent = snap.modelProblem ? `this role cannot answer: ${snap.modelProblem}` : "";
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
      if (event.state === "acting") face.pulse();
      return;
    }

    if (event.type === "card") {
      cards = [...cards.filter((entry) => entry.id !== event.card.id), event.card];
      renderCards();
      syncNotify();
      return;
    }

    if (event.type === "card-cleared") {
      cards = cards.filter((entry) => entry.id !== event.id);
      renderCards();
      syncNotify();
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
      // The mouth moves on the text as it arrives, not on a timer: the same
      // characters that fill the transcript are what make the face look like it
      // is saying them.
      face.stream(event.delta.length);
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
      } else if (event.stoppedBy === "steps") {
        // The turn hit its step ceiling with work still on the table. Saying so
        // is the difference between a policy and an agent that died mid-sentence.
        addNote(`stopped at the step ceiling (${event.maxSteps ?? "?"} steps) before it finished`);
      } else if (event.stoppedBy === "budget") {
        addNote("stopped at the budget ceiling before it finished");
      } else if (lastAnswer && voice.tts) {
        void speak(lastAnswer);
      }
      return;
    }

    if (event.type === "note") {
      addNote(event.text);
      return;
    }

    if (event.type === "chats") {
      renderChats(event.chats);
      return;
    }
  }

  function connect() {
    const source = new EventSource(`/events?t=${encodeURIComponent(token)}`);
    source.onopen = () => {
      connected = true;
      el("t-stream").textContent = "live";
    };
    source.onmessage = (message) => {
      try {
        handle(JSON.parse(message.data));
      } catch {
        /* a malformed frame is dropped, not rendered */
      }
    };
    source.onerror = () => {
      el("t-stream").textContent = connected ? "reconnecting" : "no stream";
      if (!connected) reportNoStream();
    };
  }

  /**
   * A page that cannot reach the runner says so. "connecting" held forever over
   * a runner that is not there is the same lie as a calm orb over a blocked run.
   */
  function reportNoStream() {
    if (connected) return;
    el("t-stream").textContent = "no stream";
    el("head-state").textContent = "offline";
    el("bar-text").textContent = "offline";
    el("bar-note").textContent = "the runner is not answering: reload once it is back";
  }

  // If the first frame never arrives, say that rather than waiting forever.
  setTimeout(reportNoStream, 4000);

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

  // The composer and the approval card are React (src/controls.tsx); the page
  // keeps the transport and the decision route, and hands them over here.
  window.evaControls?.onSend((text) => void sendText(text));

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
  // The rail hands back an id; the page does the work.
  window.evaRail?.onOpen((id) => void openChat(id));
  window.evaRail?.onDelete((id) => void deleteChat(id));

  connect();

  // Telemetry that the runner does not need to stream: the clock, and the fact
  // that this page is a page and not a promise.
  setInterval(() => {
    el("t-clock").textContent = new Date().toLocaleTimeString([], { hour12: false });
  }, 1000);
})();
