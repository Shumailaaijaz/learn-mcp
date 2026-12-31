/** Vite puts the text of the file in the Worker. See src/widgets.ts and src/skills.ts. */
declare module "*.html?raw" {
  const html: string;
  export default html;
}
declare module "*.md?raw" {
  const text: string;
  export default text;
}
