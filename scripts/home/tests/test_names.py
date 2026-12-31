"""`infra/home`-ийн сервисийн нэр `infra/local`-ийнхтэй давхцахгүй: нэг сүлжээнд Docker хоёуланд нь тараана."""
import os
import re
import unittest

INFRA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "infra")


def services(path):
    with open(os.path.join(INFRA, path), encoding="utf8") as f:
        body = f.read().split("\nservices:\n", 1)[1]
    return set(re.findall(r"^  ([a-z0-9-]+):$", re.split(r"^\S", body, 1, re.M)[0], re.M))


class NamesTest(unittest.TestCase):
    def test_no_shared_service_name(self):
        home, local = services("home/compose.yaml"), services("local/compose.yaml")
        self.assertIn("home-keycloak", home)
        self.assertIn("keycloak", local)
        self.assertEqual(home & local, set())

    def test_router_uses_the_public_keycloak(self):
        with open(os.path.join(INFRA, "home", "router.conf.template"), encoding="utf8") as f:
            targets = set(re.findall(r"set \$\w+ ([\w-]+):\d+;", f.read()))
        self.assertEqual(targets, {"home-keycloak", "home-tiles", "centrifugo"})


if __name__ == "__main__":
    unittest.main()
