#!/usr/bin/env bash
# Generates a throwaway CA + server cert + two client certs (Operator,
# Viewer) for the mbaps (MODBUS/TCP Security) demo server
# (../src/secureModbusServer.js). Not for any real use — self-signed,
# no revocation, 1-year validity, generated fresh by whoever runs this.
#
# The mbaps spec (MB-TCP-Security-v36) puts the client's authorization
# Role in a custom x.509v3 certificate extension (OID
# 1.3.6.1.4.1.50316.802.1). Node's built-in tls/crypto module has no way
# to read an arbitrary custom OID extension without a third-party ASN.1
# parser, so this demo carries the Role in the certificate's standard
# Organizational Unit (OU) field instead — see secureModbusServer.js's
# module doc for the full reasoning. Everything else (mutual TLS, X.509v3
# client certs, role read from a certificate field) is the real mechanism.
set -euo pipefail
cd "$(dirname "$0")"

DAYS=365

echo "== CA =="
openssl ecparam -name prime256v1 -genkey -noout -out ca.key
openssl req -x509 -new -key ca.key -sha256 -days "$DAYS" -out ca.crt \
  -subj "/O=VirtuaPlant Web Demo CA/CN=VirtuaPlant Web Demo Root CA"

echo "== Server (localhost) =="
openssl ecparam -name prime256v1 -genkey -noout -out server.key
openssl req -new -key server.key -out server.csr \
  -subj "/O=VirtuaPlant Web/CN=localhost"
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial \
  -days "$DAYS" -sha256 -out server.crt \
  -extfile <(printf "subjectAltName=DNS:localhost,IP:127.0.0.1")
rm -f server.csr

gen_client() {
  local role="$1"
  echo "== Client: $role =="
  openssl ecparam -name prime256v1 -genkey -noout -out "${role,,}.key"
  openssl req -new -key "${role,,}.key" -out "${role,,}.csr" \
    -subj "/O=VirtuaPlant Web/OU=${role}/CN=${role} client"
  openssl x509 -req -in "${role,,}.csr" -CA ca.crt -CAkey ca.key -CAcreateserial \
    -days "$DAYS" -sha256 -out "${role,,}.crt"
  rm -f "${role,,}.csr"
}

gen_client "Operator"
gen_client "Viewer"

rm -f ca.srl
echo
echo "Done. Generated: ca.crt, server.{key,crt}, operator.{key,crt}, viewer.{key,crt}"
echo "(all *.key/*.crt in this directory are gitignored — regenerate anytime with this script)"
