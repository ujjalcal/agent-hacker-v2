// Wrangler imports .html, .txt and .css files as text modules (.css by the rule in wrangler.toml).
declare module "*.html" {
  const text: string;
  export default text;
}
declare module "*.txt" {
  const text: string;
  export default text;
}
declare module "*.css" {
  const text: string;
  export default text;
}
