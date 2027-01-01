from app import security

# 由 Node.js scryptSync('sample-Pass-123', salt, 32) 產生，用來驗證與 AgentMonitor 的雜湊互通
NODE_HASH = "scrypt$00112233445566778899aabbccddeeff$c62a1b12d98f699d2cffef6516e6c8bd81a67e866f035642d6dfb7a5499f5b62"


def test_verifies_hash_made_by_agentmonitor_node():
    assert security.verify_hash("sample-Pass-123", NODE_HASH)
    assert not security.verify_hash("sample-pass-123", NODE_HASH)


def test_hash_roundtrip_and_format():
    h = security.hash_password("abcd")
    assert h.startswith("scrypt$") and len(h.split("$")) == 3
    assert security.verify_hash("abcd", h) and not security.verify_hash("abce", h)
    assert security.hash_password("abcd") != h  # 每次鹽不同


def test_invalid_hash_formats_rejected():
    for bad in [None, 123, "", "plain", "scrypt$zz$zz", "bcrypt$aa$bb", "scrypt$$"]:
        assert not security.verify_hash("x", bad)
        assert not security.is_valid_hash_format(bad)


def test_token_roundtrip_and_tamper():
    t = security.sign_token("k" * 32, 7, "stamp", 1, now=1000)
    assert security.read_token("k" * 32, t, now=1001) == {"uid": 7, "pv": "stamp", "exp": 1000 + 3600}
    assert security.read_token("k" * 32, t, now=1000 + 3601) is None  # 過期
    assert security.read_token("o" * 32, t, now=1001) is None  # 金鑰不同
    body, sig = t.split(".")
    assert security.read_token("k" * 32, body + "." + sig[:-2] + "AA", now=1001) is None  # 簽章被改
    assert security.read_token("k" * 32, "garbage", now=1001) is None
    assert security.read_token("k" * 32, None) is None
