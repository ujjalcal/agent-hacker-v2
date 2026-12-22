// Wrangler bundles .md files as text (see [[rules]] in wrangler.toml).
declare module "*.md" {
  const text: string;
  export default text;
}
declare module "*.cedar" {
  const text: string;
  export default text;
}
declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
declare module "*.cedarschema" {
  const text: string;
  export default text;
}
declare module "*.json" {
  const data: unknown;
  export default data;
}
declare module "*.dw" {
  const text: string;
  export default text;
}
declare module "*.dwschema" {
  const text: string;
  export default text;
}
