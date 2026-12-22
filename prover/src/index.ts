// The prover Worker: one container (cedar + cvc5, server.py), started on the
// first request and stopped after 5 idle minutes. No public address; the API
// reaches it through a service binding (PROVER) to prove each trust file.
import { DurableObject } from "cloudflare:workers";

const PORT = 8080;
const IDLE_MS = 5 * 60 * 1000;

// The Durable Object container API (scheduling_policy = "durable_object").
type Box = {
  running: boolean;
  images: { base: unknown };
  start(o: { image: unknown; instance: string; enableInternet: boolean }): void;
  setInactivityTimeout(ms: number): Promise<void>;
  getTcpPort(port: number): Fetcher;
};

export class Prover extends DurableObject {
  private starting: Promise<void> | undefined;
  private get box() {
    return (this.ctx as unknown as { container: Box }).container;
  }

  async fetch(req: Request): Promise<Response> {
    this.starting ??= this.start().finally(() => (this.starting = undefined));
    await this.starting;
    const url = new URL(req.url);
    return this.box.getTcpPort(PORT).fetch(new Request(`http://container${url.pathname}`, req));
  }

  private async start() {
    const box = this.box;
    if (!box.running) box.start({ image: box.images.base, instance: "basic", enableInternet: false });
    await box.setInactivityTimeout(IDLE_MS);
    for (let i = 0; i < 150; i++) {
      try {
        const r = await box.getTcpPort(PORT).fetch("http://container/health", { signal: AbortSignal.timeout(1000) });
        await r.body?.cancel();
        if (r.ok) return;
      } catch {
        // not listening yet
      }
      await new Promise((ok) => setTimeout(ok, 200));
    }
    throw new Error(`the prover container did not start on port ${PORT}`);
  }
}

export default {
  fetch(req: Request, env: { PROVER: DurableObjectNamespace<Prover> }) {
    return env.PROVER.getByName("prover").fetch(req);
  },
};
