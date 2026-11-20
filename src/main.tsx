import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "katex/dist/katex.min.css";
import "./styles.css";
import App from "./app/App";
import { loadSettings } from "./lib/settings";
import { applyAppearance } from "./lib/theme";

// 第一次畫面之前就套用色調與字體大小，不會先閃一下預設的色調（SPEC §7.5）
applyAppearance(loadSettings());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
