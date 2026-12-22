#!/bin/sh
# Compiles rules/fresh.catala_en to src/rules/fresh.js: Catala to OCaml, then
# js_of_ocaml to JavaScript. Needs opam with: catala js_of_ocaml-compiler
# js_of_ocaml zarith_stubs_js. Run from core/: npm run catala
set -e
eval "$(opam env 2>/dev/null)"
here=$(pwd); tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
cp rules/fresh.catala_en scripts/fresh_js.ml "$tmp"/
cd "$tmp"
clerk start >/dev/null
catala ocaml fresh.catala_en -o Fresh.ml
cp _build/libcatala/ocaml/*_en.ml* _build/libcatala/ocaml/*_internal.ml* .
files=$(ocamlfind ocamldep -sort -package catala.runtime_ocaml ./*.mli ./*.ml)
ocamlfind ocamlc -package catala.runtime_ocaml,js_of_ocaml,zarith_stubs_js -linkpkg -o fresh.byte $files
z=$(ocamlfind query zarith_stubs_js)
js_of_ocaml --opt=3 --quiet --target-env=browser "$z/biginteger.js" "$z/runtime.js" fresh.byte -o fresh.js
sum=$(sha256sum fresh.catala_en | cut -c1-64)
# As an ES module: js_of_ocaml exports through module.exports when it exists.
{ echo "// Generated from rules/fresh.catala_en ($sum) by scripts/catala.sh. Do not edit."
  echo "const module = { exports: {} };"; cat fresh.js; echo "export const { fresh } = module.exports;"; } > "$here/src/rules/fresh.js"
