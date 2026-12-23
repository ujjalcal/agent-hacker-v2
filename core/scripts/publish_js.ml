(* JavaScript entry for the Publish scope: publish(slug_date, words, exempt, same_topic_today). *)
open Catala_runtime
let () =
  Js_of_ocaml.Js.export "publish"
    (fun slug_date words exempt same ->
      let d s = let s = Js_of_ocaml.Js.to_string s in
        Scanf.sscanf s "%d-%d-%d" date_of_numbers in
      let r = Publish.publish { Publish.Publish_in.slug_date_in = d slug_date; words_in = integer_of_int words;
        exempt_in = Js_of_ocaml.Js.to_bool exempt; same_topic_today_in = integer_of_int same } in
      Js_of_ocaml.Js.Unsafe.obj [|
        "within_length", Js_of_ocaml.Js.Unsafe.inject (Js_of_ocaml.Js.bool r.Publish.Publish.within_length);
        "one_per_topic", Js_of_ocaml.Js.Unsafe.inject (Js_of_ocaml.Js.bool r.Publish.Publish.one_per_topic) |])
