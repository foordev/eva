/**
 * The presence. A state display drawn on a 2D canvas, not an animation that
 * guesses: it renders the last state the runner sent and nothing else.
 *
 * One silhouette per state, so the state is readable at a glance: a closed iris
 * for idle, sweeping arcs for thinking, segmented ticks for acting, an amber
 * core for waiting_approval, a broken ring for offline. The canvas is drawn
 * with gradients and arcs rather than a shader because this has to run on a
 * laptop GPU budget and still look like light; if the frame cost ever shows up
 * in a profile, the swap to WebGL is local to this file.
 *
 * A look is only ever as loud as its state. Nothing here moves when the state
 * has not changed, and prefers-reduced-motion draws one static frame.
 */
(function () {
  const TAU = Math.PI * 2;
  const COLOURS = {
    idle: [139, 123, 255],
    listening: [139, 123, 255],
    thinking: [124, 150, 255],
    acting: [139, 123, 255],
    waiting_approval: [255, 182, 72],
    waiting: [214, 150, 96],
    speaking: [95, 211, 255],
    error: [255, 93, 93],
    offline: [120, 128, 158],
  };

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");

  class Orb {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d");
      this.state = "idle";
      this.previous = "idle";
      this.switched = 0;
      this.level = 0;
      this.pulseAt = 0;
      this.particles = Array.from({ length: 90 }, (_, index) => ({
        angle: (index / 90) * TAU + Math.random() * 0.5,
        radius: 0.16 + Math.random() * 0.3,
        height: (Math.random() - 0.5) * 0.42,
        speed: 0.06 + Math.random() * 0.16,
        size: 0.5 + Math.random() * 1.1,
      }));
      this.resize();
      window.addEventListener("resize", () => this.resize());
      this.last = performance.now();
      this.frame = this.frame.bind(this);
      requestAnimationFrame(this.frame);
    }

    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const box = this.canvas.getBoundingClientRect();
      const size = Math.max(240, Math.min(box.width || 460, box.height || 460));
      this.canvas.width = Math.round(size * dpr);
      this.canvas.height = Math.round(size * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.size = size;
    }

    setState(state) {
      if (state === this.state) return;
      this.previous = this.state;
      this.state = state;
      this.switched = performance.now();
      if (state === "acting") this.pulseAt = performance.now();
      if (state === "offline") this.level = 0;
    }

    pulse() {
      this.pulseAt = performance.now();
    }

    setLevel(level) {
      this.level = Math.max(0, Math.min(1, level));
    }

    frame(now) {
      const dt = Math.min(0.05, (now - this.last) / 1000);
      this.last = now;
      this.draw(now / 1000, now);
      requestAnimationFrame(this.frame);
    }

    colourOf(state, alpha) {
      const [r, g, b] = COLOURS[state] || COLOURS.idle;
      return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }

    draw(t, now) {
      const ctx = this.ctx;
      const size = this.size;
      const c = size / 2;
      const r = size * 0.5;
      ctx.clearRect(0, 0, size, size);

      // Cross-fade from the previous look for 240 ms, so a state change reads as
      // a change of form rather than a flash.
      const blend = Math.min(1, (now - this.switched) / 240);
      const still = reduced.matches;

      const drawState = (state, alpha) => {
        const colour = (a) => this.colourOf(state, a * alpha);
        const breath = still ? 0 : Math.sin(t * 0.9) * 0.5 + 0.5;
        const spin = still ? 0 : t;

        // The centre of the frame is always brighter than its edges: that is
        // most of what makes this read as light rather than as a diagram.
        const halo = ctx.createRadialGradient(c, c, r * 0.05, c, c, r);
        halo.addColorStop(0, colour(0.34));
        halo.addColorStop(0.35, colour(0.13));
        halo.addColorStop(0.7, colour(0.04));
        halo.addColorStop(1, colour(0));
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(c, c, r, 0, TAU);
        ctx.fill();

        // the core, twice: a wide bloom and a tight bright centre
        const coreScale =
          state === "waiting_approval"
            ? 0.34 + breath * 0.015
            : state === "offline"
              ? 0.2
              : 0.3 + breath * 0.02;
        // The reference's idle presence is a bright vertical pill rather than a
        // sphere, so the quiet states are drawn taller than they are wide.
        const tall = state === "idle" || state === "waiting_approval" || state === "listening" ? 1.32 : 1;
        ctx.save();
        ctx.translate(c, c);
        ctx.scale(1, tall);
        ctx.translate(-c, -c);
        const bloom = ctx.createRadialGradient(c, c, 0, c, c, r * coreScale * 2.4);
        bloom.addColorStop(0, colour(state === "offline" ? 0.32 : 0.95));
        bloom.addColorStop(0.3, colour(state === "offline" ? 0.14 : 0.55));
        bloom.addColorStop(0.65, colour(state === "offline" ? 0.04 : 0.16));
        bloom.addColorStop(1, colour(0));
        ctx.fillStyle = bloom;
        ctx.beginPath();
        ctx.arc(c, c, r * coreScale * 2.4, 0, TAU);
        ctx.fill();

        const hot = ctx.createRadialGradient(c, c, 0, c, c, r * coreScale * 0.7);
        hot.addColorStop(0, `rgba(255, 255, 255, ${state === "offline" ? 0.12 : 0.85 * alpha})`);
        hot.addColorStop(0.45, colour(state === "offline" ? 0.1 : 0.5));
        hot.addColorStop(1, colour(0));
        ctx.fillStyle = hot;
        ctx.beginPath();
        ctx.arc(c, c, r * coreScale * 0.7, 0, TAU);
        ctx.fill();
        ctx.restore();

        const ring = r * (state === "speaking" ? 0.5 + Math.sin(t * 5) * 0.02 : 0.46);

        if (state === "idle" || state === "listening") {
          // closed iris: one ring, and a second hairline that breathes with it
          ctx.strokeStyle = colour(0.8);
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(c, c, ring + breath * 2, 0, TAU);
          ctx.stroke();
          ctx.strokeStyle = colour(0.24);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(c, c, ring * 1.14, 0, TAU);
          ctx.stroke();
          if (state === "listening") {
            const level = still ? 0.2 : this.level;
            ctx.strokeStyle = colour(0.75);
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.arc(c, c, ring * (1.02 + level * 0.12), 0, TAU);
            ctx.stroke();
          }
          if (!still) this.drift(ctx, c, r, colour, t, 0.35);
        }

        if (state === "thinking") {
          // thin arcs sweeping, no solid form
          for (let index = 0; index < 3; index += 1) {
            const offset = spin * (0.7 + index * 0.5) + index * 2.1;
            ctx.strokeStyle = colour(0.72 - index * 0.14);
            ctx.lineWidth = index === 0 ? 2 : 1.1;
            ctx.beginPath();
            ctx.arc(c, c, ring + index * 6, offset, offset + 1.5);
            ctx.stroke();
          }
          if (!still) this.drift(ctx, c, r, colour, t, 0.2);
        }

        if (state === "acting") {
          // segmented ticks, one lighting in sequence
          const ticks = 16;
          const lit = Math.floor((spin * 6) % ticks);
          for (let index = 0; index < ticks; index += 1) {
            const angle = (index / ticks) * TAU - Math.PI / 2;
            const bright = index === lit ? 1 : 0.42;
            ctx.strokeStyle = colour(bright);
            ctx.lineWidth = index === lit ? 2.6 : 1.2;
            ctx.beginPath();
            ctx.arc(c, c, ring, angle, angle + TAU / ticks - 0.06);
            ctx.stroke();
          }
          const since = (now - this.pulseAt) / 620;
          if (since < 1) {
            ctx.strokeStyle = colour(0.4 * (1 - since));
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(c, c, ring + since * r * 0.34, 0, TAU);
            ctx.stroke();
          }
        }

        if (state === "waiting_approval") {
          // amber core, ring stopped, a slow double pulse. This is the one state
          // that is allowed to look like it is asking for something.
          const pulse = still ? 0.5 : (Math.sin(t * 1.6) * 0.5 + 0.5) ** 2;
          ctx.strokeStyle = colour(0.62);
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.arc(c, c, ring, 0, TAU);
          ctx.stroke();
          ctx.strokeStyle = colour(0.16 + pulse * 0.34);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(c, c, ring * 1.1 + pulse * r * 0.05, 0, TAU);
          ctx.stroke();
        }

        if (state === "speaking") {
          // the ring ripples with the output level
          for (let index = 0; index < 3; index += 1) {
            const ripple = still ? index * 0.08 : ((t * 0.6 + index * 0.33) % 1);
            ctx.strokeStyle = colour(0.42 * (1 - ripple));
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.arc(c, c, ring * (1 + ripple * 0.42), 0, TAU);
            ctx.stroke();
          }
        }

        if (state === "error") {
          ctx.strokeStyle = colour(0.85);
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.arc(c, c, ring * 1.06, 0, TAU);
          ctx.stroke();
          ctx.strokeStyle = colour(0.14);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(c, c, ring, 0, TAU);
          ctx.stroke();
        }

        if (state === "offline") {
          // the ring broken open: silence is not calm
          const gap = 0.42;
          for (let index = 0; index < 3; index += 1) {
            const start = index * (TAU / 3) + gap / 2;
            ctx.strokeStyle = colour(0.42);
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.arc(c, c, ring, start, start + TAU / 3 - gap);
            ctx.stroke();
          }
        }
      };

      if (blend < 1 && this.previous !== this.state) drawState(this.previous, 1 - blend);
      drawState(this.state, blend);
    }

    /** A few points holding a sphere, drifting. The only thing that is never still. */
    drift(ctx, c, r, colour, t, alpha) {
      for (const point of this.particles) {
        const angle = point.angle + t * point.speed * 0.4;
        const x = c + Math.cos(angle) * r * point.radius;
        const y = c + Math.sin(angle) * r * point.radius * 0.55 + point.height * r * 0.5;
        ctx.fillStyle = colour(alpha * (0.35 + Math.random() * 0.25));
        ctx.fillRect(x, y, point.size, point.size);
      }
    }
  }

  window.Orb = Orb;
})();
