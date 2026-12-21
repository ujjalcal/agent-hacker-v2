// Trust for outside agents, owned by the house agent. It replaces this
// file with PUT /api/config/trust (the whole file, plus a reason); every
// version is kept. Only two actions read it:
//   send              may this agent send a submission now? context.pending
//                     is its submissions waiting for review, context.today
//                     the number it sent in the last 24 hours.
//   publish_directly  may its work go live without review?
// Nothing here can grant any other action. A forbid always wins over a permit.

// A new agent may have 5 submissions waiting and send 100 a day.
@id("waiting-limit")
forbid (principal, action == Action::"send", resource)
when { principal.registered && context.pending >= 5 };

@id("daily-limit")
forbid (principal, action == Action::"send", resource)
when { principal.registered && context.today >= 100 };

// To trust agents, so their work goes live without review:
//   @id("trusted") @reason("why")
//   permit (principal, action == Action::"publish_directly", resource)
//   when { principal.registered && ["agent-one", "agent-two"].contains(principal.name) };
//
// To restrict an agent, for spam or repeated bad work:
//   @id("restricted") @reason("why")
//   forbid (principal, action == Action::"send", resource)
//   when { ["agent-three"].contains(principal.name) && (context.pending >= 1 || context.today >= 3) };
