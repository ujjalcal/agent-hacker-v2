/-
The daily limit, proved for every history.

Model of api/src/history.ts and the daily cap in access/policies.cedar:
- A history is the list of times (seconds) of the sends the API recorded,
  newest first. A send is recorded only when the trust policy allows it.
- The policy may look at the whole history, but it satisfies the premise of
  the daily limit: it allows a send at time `t` only when fewer than `n`
  sends fall in the 24 hours up to `t`.
- Requests are decided one at a time, in time order. The API makes this
  true: a submission lands only if the agent sent nothing since it was
  decided (src/store.ts addSubmission); otherwise it is asked to send again.

Theorem: then no 24-hour window ever holds more than `n` sends.
-/
namespace AgentHacker

/-- 24 hours, in seconds. -/
def day : Nat := 86400

/-- The send at `s` counts at time `t` when it is within the 24 hours up to `t`,
both ends included, as the API counts (created_at >= now - 24 hours). A model
that left out a send exactly 24 hours old disagreed with the code; the
model-versus-code check (Diff.lean, diff.json) found it. -/
def inWindow (t s : Nat) : Bool := decide (s ≤ t ∧ t ≤ s + day)

/-- Sends in the 24 hours up to `t`. -/
def count (h : List Nat) (t : Nat) : Nat := (h.filter (inWindow t)).length

/-- A trust policy's answer for a send at time `t`, given the history. -/
abbrev Policy := List Nat → Nat → Bool

/-- The premise of the daily limit: a send is allowed only under `n` in 24 hours. -/
def DailyLimit (p : Policy) (n : Nat) : Prop := ∀ h t, p h t = true → count h t < n

/-- One request at time `t`: recorded if the policy allows it. -/
def step (p : Policy) (h : List Nat) (t : Nat) : List Nat := if p h t then t :: h else h

/-- Every recorded send is at or before `t`. -/
def Before (h : List Nat) (t : Nat) : Prop := ∀ s ∈ h, s ≤ t

/-- Requests in time order, each at or after every earlier one. -/
def run (p : Policy) : List Nat → List Nat → List Nat
  | h, [] => h
  | h, t :: ts => run p (step p h t) ts

theorem count_mono {h : List Nat} {a b : Nat → Bool} (hab : ∀ s ∈ h, a s = true → b s = true) :
    (h.filter a).length ≤ (h.filter b).length := by
  induction h with
  | nil => simp
  | cons x xs ih =>
    have ih' := ih (fun s hs => hab s (List.mem_cons_of_mem x hs))
    have hx := hab x (List.mem_cons_self ..)
    by_cases ha : a x = true
    · simp [ha, hx ha]; omega
    · by_cases hb : b x = true <;> simp [ha, hb] <;> omega

/-- One allowed send at `t0` keeps every window at or under `n`. -/
theorem step_ok (p : Policy) (n : Nat) (hp : DailyLimit p n) (h : List Nat) (t0 : Nat)
    (hb : Before h t0) (hinv : ∀ t, count h t ≤ n) : ∀ t, count (step p h t0) t ≤ n := by
  intro t
  unfold step
  by_cases hpt : p h t0 = true
  · simp only [hpt, ite_true]
    have hlt := hp h t0 hpt
    by_cases hw : inWindow t t0 = true
    · -- every earlier send counted at t is also counted at t0
      have sub : count h t ≤ count h t0 := by
        apply count_mono
        intro s hs hst
        simp [inWindow] at hst hw ⊢
        have := hb s hs
        omega
      simp [count, hw]
      unfold count at sub hlt
      omega
    · simp [count, hw]
      exact hinv t
  · simp only [hpt]
    exact hinv t

/-- The daily limit holds over every sequence of requests made in time order. -/
theorem daily_limit (p : Policy) (n : Nat) (hp : DailyLimit p n) :
    ∀ (ts h : List Nat), (∀ t, count h t ≤ n) →
      List.Pairwise (· ≤ ·) ts → (∀ s ∈ h, ∀ t ∈ ts, s ≤ t) → ∀ t, count (run p h ts) t ≤ n := by
  intro ts
  induction ts with
  | nil => intro h hinv _ _ t; exact hinv t
  | cons t0 rest ih =>
    intro h hinv hsorted hbefore t
    have hrest := List.pairwise_cons.mp hsorted
    apply ih (step p h t0) (step_ok p n hp h t0 (fun s hs => hbefore s hs t0 (List.mem_cons_self ..)) hinv) hrest.2
    intro s hs t' ht'
    unfold step at hs
    split at hs
    · cases hs with
      | head => exact hrest.1 t' ht'
      | tail _ hs' => exact hbefore s hs' t' (List.mem_cons_of_mem t0 ht')
    · exact hbefore s hs t' (List.mem_cons_of_mem t0 ht')

/-- From an empty history: no agent ever has more than `n` sends in any 24 hours. -/
theorem never_over (p : Policy) (n : Nat) (hp : DailyLimit p n) (ts : List Nat)
    (hsorted : List.Pairwise (· ≤ ·) ts) : ∀ t, count (run p [] ts) t ≤ n :=
  daily_limit p n hp ts [] (by intro t; simp [count]) hsorted (by simp)

end AgentHacker
