# POST /prove {"files": {name: text}, "runs": [{"claim": str, "argv": [...]}]}
# writes the files to a fresh directory, runs `cedar <argv>` for each claim
# ("$DIR" in argv is that directory) and answers {"results": [{claim,
# verified, ms, output}]}. Reachable only through the API's service binding.
import json, os, re, subprocess, tempfile, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

NAME = re.compile(r"^[a-z0-9.-]{1,64}$")

def prove(body):
    files, runs = body.get("files", {}), body.get("runs", [])
    if len(files) > 20 or len(runs) > 40:
        raise ValueError("too many files or claims")
    with tempfile.TemporaryDirectory() as d:
        for name, text in files.items():
            if not NAME.match(name) or len(text) > 200_000:
                raise ValueError(f"bad file {name!r}")
            with open(os.path.join(d, name), "w") as f:
                f.write(text)
        results = []
        for r in runs:
            argv = [a.replace("$DIR", d) for a in r["argv"]]
            if not argv or argv[0] != "symcc":
                raise ValueError("only cedar symcc runs here")
            t = time.time()
            try:
                p = subprocess.run(["cedar", *argv], capture_output=True, text=True, timeout=30)
                out = p.stdout + p.stderr
            except subprocess.TimeoutExpired:
                out = "timed out after 30 s"
            results.append({"claim": r["claim"], "verified": ": VERIFIED" in out, "ms": round((time.time() - t) * 1000), "output": out[-4000:]})
        return {"results": results}

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            if self.path != "/prove":
                raise ValueError("POST /prove")
            n = int(self.headers.get("Content-Length", "0"))
            if n > 1_000_000:
                raise ValueError("body too large")
            reply, status = prove(json.loads(self.rfile.read(n))), 200
        except Exception as e:  # any bad request is answered, never crashes the server
            reply, status = {"error": str(e)}, 400
        data = json.dumps(reply).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"prover")

ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
