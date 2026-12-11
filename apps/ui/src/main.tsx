import * as React from "react";
import { createRoot } from "react-dom/client";
import { ChatThread, type Turn } from "./chat";

const folders = ["Web", "Mobile", "Scripts", "Libs", "Videos", "Tools", "Designs", "Documents", "Downloads", "Archive", "Experiments", "Sandbox", "Notes", "Photos"];

const turns: Turn[] = [
  { id: "1", role: "user", text: "list every folder you can see", at: "16:24" },
  { id: "2", role: "assistant", text: `Here are the folders in \`~/eva-workspace\`:\n\n${folders.map((f) => `- ${f}`).join("\n")}\n\nFourteen in total, no hidden ones.`, at: "16:24" },
  { id: "3", role: "user", text: "and the one with the reels?", at: "16:25" },
  { id: "4", role: "assistant", text: "`~/eva-workspace/Videos` holds 38 files. The newest is from last night.", at: "16:25" },
];

const root = document.getElementById("root");
if (root) createRoot(root).render(<ChatThread turns={turns} />);
