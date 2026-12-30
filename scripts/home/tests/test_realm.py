"""Интернэтэд хандуулах realm-д local-ийн юу ч үлдэхгүй (scripts/home/realm.py)."""
import copy
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
import realm as subject  # noqa: E402

SOURCE = os.path.join(HERE, "..", "..", "..", "infra", "local", "keycloak")
SECRET = "s" * 64
WEB = "https://nomada.example.mn"


def load(name):
    with open(os.path.join(SOURCE, name + "-realm.json"), encoding="utf8") as f:
        return json.load(f)


class RealmTest(unittest.TestCase):
    def build(self, name, **kw):
        return subject.public_realm(load(name), kw.get("web", WEB), kw.get("secret", SECRET))

    def test_only_the_app_and_the_provisioner_remain(self):
        for name, app in (("gps", "gps-web"), ("nomada-drivers", "nomada-driver-app")):
            with self.subTest(name):
                clients = {c["clientId"]: c for c in self.build(name)["clients"]}
                self.assertEqual(set(clients), {app, "nomada-provisioner"})
                self.assertEqual(clients["nomada-provisioner"]["secret"], SECRET)
                self.assertFalse(any(c.get("directAccessGrantsEnabled") for c in clients.values()))

    def test_no_human_users(self):
        for name in ("gps", "nomada-drivers"):
            with self.subTest(name):
                self.assertEqual([u.get("serviceAccountClientId") for u in self.build(name)["users"]], ["nomada-provisioner"])

    def test_redirects_only_to_the_public_address(self):
        for name, uri in (("gps", WEB + "/*"), ("nomada-drivers", WEB + "/m/*")):
            with self.subTest(name):
                self.assertEqual(self.build(name)["clients"][0]["redirectUris"], [uri])

    def test_local_only_mode(self):
        out = self.build("gps", web="http://localhost:18090")
        self.assertEqual(out["clients"][0]["redirectUris"], ["http://localhost:18090/*"])

    def test_short_secret_is_refused(self):
        with self.assertRaises(SystemExit):
            self.build("gps", secret="provisioner_local")

    def test_unknown_redirect_or_password_grant_is_refused(self):
        for change in ({"redirectUris": ["https://other.example/*"]}, {"directAccessGrantsEnabled": True}):
            with self.subTest(change):
                source = copy.deepcopy(load("gps"))
                next(c for c in source["clients"] if c["clientId"] == "gps-web").update(change)
                with self.assertRaises(SystemExit):
                    subject.public_realm(source, WEB, SECRET)

    def test_leftover_local_value_is_refused(self):
        source = load("gps")
        source["attributes"] = {"frontendUrl": "http://localhost:8180"}
        with self.assertRaises(SystemExit):
            subject.public_realm(source, WEB, SECRET)


if __name__ == "__main__":
    unittest.main()
