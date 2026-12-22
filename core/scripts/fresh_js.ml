(* JavaScript entry for the Fresh scope: fresh(published, filed, latest, is_book, arxiv_year, arxiv_month). *)
open Catala_runtime
let () =
  Js_of_ocaml.Js.export "fresh"
    (fun published filed latest is_book ay am ->
      let d s = let s = Js_of_ocaml.Js.to_string s in
        Scanf.sscanf s "%d-%d-%d" date_of_numbers in
      let r = Fresh.fresh { Fresh.Fresh_in.published_in = d published; filed_in = d filed;
        latest_filed_in = d latest; is_book_in = Js_of_ocaml.Js.to_bool is_book;
        arxiv_year_in = integer_of_int ay; arxiv_month_in = integer_of_int am } in
      Js_of_ocaml.Js.Unsafe.obj [|
        "twelve_months", Js_of_ocaml.Js.Unsafe.inject (Js_of_ocaml.Js.bool r.Fresh.Fresh.twelve_months);
        "published_future", Js_of_ocaml.Js.Unsafe.inject (Js_of_ocaml.Js.bool r.Fresh.Fresh.published_future);
        "arxiv_month_matches", Js_of_ocaml.Js.Unsafe.inject (Js_of_ocaml.Js.bool r.Fresh.Fresh.arxiv_month_matches) |])
