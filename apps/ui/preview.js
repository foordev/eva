// A developer view of the state table in reference/05-presence.md: one
// silhouette per state, drawn by the same code the page uses. It renders
// states, never cards, and it talks to nothing.
(function () {
  const states = ["offline", "idle", "listening", "thinking", "acting", "waiting_approval", "speaking", "error"];
  const grid = document.getElementById("grid");
  for (const state of states) {
    const figure = document.createElement("figure");
    figure.dataset.state = state;
    const canvas = document.createElement("canvas");
    canvas.width = 210;
    canvas.height = 210;
    const caption = document.createElement("figcaption");
    caption.textContent = state.replace("_", " ");
    figure.append(canvas, caption);
    grid.append(figure);
    const orb = new Orb(canvas);
    orb.setState(state);
    if (state === "listening") orb.setLevel(0.55);
  }
})();
