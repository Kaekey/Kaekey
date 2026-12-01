// Minimal hash router: #/quick, #/actuation, ... Works on any static host.

const read = () => location.hash.replace(/^#\//, "") || "quick";

export const route = $state({ id: read() });

window.addEventListener("hashchange", () => { route.id = read(); });

export const go = (id: string) => { location.hash = `#/${id}`; };
