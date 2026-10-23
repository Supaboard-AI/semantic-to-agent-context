/** Markdown files imported with `with { type: "text" }` (Bun's text loader). */
declare module "*.md" {
  const text: string;
  export default text;
}
