import AgentHacker.Limit
/-
The Lean model, run: each input line is one sequence of send requests (times
in seconds, in order); each output line is the sends it records, oldest
first, under the fixed daily cap (n = 100). scripts/prove.ts writes these to
access/lean/diff.json, and a test replays every sequence through the real API
and checks it records the same sends: the model and the code must agree.
-/
open AgentHacker

def cap : Policy := fun h t => decide (count h t < 100)

def main : IO Unit := do
  let stdin ← IO.getStdin
  let mut line ← stdin.getLine
  while line != "" do
    let ts := ((line.replace "\n" "").splitOn " ").filterMap String.toNat?
    IO.println (" ".intercalate ((run cap [] ts).reverse.map toString))
    line ← stdin.getLine
