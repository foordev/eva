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
  const runsBox = document.getElementById("runs");

  let seq = 0;
  let state = "offline";
  let card = null;
  let lastSeen = 0;
  let assistantBody = null;
  let voice = { stt: false, tts: false };
  let recorder = null;
  let chunks = [];
  let lastAnswer = "";
  let slowTimer = null;

  const ptt = document.getElementById("ptt");
  const player = document.getElementById("player");
  const note = document.getElementById("bar-note");

  const el = (id) => document.getElementById(id);
  const STATE_NOTE = {
    idle: "runner up, nothing in flight",
    thinking: "a model call is in flight",
    acting: "a tool is running",
    waiting_approval: "a card is waiting for you",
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

  function addMessage(role, text) {
    const wrap = document.createElement("div");
    wrap.className = `msg ${role === "user" ? "me" : ""} ${role === "error" ? "err" : ""}`;
    const who = document.createElement("span");
    who.className = "who";
    who.textContent = role === "user" ? "you" : role === "error" ? "run failed" : "eva";
    const body = document.createElement("span");
    body.className = "body";
    body.textContent = text;
    wrap.append(who, body);
    thread.append(wrap);
    thread.scrollTop = thread.scrollHeight;
    return body;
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

  function renderRuns(runs) {
    runsBox.replaceChildren();
    for (const run of runs || []) {
      const box = document.createElement("div");
      box.className = "card";
      const row = document.createElement("div");
      row.className = "card-row";
      const dot = document.createElement("span");
      dot.className = `dot ${run.status === "ok" ? "ok" : run.status === "error" ? "error" : "running"}`;
      const name = document.createElement("span");
      name.className = "card-name";
      name.textContent = (run.role || "chat") + (run.model ? ` · ${String(run.model).split("/").pop()}` : "");
      row.append(dot, name);
      const meta = document.createElement("span");
      meta.className = "card-meta";
      const when = run.started_at ? new Date(run.started_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
      meta.textContent = `${when} ${run.status || ""}${run.steps ? ` · ${run.steps} steps` : ""}`;
      box.append(row, meta);
      runsBox.append(box);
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
      thread.replaceChildren();
      for (const message of snap.transcript || []) {
        if (message.role === "user" || message.role === "assistant") addMessage(message.role, message.content);
      }
      card = snap.card;
      renderCard();
      renderRuns(snap.runs);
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
      assistantBody = null;
      return;
    }

    if (event.type === "text") {
      if (!assistantBody) assistantBody = addMessage("assistant", "");
      assistantBody.textContent += event.delta;
      thread.scrollTop = thread.scrollHeight;
      return;
    }

    if (event.type === "message-end") {
      assistantBody = null;
      if (event.error) {
        // A failure that only shows for four seconds in a corner is how "nothing
        // came back" happens. The reason goes in the thread, where the answer
        // would have been.
        addMessage("error", event.error);
      } else if (lastAnswer && voice.tts) {
        void speak(lastAnswer);
      }
      return;
    }

    if (event.type === "runs") {
      renderRuns(event.runs);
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
