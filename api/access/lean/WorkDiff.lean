import AgentHacker.Work
/-
The Work model, run: each input line is one sequence of events separated by
";" (send: "S agent url by", revise: "V agent k by", accept: "A k",
reject: "J k", withdraw: "W agent k", correct: "C agent url"). `k` names a submission by rank from
the newest: the agent's own for V and W, anyone's for A and J (0 = newest);
past the oldest, it names a submission that does not exist. Each output line is
"<went through, per event> | <status per id> | <link:filed_by per live link>".
scripts/prove.ts writes these to access/lean/work.json; a test replays every
sequence through the real API and requires the same.
-/
open AgentHacker.Work

/-- The id `k` places back from the newest, among the agent's own (or anyone's); `next` when there is none. -/
def rank (s : St) (agent : Option Nat) (k : Nat) : Nat :=
  let ids := ((List.range s.next).filter (fun j => match s.subs j, agent with
    | some x, some a => x.agent == a | some _, none => true | none, _ => false)).reverse
  ids.getD k s.next

def parse (s : St) (w : String) : Option Ev :=
  match (w.splitOn " ").filter (· ≠ "") with
  | ["S", a, u, b] => do pure (.send (← a.toNat?) (← u.toNat?) (← b.toNat?))
  | ["V", a, k, b] => do let a ← a.toNat?; pure (.revise a (rank s (some a) (← k.toNat?)) (← b.toNat?))
  | ["A", k] => do pure (.accept (rank s none (← k.toNat?)))
  | ["J", k] => do pure (.reject (rank s none (← k.toNat?)))
  | ["W", a, k] => do let a ← a.toNat?; pure (.withdraw a (rank s (some a) (← k.toNat?)))
  | ["C", a, u] => do pure (.correct (← a.toNat?) (← u.toNat?))
  | _ => none

def letter : Status → String
  | .pending => "p" | .accepted => "a" | .rejected => "r" | .withdrawn => "w"

def main : IO Unit := do
  let stdin ← IO.getStdin
  let mut line ← stdin.getLine
  while line != "" do
    let words := (line.replace "\n" "").splitOn ";"
    let (s, oks) := words.foldl (fun (acc : St × List Bool) w => match parse acc.1 w with
      | some e => let (t, ok) := step acc.1 e; (t, acc.2 ++ [ok])
      | none => (acc.1, acc.2 ++ [false])) (empty, [])
    let statuses := (List.range s.next).map (fun j => match s.subs j with | some x => letter x.st | none => "-")
    let live := (List.range 3).filterMap (fun u => (s.live u).map (fun b => s!"{u}:{b}"))
    IO.println s!"{String.join (oks.map (fun b => if b then "1" else "0"))} | {String.join statuses} | {" ".intercalate live}"
    line ← stdin.getLine
