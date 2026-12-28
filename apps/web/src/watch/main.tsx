import "./install.ts";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { viewSource } from "./source.ts";
import { WatchApp } from "./WatchApp.tsx";
import "../styles/tokens.css";

const container = document.getElementById("root");
if (container === null) throw new Error("missing #root");
const name = document.querySelector<HTMLMetaElement>('meta[name="application-name"]')?.content;
createRoot(container).render(
  <StrictMode>
    <WatchApp source={viewSource()} {...(name ? { name } : {})} />
  </StrictMode>,
);
