/**
 * The face. The presence, drawn as geometry rather than as a cartoon: one
 * hairline head, two solid eyes that blink and look, and a mouth of bars that
 * moves when words arrive.
 *
 * It is a state display, not an animation that guesses: every state comes from
 * the runner, and the page renders the last one it was told. What makes it read
 * as alive is not motion for its own sake but three small things that are never
 * quite periodic: the eyes blink on an interval between three and seven
 * seconds, they follow the pointer, and the bars move with the text as it
 * arrives. A metronome reads as a loading spinner, which is why none of the
 * three is a fixed loop.
 *
 * Nothing here implies the microphone is open or that the face can approve
 * anything: it shows a state and nothing else, and the approval card stays in
 * the rail where the literal command is readable.
 *
 * Everything is SVG and CSS. No canvas, no shader, no dependency: the whole
 * frame is a dozen attribute writes on a 90px element, which is what lets it sit
 * on a laptop's battery without a fan.
 */
(function () {
  const NS = "http://www.w3.org/2000/svg";
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

  // One coordinate space for the whole face (120 x 120), so it scales to any box
  // without measuring anything. At 90px on screen one unit is 0.75px, so the
  // 1.2-unit head stroke lands just under a pixel: a hairline, not a border.
  const VIEW = 120;
  const HEAD = { x: 24, y: 14, w: 72, h: 92, rx: 20 };
  const EYE_Y = 48;
  const EYE_X = [46, 74];
  // Narrow capsules rather than round eyes: at this size a round eye with a
  // round pupil is a cartoon, and a lens is not.
  const EYE = { w: 12, h: 14, rx: 6 };
  /** The pupil is a filled square: the one solid mark inside the outline. */
  const PUPIL = 3;
  const MOUTH_Y = 86;
  const BAR = { w: 2.4, gap: 3.6, count: 6 };
  /** How far the eyes travel, in units. 8 units is 6px at 90px: the small range
   * that reads as attention rather than as a wobble. */
  const GAZE = 8;

  let instances = 0;

  const el = (name, attrs) => {
    const node = document.createElementNS(NS, name);
    for (const key of Object.keys(attrs)) node.setAttribute(key, String(attrs[key]));
    return node;
  };

  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

  class Face {
    constructor(root) {
      this.root = root;
      this.id = `face-${(instances += 1)}`;
      this.state = "idle";
      this.level = 0;
      this.pulseAt = -1e9;
      // gaze is the eased position; pointer is where the cursor last was.
      this.gaze = { x: 0, y: 0 };
      this.pointer = { x: 0, y: 0, at: -1e9 };
      this.blinkAt = -1e9;
      this.nextBlink = 0;
      /** Characters that have arrived, decaying: the mouth's energy. */
      this.speech = 0;
      /** Advances with the text, never with the clock alone. */
      this.phase = 0;
      this.last = performance.now();
      this.build();
      this.bind();
      this.nextBlink = this.last + 3000 + Math.random() * 4000;
      this.root.dataset.state = this.state;
      this.draw(this.last, 0);
      this.frame = this.frame.bind(this);
      requestAnimationFrame(this.frame);
    }

    build() {
      // The glow is the component's own, so an instance is one element plus its
      // light: the preview and the page cannot drift apart on it.
      const glow = document.createElement("div");
      glow.className = "face-glow";
      this.root.append(glow);
      const svg = el("svg", { viewBox: `0 0 ${VIEW} ${VIEW}`, "aria-hidden": "true" });

      // The scanline is clipped to the head, so it sweeps inside the instrument
      // rather than across the page.
      const defs = el("defs", {});
      const clip = el("clipPath", { id: `${this.id}-clip` });
      clip.append(el("rect", { x: HEAD.x, y: HEAD.y, width: HEAD.w, height: HEAD.h, rx: HEAD.rx }));
      const sweep = el("linearGradient", { id: `${this.id}-sweep`, x1: "0", y1: "0", x2: "0", y2: "1" });
      sweep.append(
        el("stop", { offset: "0", "stop-color": "var(--face-ink)", "stop-opacity": "0" }),
        el("stop", { offset: "0.5", "stop-color": "var(--face-ink)", "stop-opacity": "0.55" }),
        el("stop", { offset: "1", "stop-color": "var(--face-ink)", "stop-opacity": "0" }),
      );
      defs.append(clip, sweep);
      svg.append(defs);

      this.head = el("rect", {
        class: "face-head",
        x: HEAD.x,
        y: HEAD.y,
        width: HEAD.w,
        height: HEAD.h,
        rx: HEAD.rx,
      });
      // The bezel: one more hairline inside the outline. Two strokes are most of
      // what makes a shape read as an instrument rather than as an icon.
      this.bezel = el("rect", {
        class: "face-bezel",
        x: HEAD.x + 5,
        y: HEAD.y + 5,
        width: HEAD.w - 10,
        height: HEAD.h - 10,
        rx: HEAD.rx - 5,
      });
      svg.append(this.head, this.bezel);

      // Corner ticks, outside the head. In `acting` they light in sequence.
      this.ticks = [];
      const corners = [
        { x: HEAD.x, y: HEAD.y, dx: -1, dy: -1 },
        { x: HEAD.x + HEAD.w, y: HEAD.y, dx: 1, dy: -1 },
        { x: HEAD.x, y: HEAD.y + HEAD.h, dx: -1, dy: 1 },
        { x: HEAD.x + HEAD.w, y: HEAD.y + HEAD.h, dx: 1, dy: 1 },
      ];
      for (const corner of corners) {
        const group = el("g", { class: "face-tick" });
        group.append(
          el("line", {
            x1: corner.x + corner.dx * 3,
            y1: corner.y,
            x2: corner.x + corner.dx * 9,
            y2: corner.y,
          }),
          el("line", {
            x1: corner.x,
            y1: corner.y + corner.dy * 3,
            x2: corner.x,
            y2: corner.y + corner.dy * 9,
          }),
        );
        svg.append(group);
        this.ticks.push(group);
      }

      this.scan = el("g", { class: "face-scan", "clip-path": `url(#${this.id}-clip)` });
      this.scanBand = el("rect", {
        x: HEAD.x,
        y: HEAD.y,
        width: HEAD.w,
        height: 8,
        fill: `url(#${this.id}-sweep)`,
      });
      this.scanLine = el("rect", { x: HEAD.x, y: HEAD.y + 3.6, width: HEAD.w, height: 0.7 });
      this.scan.append(this.scanBand, this.scanLine);
      // Under the head, so the light passes inside the instrument and the
      // outline stays a crisp hairline where it crosses.
      svg.insertBefore(this.scan, this.head);

      this.eyes = [];
      this.pupils = [];
      for (const cx of EYE_X) {
        const group = el("g", { class: "face-eye-group" });
        // The eye is a hairline outline with nothing filled in it, and the
        // pupil is the only solid thing inside. A filled eye with a dark hole
        // in it is the cartoon eyeball idiom whatever shape the hole is; a
        // stroke for the eye and a fill for the pupil is how the rest of this
        // drawing works, and it reads as a sensor rather than as a face.
        const eye = el("rect", {
          class: "face-eye",
          x: cx - EYE.w / 2,
          y: EYE_Y - EYE.h / 2,
          width: EYE.w,
          height: EYE.h,
          rx: EYE.rx,
        });
        // A small rounded square rather than a dot: a dot reads as a pupil, a
        // square core reads as an aperture, which is the difference between an
        // instrument and a toy.
        const pupil = el("rect", {
          class: "face-pupil",
          x: cx - PUPIL / 2,
          y: EYE_Y - PUPIL / 2,
          width: PUPIL,
          height: PUPIL,
          rx: 0.6,
        });
        group.append(eye, pupil);
        svg.append(group);
        this.eyes.push(group);
        this.pupils.push(pupil);
      }

      this.bars = [];
      const span = BAR.count * BAR.w + (BAR.count - 1) * BAR.gap;
      const start = VIEW / 2 - span / 2;
      for (let index = 0; index < BAR.count; index += 1) {
        const bar = el("rect", {
          class: "face-bar",
          x: start + index * (BAR.w + BAR.gap),
          y: MOUTH_Y - 1.5,
          width: BAR.w,
          height: 3,
          rx: BAR.w / 2,
        });
        svg.append(bar);
        this.bars.push(bar);
      }

      this.root.append(svg);
      this.svg = svg;
    }

    bind() {
      this.onMove = (event) => {
        const box = this.root.getBoundingClientRect();
        if (!box.width) return;
        // 240px from the centre is full deflection: a small range that still
        // reads as attention across a laptop screen.
        this.pointer.x = clamp((event.clientX - (box.left + box.width / 2)) / 240, -1, 1);
        this.pointer.y = clamp((event.clientY - (box.top + box.height / 2)) / 240, -1, 1);
        this.pointer.at = performance.now();
      };
      window.addEventListener("pointermove", this.onMove, { passive: true });
    }

    destroy() {
      window.removeEventListener("pointermove", this.onMove);
    }

    setState(state) {
      if (state === this.state) return;
      this.state = state;
      this.root.dataset.state = state;
      // A state the face has no look for is a bug in the page, not a state:
      // say so in the markup rather than drawing the previous face.
      if (!Face.STATES.includes(state)) this.root.dataset.unknown = state;
      else delete this.root.dataset.unknown;
      if (reduced.matches) this.draw(performance.now(), 0);
    }

    /** A tool event: one brightening of the head, so `acting` has a beat. */
    pulse() {
      this.pulseAt = performance.now();
    }

    /** The mic level, when there is a microphone. The page has none today. */
    setLevel(level) {
      this.level = clamp(level, 0, 1);
    }

    /** Characters arrived: the mouth moves on the text, not on a timer. */
    stream(count) {
      const chars = Math.max(0, Number(count) || 0);
      this.speech = Math.min(1.4, this.speech + chars / 26);
      this.phase += chars * 0.24;
    }

    frame(now) {
      const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
      this.last = now;
      this.draw(now, dt);
      requestAnimationFrame(this.frame);
    }

    draw(now, dt) {
      const still = reduced.matches;
      const t = now / 1000;
      const state = this.state;

      // The gaze. Locked forward when the face is asking or dark; following the
      // pointer when it is working; a slow wander when it is idle and nobody has
      // moved the cursor for a while, which is what keeps it from looking dead.
      let tx = 0;
      let ty = 0;
      if (state === "waiting_approval" || state === "error" || state === "offline") {
        tx = 0;
        ty = 0;
      } else if (state === "waiting") {
        tx = 0.5;
        ty = -1;
      } else if (now - this.pointer.at < 4000) {
        tx = this.pointer.x;
        ty = this.pointer.y;
      } else if (state === "idle" || state === "speaking" || state === "acting") {
        tx = Math.sin(t * 0.37) * 0.5;
        ty = Math.sin(t * 0.23) * 0.32;
      }
      const ease = still ? 1 : 1 - Math.exp(-dt / 0.16);
      this.gaze.x += (tx * GAZE - this.gaze.x) * ease;
      this.gaze.y += (ty * GAZE - this.gaze.y) * ease;

      // The blink: a 120ms close, on an interval that is never the same twice.
      let blink = 1;
      if (!still) {
        if (now >= this.nextBlink) {
          this.blinkAt = now;
          this.nextBlink = now + 3000 + Math.random() * 4000;
        }
        const since = now - this.blinkAt;
        if (since >= 0 && since < 120) {
          const p = since / 120;
          blink = p < 0.5 ? 1 - (p / 0.5) * 0.94 : 0.06 + ((p - 0.5) / 0.5) * 0.94;
        }
      }

      // Per-state shape. The head is the same instrument in every state; what
      // changes is what it is doing with its eyes and its glow.
      const narrow = state === "thinking" ? 0.55 : state === "error" ? 0.42 : state === "waiting" ? 0.85 : 1;
      const widen = state === "listening" ? 1.15 : 1;
      const open = still ? 1 : blink;
      const eyeScale = open * narrow * widen;
      const eyeShift = state === "error" ? 1.5 : 0;

      // The pupil is what should be seen moving, so it carries most of the
      // travel and the eye carries the rest; the pupil is clamped to stay inside
      // the outline rather than sliding out of it.
      const inside = EYE.w / 2 - PUPIL / 2 - 1;
      const eyeX = this.gaze.x * 0.45;
      const eyeY = this.gaze.y * 0.45 + eyeShift;
      const pupilX = clamp(this.gaze.x * 0.55, -inside, inside);
      const pupilY = clamp(this.gaze.y * 0.55, -inside, inside);

      for (let index = 0; index < this.eyes.length; index += 1) {
        const cx = EYE_X[index];
        this.eyes[index].setAttribute(
          "transform",
          `translate(${eyeX.toFixed(2)} ${eyeY.toFixed(2)}) translate(0 ${EYE_Y}) scale(1 ${eyeScale.toFixed(3)}) translate(0 ${-EYE_Y})`,
        );
        this.pupils[index].setAttribute("x", (cx - PUPIL / 2 + pupilX).toFixed(2));
        this.pupils[index].setAttribute("y", (EYE_Y - PUPIL / 2 + pupilY).toFixed(2));
      }

      // The mouth. Its energy is the text that has arrived and not yet decayed,
      // and its phase comes from the characters themselves, so a paused stream
      // settles the bars instead of leaving them waving at nothing.
      if (!still) this.speech *= Math.exp(-dt / 0.5);
      const speaking = state === "speaking";
      const energy = clamp(Math.max(this.speech, speaking ? 0.3 + this.level * 0.5 : 0), 0, 1.3);
      if (!still) this.phase += dt * (speaking ? 5 : 0);
      for (let index = 0; index < this.bars.length; index += 1) {
        const wave = 0.5 + 0.5 * Math.sin(this.phase + index * 1.1);
        const height = 3.2 + energy * 10.5 * (0.4 + 0.6 * wave);
        this.bars[index].setAttribute("height", height.toFixed(2));
        this.bars[index].setAttribute("y", (MOUTH_Y - height / 2).toFixed(2));
      }

      // The scanline, only while thinking: a slow bright pass down the head.
      if (state === "thinking" && !still) {
        const travel = (t * 0.42) % 1;
        const y = HEAD.y - 8 + travel * (HEAD.h + 8);
        this.scan.setAttribute("transform", `translate(0 ${y.toFixed(2)})`);
      } else if (state !== "thinking") {
        this.scan.setAttribute("transform", "translate(0 0)");
      }

      // The corner ticks: a sequence while a tool runs, otherwise even.
      const lit = state === "acting" && !still ? Math.floor((t * 3) % this.ticks.length) : -1;
      for (let index = 0; index < this.ticks.length; index += 1) {
        this.ticks[index].style.opacity = index === lit ? "1" : "0.55";
      }

      // One brightening of the head per tool event, decaying over 600ms.
      const since = now - this.pulseAt;
      this.head.style.strokeOpacity = since < 620 ? String(0.22 + 0.5 * (1 - since / 620)) : "";
    }
  }

  /** Every state the runner can send, in the order the preview shows them. */
  Face.STATES = [
    "offline",
    "idle",
    "listening",
    "thinking",
    "acting",
    "waiting",
    "waiting_approval",
    "speaking",
    "error",
  ];

  window.Face = Face;
})();
