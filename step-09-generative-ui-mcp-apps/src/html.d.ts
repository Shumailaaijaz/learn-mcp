/** Vite puts the text of the file in the Worker. See src/widgets.ts. */
declare module "*.html?raw" {
  const html: string;
  export default html;
}
