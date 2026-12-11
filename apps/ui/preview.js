// A developer view of the state table in reference/05-presence.md: one look per
// state, drawn by the same code the page uses. It renders states, never cards,
// and it talks to nothing. The speaking figure is fed text the way the page
// feeds it, so what you see is the same cadence.
(function () {
  const grid = document.getElementById("grid");
  for (const state of Face.STATES) {
    const figure = document.createElement("figure");
    figure.dataset.state = state;
    const box = document.createElement("div");
    box.className = "face";
    const caption = document.createElement("figcaption");
    caption.textContent = state.replace("_", " ");
    figure.append(box, caption);
    grid.append(figure);
    const face = new Face(box);
    face.setState(state);
    if (state === "listening") face.setLevel(0.55);
    if (state === "acting") face.pulse();
    if (state === "speaking") {
      // Words arriving, at roughly the rate a stream delivers them.
      face.stream(24);
      setInterval(() => face.stream(5), 110);
    }
  }
})();
