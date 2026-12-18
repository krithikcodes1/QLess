import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import Rush from "./Rush";
import "@fontsource-variable/inter/index.css";
import "@fontsource-variable/manrope/index.css";
import "./style.css";
createRoot(document.getElementById("root")!).render(
  <MemoryRouter>
    <Rush offline />
  </MemoryRouter>,
);
