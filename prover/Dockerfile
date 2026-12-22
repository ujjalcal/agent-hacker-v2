# The prover: Cedar's symbolic analyzer (SymCC) and the cvc5 solver, behind a
# small server that runs `cedar symcc` on the claims the API sends.
FROM rust:1-bookworm AS cedar
RUN cargo install cedar-policy-cli --version 4.16.0 --locked --root /out

FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends cvc5 python3 && rm -rf /var/lib/apt/lists/*
COPY --from=cedar /out/bin/cedar /usr/local/bin/cedar
COPY server.py /server.py
ENV CVC5=/usr/bin/cvc5
EXPOSE 8080
CMD ["python3", "/server.py"]
