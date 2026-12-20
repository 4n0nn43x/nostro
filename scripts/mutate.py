"""Mutation checks: remove one defense at a time, run the facility tests, report which tests fail, restore.

    python3 scripts/mutate.py      # about 10 minutes; exits 1 if a mutation survives
"""
import pathlib, re, subprocess, sys
ROOT = pathlib.Path(__file__).resolve().parent.parent
FAC = ROOT / "contracts/facility/src/lib.rs"
FUND = ROOT / "contracts/fund/src/lib.rs"
M = [
    ("fund pre-authorizes the SAC clawback", FUND, re.compile(r"        e\.authorize_as_current_contract\(vec!\[\n            &e,\n            InvokerContractAuthEntry::Contract\(SubContractInvocation \{\n                context: ContractContext \{\n                    contract: shares\.clone\(\),.*?\]\);\n", re.S), ""),
    ("issuer_allows reads the freeze", FAC, re.compile(r"    !matches!\(\n        StellarAssetClient::new\(e, asset\)\.try_authorized\(who\),\n        Ok\(Ok\(false\)\)\n    \)"), "    let _ = (e, asset, who);\n    true"),
    ("resolve keeps a frozen borrower's shares pledged", FAC, re.compile(r"                    let cur = b\.collateral\.get\(asset\.clone\(\)\)\.unwrap_or\(0\);\n                    b\.collateral\.set\(asset\.clone\(\), cur \+ amt\);\n"), ""),
    ("AlreadySettled guard", FAC, re.compile(r"        if e\.storage\(\)\.persistent\(\)\.has\(&k\) \{\n            fail\(&e, Error::AlreadySettled\);\n        \}\n"), ""),
    ("clawback opens a margin call", FAC, re.compile(r"                if overdue \|\| debt > liq \{\n                    open_call\(&e, &borrower, &mut b, debt, liq, overdue\);\n                \}\n"), ""),
    ("only the asset admin claws back", FAC, re.compile(r"        sac\.admin\(\)\.require_auth\(\);\n"), ""),
    ("the facility claws back what it books", FAC, re.compile(r"        sac\.clawback\(&e\.current_contract_address\(\), &amount\);\n"), ""),
    ("a closed market lends only the after-hours share", FAC, re.compile(r"(valuation\(e, who, b, params\(e\)\.max_price_age\)\.1) \* usable / BPS"), r"\1"),
]
survived = 0
for name, f, pat, sub in M:
    src = f.read_text()
    new, n = pat.subn(sub, src, count=1)
    if n != 1:
        sys.exit(f"{name}: code not found, update the pattern")
    f.write_text(new)
    try:
        r = subprocess.run(["cargo", "test", "-p", "nostro-facility"], cwd=ROOT, capture_output=True, text=True)
        failed = re.findall(r"^test (\S+) \.\.\. FAILED", r.stdout, re.M)
        if not failed and r.returncode:
            failed = ["(build failed)"]
        survived += not failed
        print(f"{name}: {'caught by ' + ', '.join(x.split('::')[-1] for x in failed) if failed else 'SURVIVED'}", flush=True)
    finally:
        f.write_text(src)
print(f"{len(M) - survived} of {len(M)} mutations caught")
sys.exit(1 if survived else 0)
