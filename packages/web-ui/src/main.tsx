import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { preloadPbrTextures } from "./scene/materials";

const root = document.getElementById("root");
if (!root) throw new Error("#root not found");

void preloadPbrTextures().finally(() => {
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
