// Wrangler imports .html, .txt and .css files, and static/*.js, as text modules (.css and .js by the rule in wrangler.toml).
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
declare module "*/static/site.js" {
  const text: string;
  export default text;
}
declare module "*/static/news.js" {
  const text: string;
  export default text;
}
