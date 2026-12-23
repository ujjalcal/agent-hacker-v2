/-
A submission's life, and who filed an item, proved for every sequence of
sends, revisions, reviews and withdrawals by outside agents.

Model of src/index.ts (submit, review, withdraw), src/store.ts (decisions
apply only WHERE status = 'pending') and core/src/submit.ts (own-work):
- An outside agent sends one item (a link `url`, filed by `by`). It waits
  for review. It is refused when `by` is not the agent (item.filed_by_agent),
  when the link is already live (receipt.filed_twice; item.not_yours), or
  when the agent has 5 waiting (waiting-limit).
- A revision names the agent's own earlier submission that is waiting or
  rejected (revision.status, revision.unknown), keeps its link, and replaces
  it: a waiting one is withdrawn. The waiting limit does not count it.
- A review accepts or rejects a waiting submission. Accepting runs the item
  rules again on the live data; if they fail now, nothing changes.
- An agent withdraws its own waiting submission.
- An agent corrects someone else's live item: it keeps who filed it
  (correction.author, item.filed_by_changed), may not be the agent's own
  (correction.own), and is always reviewed. Accepting it checks again that
  the link is live under that filer and not the corrector's; the item's
  content changes, its filer does not. Revising a correction sends a new
  item, which a live link refuses (receipt.filed_twice).
Writes land one at a time (Write.lean).

Theorems: a decided submission never changes again (decided once); nothing
is ever deleted; the only moves are from waiting; and once a link is live,
who filed it never changes. Not modelled: the owner (admin), who may
change filed_by; the house agent's direct writes, which keep filed_by by
the same rule (item.filed_by_changed); and an item's content.
-/
namespace AgentHacker.Work

inductive Status where
  | pending | accepted | rejected | withdrawn
  deriving DecidableEq, Repr

structure Sub where
  agent : Nat
  url : Nat
  by_ : Nat
  st : Status
  /-- A correction of a live item. -/
  fix : Bool := false
  deriving DecidableEq, Repr

structure St where
  /-- Submissions by id; ids are 0, 1, ... in the order they were sent. -/
  subs : Nat → Option Sub
  next : Nat
  /-- Live items: link → who filed it. -/
  live : Nat → Option Nat

inductive Ev where
  | send (agent url by_ : Nat)
  | revise (agent id by_ : Nat)
  | accept (id : Nat)
  | reject (id : Nat)
  | withdraw (agent id : Nat)
  | correct (agent url : Nat)
  deriving Repr

def waiting (s : St) (a : Nat) : Nat :=
  ((List.range s.next).filter (fun j => match s.subs j with | some x => x.agent == a && x.st == .pending | none => false)).length

/-- The item rules, on the live data: filed by the sender, and the link not live yet. A live link is
filed in a stored receipt, and no run files it again (receipt.filed_twice): a live item changes only
by a correction, which is always reviewed. The replay (work.json) found this; the first model let its
filer send it again. -/
def itemOk (s : St) (a url by_ : Nat) : Bool :=
  by_ == a && (s.live url).isNone

/-- A correction's rules, on the live data: the link is live under `by_`, who is not the corrector. -/
def fixOk (s : St) (a url by_ : Nat) : Bool := s.live url == some by_ && by_ != a

/-- The rules accepting `x` checks again, on the live data. -/
def ruleOk (s : St) (x : Sub) : Bool := if x.fix then fixOk s x.agent x.url x.by_ else itemOk s x.agent x.url x.by_

/-- The live items after accepting `x`: a correction keeps who filed the link; a new item adds it. -/
def liveAfter (s : St) (x : Sub) : Nat → Option Nat := if x.fix then s.live else fun u => if u = x.url then some x.by_ else s.live u

/-- Submission `i` replaced by `x`. -/
def upd (s : St) (i : Nat) (x : Sub) : St := { s with subs := fun j => if j = i then some x else s.subs j }

/-- A new submission, at the next id. -/
def add (s : St) (x : Sub) : St := { s with subs := fun j => if j = s.next then some x else s.subs j, next := s.next + 1 }

/-- A revision's earlier version, if waiting, is not counted against the waiting limit. -/
def pend (x : Sub) : Nat := if x.st == .pending then 1 else 0

/-- A revision withdraws the submission it replaces if that one is waiting. -/
def wd (s : St) (i : Nat) (old : Sub) : St := if old.st == .pending then upd s i { old with st := .withdrawn } else s

/-- One event; the Bool says whether it went through (false: refused or a conflict). -/
def step (s : St) : Ev → St × Bool
  | .send a u b =>
    if itemOk s a u b && decide (waiting s a < 5) then (add s ⟨a, u, b, .pending, false⟩, true) else (s, false)
  | .revise a i b =>
    match s.subs i with
    | some old =>
      if old.agent == a && (old.st == .pending || old.st == .rejected) && itemOk s a old.url b &&
          decide (waiting s a - pend old < 5) then
        (add (wd s i old) ⟨a, old.url, b, .pending, false⟩, true)
      else (s, false)
    | none => (s, false)
  | .accept i =>
    match s.subs i with
    | some x =>
      if x.st == .pending && ruleOk s x then
        ({ upd s i { x with st := .accepted } with live := liveAfter s x }, true)
      else (s, false)
    | none => (s, false)
  | .correct a u =>
    match s.live u with
    | some b => if fixOk s a u b && decide (waiting s a < 5) then (add s ⟨a, u, b, .pending, true⟩, true) else (s, false)
    | none => (s, false)
  | .reject i =>
    match s.subs i with
    | some x => if x.st == .pending then (upd s i { x with st := .rejected }, true) else (s, false)
    | none => (s, false)
  | .withdraw a i =>
    match s.subs i with
    | some x => if x.agent == a && x.st == .pending then (upd s i { x with st := .withdrawn }, true) else (s, false)
    | none => (s, false)

def run : St → List Ev → St
  | s, [] => s
  | s, e :: es => run (step s e).1 es

def empty : St := ⟨fun _ => none, 0, fun _ => none⟩

/-- No submission past `next`. -/
def Wf (s : St) : Prop := ∀ j, s.next ≤ j → s.subs j = none

/-- From `s` to `t`: no submission disappears, and only a waiting one changes. -/
def Moves (s t : St) : Prop :=
  Wf t ∧ ∀ j x, s.subs j = some x → t.subs j = some x ∨ (x.st = .pending ∧ t.subs j ≠ none)

theorem moves_refl (s : St) (hw : Wf s) : Moves s s := ⟨hw, fun _ _ h => .inl h⟩

theorem moves_trans (s t u : St) (h1 : Moves s t) (h2 : Moves t u) : Moves s u := by
  refine ⟨h2.1, fun j x hj => ?_⟩
  rcases h1.2 j x hj with h | ⟨hp, hn⟩
  · exact h2.2 j x h
  · refine .inr ⟨hp, ?_⟩
    cases ht : t.subs j with
    | none => exact absurd ht hn
    | some y => rcases h2.2 j y ht with h | ⟨_, h⟩ <;> simp_all

theorem moves_add (s : St) (x : Sub) (hw : Wf s) : Moves s (add s x) := by
  refine ⟨fun j hj => ?_, fun j y hj => .inl ?_⟩
  · simp only [add] at hj ⊢
    have : j ≠ s.next := by omega
    simp [this, hw j (by omega)]
  · have : j ≠ s.next := fun e => by rw [e, hw s.next (Nat.le_refl _)] at hj; cases hj
    simp [add, this, hj]

theorem moves_upd (s : St) (i : Nat) (y x : Sub) (hw : Wf s) (hi : s.subs i = some y) (hp : y.st = .pending) :
    Moves s (upd s i x) := by
  refine ⟨fun j hj => ?_, fun j z hj => ?_⟩
  · simp only [upd] at hj ⊢
    have : j ≠ i := fun e => by subst e; rw [hw j hj] at hi; cases hi
    simp [this, hw j hj]
  · by_cases h : j = i
    · subst h; rw [hi] at hj; cases hj; exact .inr ⟨hp, by simp [upd]⟩
    · exact .inl (by simp [upd, h, hj])

theorem step_moves (s : St) (e : Ev) (hw : Wf s) : Moves s (step s e).1 := by
  cases e with
  | send a u b => simp only [step]; split; exact moves_add s _ hw; exact moves_refl s hw
  | revise a i b =>
    simp only [step]; split
    · rename_i old hold
      split
      · have hwd : Moves s (wd s i old) := by
          unfold wd; split
          · rename_i hp; exact moves_upd s i old _ hw hold (by simpa using hp)
          · exact moves_refl s hw
        exact moves_trans _ _ _ hwd (moves_add _ _ hwd.1)
      · exact moves_refl s hw
    · exact moves_refl s hw
  | accept i =>
    simp only [step]; split
    · rename_i x hx
      split
      · rename_i hc
        have hm := moves_upd s i x { x with st := .accepted } hw hx (by simp at hc; exact hc.1)
        exact ⟨hm.1, hm.2⟩
      · exact moves_refl s hw
    · exact moves_refl s hw
  | reject i =>
    simp only [step]; split
    · rename_i x hx
      split
      · rename_i hc; exact moves_upd s i x _ hw hx (by simpa using hc)
      · exact moves_refl s hw
    · exact moves_refl s hw
  | withdraw a i =>
    simp only [step]; split
    · rename_i x hx
      split
      · rename_i hc; exact moves_upd s i x _ hw hx (by simp at hc; exact hc.2)
      · exact moves_refl s hw
    · exact moves_refl s hw
  | correct a u =>
    simp only [step]; split
    · split
      · exact moves_add s _ hw
      · exact moves_refl s hw
    · exact moves_refl s hw

theorem run_moves : ∀ (es : List Ev) (s : St), Wf s → Moves s (run s es) := by
  intro es
  induction es with
  | nil => intro s hw; exact moves_refl s hw
  | cons e rest ih => intro s hw; exact moves_trans _ _ _ (step_moves s e hw) (ih _ (step_moves s e hw).1)

/-- Decided once, nothing deleted, and the only moves are from waiting: for every sequence of events. -/
theorem decided_once (es : List Ev) (s : St) (hw : Wf s) (j : Nat) (x : Sub) (hj : s.subs j = some x) :
    (x.st ≠ .pending → (run s es).subs j = some x) ∧ (run s es).subs j ≠ none := by
  rcases (run_moves es s hw).2 j x hj with h | ⟨hp, hn⟩
  · exact ⟨fun _ => h, by simp [h]⟩
  · exact ⟨fun h => absurd hp h, hn⟩

/-- One event: a live link keeps who filed it. -/
theorem step_live (s : St) (e : Ev) (u b : Nat) (h : s.live u = some b) : (step s e).1.live u = some b := by
  cases e with
  | send => simp only [step]; split <;> simp [add, h]
  | revise =>
    simp only [step]; split
    · split
      · simp only [add, wd]; split <;> simp [upd, h]
      · exact h
    · exact h
  | accept i =>
    simp only [step]; split
    · rename_i x hx
      split
      · rename_i hc
        show liveAfter s x u = some b
        unfold liveAfter
        by_cases hf : x.fix = true
        · simp [hf, h]
        · have hc' : itemOk s x.agent x.url x.by_ = true := by simp [ruleOk, hf] at hc; exact hc.2
          simp only [hf]
          show (if u = x.url then some x.by_ else s.live u) = some b
          split
          · rename_i hu; subst hu
            simp [itemOk, h] at hc'
          · exact h
      · exact h
    · exact h
  | reject => simp only [step]; split <;> (try split) <;> simp [upd, h]
  | withdraw => simp only [step]; split <;> (try split) <;> simp [upd, h]
  | correct => simp only [step]; split <;> (try split) <;> simp [add, h]

/-- Once a link is live, who filed it never changes, for every later sequence of events. -/
theorem filed_by_kept : ∀ (es : List Ev) (s : St) (u b : Nat), s.live u = some b → (run s es).live u = some b := by
  intro es
  induction es with
  | nil => intro s u b h; exact h
  | cons e rest ih => intro s u b h; exact ih _ u b (step_live s e u b h)

end AgentHacker.Work
