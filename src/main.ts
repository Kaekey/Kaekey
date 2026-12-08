import { mount } from "svelte";
import App from "./App.svelte";
import "./app.css";
import { pwa } from "./lib/pwa.svelte";

pwa.init();

export default mount(App, { target: document.getElementById("app")! });
