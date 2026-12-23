/-
One article per topic per day, proved for every order of writes.

Model of the article limit (core/rules/limits.ts, decided in
core/rules/publish.catala_en). Only counted articles are modelled (an
Update or a Deep dive dated from 24 Dec): Highlights, Conclusions and the
Weekly are exempt and never take part.
- An article has a slug, the day in its slug, and its run's topic tags.
- Two articles clash when they are different slugs on the same day sharing
  a tag.
- Every write that makes an article live (a direct submit, or a review that
  accepts one, which runs the rules again against the live data) replaces
  any live article with the same slug (a revision), and is refused when the
  new one clashes with a live article. The API makes writes one at a time:
  each commits only if the data is unchanged since it was checked.

Theorem: then no two live articles ever clash, whatever the order of
submits, revisions and reviews.
-/
namespace AgentHacker.Topic

structure Art where
  slug : Nat
  day : Nat
  tags : List Nat

/-- Different slugs, the same day, a shared tag. -/
def clash (a b : Art) : Bool :=
  a.slug != b.slug && a.day == b.day && a.tags.any (fun t => b.tags.contains t)

/-- The live articles other than `a`'s earlier version. -/
def others (live : List Art) (a : Art) : List Art := live.filter (fun b => b.slug != a.slug)

/-- One write: live if it clashes with nothing, replacing its earlier version; otherwise refused. -/
def write (live : List Art) (a : Art) : List Art :=
  if (others live a).all (fun b => !clash a b) then a :: others live a else live

/-- Every order of writes, from no articles. -/
def writes : List Art → List Art → List Art
  | live, [] => live
  | live, a :: as => writes (write live a) as

/-- No two live articles clash. -/
def NoClash (live : List Art) : Prop := live.Pairwise (fun a b => clash a b = false)

theorem write_ok (live : List Art) (a : Art) (h : NoClash live) : NoClash (write live a) := by
  unfold write
  split
  · rename_i hall
    refine List.pairwise_cons.mpr ⟨?_, List.Pairwise.filter _ h⟩
    intro b hb
    have := List.all_eq_true.mp hall b hb
    simpa using this
  · exact h

theorem writes_ok : ∀ (as live : List Art), NoClash live → NoClash (writes live as) := by
  intro as
  induction as with
  | nil => intro live h; exact h
  | cons a rest ih => intro live h; exact ih (write live a) (write_ok live a h)

/-- From no articles: no two live articles ever share a day and a topic tag. -/
theorem one_per_topic (as : List Art) : NoClash (writes [] as) :=
  writes_ok as [] List.Pairwise.nil

end AgentHacker.Topic
