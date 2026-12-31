#!/usr/bin/env python3
"""Local realm-ээс интернэтэд хандуулах realm үүсгэнэ: demo хэрэглэгч, хөгжүүлэлтийн client, local нууцгүй.

Хэрэглээ: PROVISIONER_SECRET=… realm.py <local realm.json> <гарах файл> <вэбийн хаяг>
"""
import json
import os
import sys

# Бусад client бүр хасагдана: шинээр нэмсэн хөгжүүлэлтийн client санамсаргүй нээгдэхгүй.
APPS = {"gps-web": "/*", "nomada-driver-app": "/m/*"}
PROVISIONER = "nomada-provisioner"


def public_realm(realm, web_url, secret):
    if len(secret) < 32:
        raise SystemExit("PROVISIONER_SECRET 32 тэмдэгтээс богино")
    clients = []
    for c in realm["clients"]:
        if c["clientId"] in APPS:
            local = [u for u in c["redirectUris"] if not u.startswith("http://localhost:3000/")]
            if local or c.get("directAccessGrantsEnabled"):
                raise SystemExit("%s: танигдаагүй тохиргоо" % c["clientId"])
            c["redirectUris"] = [web_url + APPS[c["clientId"]]]
            c["webOrigins"] = []
            clients.append(c)
        elif c["clientId"] == PROVISIONER:
            c["secret"] = secret
            clients.append(c)
    if len(clients) != 2:
        raise SystemExit("%s: апп эсвэл %s client алга" % (realm["realm"], PROVISIONER))
    keep = {c["clientId"] for c in clients}
    realm["clients"] = clients
    realm["users"] = [u for u in realm.get("users", []) if u.get("serviceAccountClientId") == PROVISIONER]
    scopes = realm.get("clientScopeMappings", {})
    for owner in list(scopes):
        scopes[owner] = [m for m in scopes[owner] if m.get("client") in keep or m.get("clientScope")]
    # Google Authenticator зэрэг олон апп SHA-256-г үл тоодог (ADR-0038).
    realm["otpPolicyAlgorithm"] = "HmacSHA1"
    left = json.dumps(realm).replace(web_url, "")
    for bad in ("localhost", "_local\"", "demo.local", "dev-cli"):
        if bad in left:
            raise SystemExit("%s: «%s» үлдсэн" % (realm["realm"], bad))
    return realm


if __name__ == "__main__":
    src, dst, web = sys.argv[1:4]
    with open(src, encoding="utf8") as f:
        out = public_realm(json.load(f), web, os.environ["PROVISIONER_SECRET"])
    fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
    with os.fdopen(fd, "w", encoding="utf8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
