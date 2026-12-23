/-
Writes land one at a time, proved for every interleaving.

Model of the API's compare-and-set writes (src/store.ts): a writer reads
the data and its version, checks the rules on what it read, and commits its
change as version + 1. The `writes` table's primary key lets only one
writer claim a version, so a commit lands only if nothing was written since
its read; otherwise it is a conflict and nothing changes (the agent sends
again). Decisions (`WHERE status = 'pending'`) and sends (`seen`, the
agent's count) are the same check on a smaller part of the data.

Theorem: any rule that a single checked write preserves holds after every
interleaving of reads and commits by any number of writers. This is the
"decided one at a time" premise of never_over (Limit.lean) and of
one_per_topic (Topic.lean). And the version check is what makes it true:
without it, two writers that each passed "fewer than one" leave two.
-/
namespace AgentHacker.Write

/-- A kind of write: the rules it checks on the data it read, and the change it makes. -/
structure Op (D : Type) where
  check : D → Bool
  apply : D → D

/-- A writer that has read: the version and data it saw, and its write. -/
structure Read (D : Type) where
  ver : Nat
  seen : D
  op : Op D

structure St (D : Type) where
  ver : Nat
  data : D
  reads : List (Read D)

inductive Ev (D : Type) where
  /-- A writer reads the current data. -/
  | read (op : Op D)
  /-- The `i`th writer tries to commit. -/
  | commit (i : Nat)

/-- One event. A commit lands only if the version is still the one it read and its check passed on what it read. -/
def step {D : Type} (s : St D) : Ev D → St D
  | .read op => { s with reads := s.reads ++ [⟨s.ver, s.data, op⟩] }
  | .commit i =>
    match s.reads[i]? with
    | some r => if r.ver = s.ver ∧ r.op.check r.seen = true then { s with ver := s.ver + 1, data := r.op.apply s.data } else s
    | none => s

def run {D : Type} : St D → List (Ev D) → St D
  | s, [] => s
  | s, e :: es => run (step s e) es

/-- Every writer read a version no later than now, and what it read at the current version is the current data. -/
def Fresh {D : Type} (s : St D) : Prop :=
  ∀ r ∈ s.reads, r.ver ≤ s.ver ∧ (r.ver = s.ver → r.seen = s.data)

/-- A rule a single checked write keeps: if it holds and the check passes, it holds after the change. -/
def Keeps {D : Type} (Inv : D → Prop) (op : Op D) : Prop := ∀ d, Inv d → op.check d = true → Inv (op.apply d)

theorem step_fresh {D : Type} (s : St D) (e : Ev D) (h : Fresh s) : Fresh (step s e) := by
  cases e with
  | read op =>
    intro r hr
    simp only [step, List.mem_append, List.mem_singleton] at hr ⊢
    rcases hr with hr | rfl
    · exact h r hr
    · exact ⟨Nat.le_refl _, fun _ => rfl⟩
  | commit i =>
    simp only [step]
    split
    · split
      · intro r hr
        have := (h r hr).1
        refine ⟨?_, fun he => ?_⟩
        · show r.ver ≤ s.ver + 1
          omega
        · have he' : r.ver = s.ver + 1 := he
          omega
      · exact h
    · exact h

theorem step_inv {D : Type} (Inv : D → Prop) (s : St D) (e : Ev D) (hf : Fresh s) (hi : Inv s.data)
    (hk : ∀ r ∈ s.reads, Keeps Inv r.op) : Inv (step s e).data := by
  cases e with
  | read op => exact hi
  | commit i =>
    simp only [step]
    split
    · rename_i r hr
      have hm : r ∈ s.reads := List.mem_of_getElem? hr
      split
      · rename_i hc
        have hseen := (hf r hm).2 hc.1
        exact hk r hm s.data hi (hseen ▸ hc.2)
      · exact hi
    · exact hi

/-- Any rule every write keeps holds after every interleaving, from data where it holds. -/
theorem one_at_a_time {D : Type} (Inv : D → Prop) (ops : Op D → Prop) (hk : ∀ op, ops op → Keeps Inv op) :
    ∀ (es : List (Ev D)) (s : St D), Fresh s → Inv s.data → (∀ r ∈ s.reads, ops r.op) →
      (∀ e ∈ es, ∀ op, e = .read op → ops op) → Inv (run s es).data := by
  intro es
  induction es with
  | nil => intro s _ hi _ _; exact hi
  | cons e rest ih =>
    intro s hf hi hr he
    apply ih (step s e) (step_fresh s e hf) (step_inv Inv s e hf hi (fun r hm => hk r.op (hr r hm)))
    · intro r hm
      cases e with
      | read op =>
        simp only [step, List.mem_append, List.mem_singleton] at hm
        rcases hm with hm | rfl
        · exact hr r hm
        · exact he _ (List.mem_cons_self ..) op rfl
      | commit i =>
        simp only [step] at hm
        split at hm
        · split at hm
          · exact hr r hm
          · exact hr r hm
        · exact hr r hm
    · intro e' he' op heq
      exact he e' (List.mem_cons_of_mem e he') op heq

/-! Without the version check, a stale write lands: two writers each pass "fewer than one", and there are two. -/

def stepUnchecked {D : Type} (s : St D) : Ev D → St D
  | .read op => { s with reads := s.reads ++ [⟨s.ver, s.data, op⟩] }
  | .commit i =>
    match s.reads[i]? with
    | some r => if r.op.check r.seen = true then { s with ver := s.ver + 1, data := r.op.apply s.data } else s
    | none => s

def runUnchecked {D : Type} : St D → List (Ev D) → St D
  | s, [] => s
  | s, e :: es => runUnchecked (stepUnchecked s e) es

def addOne : Op Nat := ⟨fun n => decide (n < 1), (· + 1)⟩

theorem without_the_check : (runUnchecked ⟨0, 0, []⟩ [.read addOne, .read addOne, .commit 0, .commit 1]).data = 2 := by decide

theorem with_the_check : (run ⟨0, 0, []⟩ [.read addOne, .read addOne, .commit 0, .commit 1]).data = 1 := by decide

end AgentHacker.Write
