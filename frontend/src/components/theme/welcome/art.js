// The pictures of the Christmas welcome, exported from its Figma design, as data
// URLs inside this download: nothing pops in late.
const FILES = import.meta.glob("./art/*.svg", { query: "?inline", import: "default", eager: true });
export const art = (name) => FILES[`./art/${name}.svg`];
