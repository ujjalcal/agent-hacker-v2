// The prover Worker: one container (cedar + cvc5), started on demand and
// stopped after 5 idle minutes. No public address; the API reaches it through
// a service binding (PROVER) to check each trust file before saving it.
import { Container, getContainer } from "@cloudflare/containers";

export class Prover extends Container {
  defaultPort = 8080;
  sleepAfter = "5m";
}

export default {
  fetch(req: Request, env: { PROVER: DurableObjectNamespace<Prover> }) {
    return getContainer(env.PROVER, "prover").fetch(req);
  },
};
