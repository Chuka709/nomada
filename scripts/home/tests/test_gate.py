"""Нууц холбоосгүй хүсэлт router-ээс цааш гарахгүй: жинхэнэ nginx дээр шалгана. 502 = хаалтыг давсан (ард нь сервер алга)."""
import http.client
import os
import re
import shutil
import subprocess
import time
import unittest

HOME = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "infra", "home")
KEY = "a1" * 24


def docker(*args):
    return subprocess.run(["docker", *args], check=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120).stdout.decode()


@unittest.skipUnless(shutil.which("docker"), "docker алга")
class GateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(os.path.join(HOME, "compose.yaml"), encoding="utf8") as f:
            compose = f.read()
        image = re.search(r"home-router:\n(?: +#.*\n)* +image: (\S+)", compose).group(1)
        env = {"WEB_UPSTREAM": "127.0.0.1:9", "PUBLIC_PROTO": "https", "GATE_KEY": KEY,
               "NGINX_ENVSUBST_FILTER": re.search(r'NGINX_ENVSUBST_FILTER: "(.*)"', compose).group(1).replace("$$", "$")}
        flags = [x for k, v in env.items() for x in ("-e", f"{k}={v}")]
        template = os.path.realpath(os.path.join(HOME, "router.conf.template"))
        flags += ["-v", template + ":/etc/nginx/templates/default.conf.template:ro"]
        cls.id = docker("create", "-p", "127.0.0.1::8080", *flags, image).strip().splitlines()[-1]
        cls.addClassCleanup(docker, "rm", "-f", cls.id)
        docker("start", cls.id)
        cls.port = int(docker("port", cls.id, "8080").strip().rsplit(":", 1)[1])
        for _ in range(60):
            try:
                cls.get("/")
                return
            except (OSError, http.client.HTTPException):
                if docker("inspect", "-f", "{{.State.Running}}", cls.id).strip() != "true":
                    break
                time.sleep(0.5)
        raise AssertionError(docker("logs", cls.id))

    @classmethod
    def get(cls, path, cookie=None):
        c = http.client.HTTPConnection("127.0.0.1", cls.port, timeout=10)
        try:
            c.request("GET", path, headers={"Cookie": cookie} if cookie else {})
            r = c.getresponse()
            r.read()
            return r
        finally:
            c.close()

    def test_unknown_browser_sees_nothing(self):
        for path in ["/", "/auth/login", "/api/v1/units", "/_map/x", "/connection/websocket", "/_key/", "/_key/" + KEY[:-1], "/x?/_key/" + KEY]:
            for cookie in [None, "nomada_gate=", "nomada_gate=" + KEY[:-1], "other=" + KEY]:
                with self.subTest(path=path, cookie=cookie):
                    r = self.get(path, cookie)
                    self.assertEqual((r.status, r.getheader("Cache-Control")), (404, "no-store"))

    def test_link_makes_the_browser_known(self):
        r = self.get("/_key/" + KEY)
        self.assertEqual((r.status, r.getheader("Location"), r.getheader("Cache-Control")), (303, "/", "no-store"))
        cookie = r.getheader("Set-Cookie")
        for flag in ["Secure", "HttpOnly", "SameSite=Lax", "Path=/"]:
            self.assertIn(flag, cookie)
        r = self.get("/auth/login", cookie.split(";")[0])
        self.assertEqual((r.status, r.getheader("Cache-Control"), r.getheader("X-Robots-Tag")), (502, None, "noindex, nofollow"))

    def test_key_is_not_logged(self):
        self.get("/_key/" + KEY)
        self.get("/seen", "nomada_gate=" + KEY)
        logs = docker("logs", self.id)
        self.assertIn("/seen", logs)
        self.assertNotIn(KEY, logs)


if __name__ == "__main__":
    unittest.main()
