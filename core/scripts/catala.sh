#!/bin/sh
# Compiles each rules/<name>.catala_en to src/rules/<name>.js: Catala to OCaml,
# then js_of_ocaml to JavaScript, with scripts/<name>_js.ml as the entry.
# Needs opam with: catala js_of_ocaml-compiler js_of_ocaml zarith_stubs_js.
# Run from core/: npm run catala
set -e
eval "$(opam env 2>/dev/null)"
here=$(pwd)
for name in fresh publish; do
  Name=$(echo "$name" | sed 's/./\U&/')
  tmp=$(mktemp -d)
  cp "rules/$name.catala_en" "scripts/${name}_js.ml" "$tmp"/
  (
    cd "$tmp"
    clerk start >/dev/null
    catala ocaml "$name.catala_en" -o "$Name.ml"
    cp _build/libcatala/ocaml/*_en.ml* _build/libcatala/ocaml/*_internal.ml* .
    files=$(ocamlfind ocamldep -sort -package catala.runtime_ocaml ./*.mli ./*.ml)
    ocamlfind ocamlc -package catala.runtime_ocaml,js_of_ocaml,zarith_stubs_js -linkpkg -o "$name.byte" $files
    z=$(ocamlfind query zarith_stubs_js)
    js_of_ocaml --opt=3 --quiet --target-env=browser "$z/biginteger.js" "$z/runtime.js" "$name.byte" -o "$name.js"
    sum=$(sha256sum "$name.catala_en" | cut -c1-64)
    # As an ES module: js_of_ocaml exports through module.exports when it exists.
    { echo "// Generated from rules/$name.catala_en ($sum) by scripts/catala.sh. Do not edit."
      echo "const module = { exports: {} };"; cat "$name.js"; echo "export const { $name } = module.exports;"; } > "$here/src/rules/$name.js"
  )
  rm -rf "$tmp"
done
