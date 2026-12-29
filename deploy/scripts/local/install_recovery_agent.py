"""用 /usr/bin/python3 -I -B 运行，为当前登录的 Mac 用户安装联合备份拉取任务。"""
import os
import plistlib
import shutil
import subprocess
from pathlib import Path

LABEL = "com.heijin-erp.recovery-pull"


def main():
    os.umask(0o077)
    domain = f"gui/{os.getuid()}"
    support = Path.home() / "Library/Application Support/HeijinRecovery"
    dest = support / "pull_recovery_points.py"
    agents = Path.home() / "Library/LaunchAgents"
    plist = agents / (LABEL + ".plist")
    if any(p.is_symlink() for p in (support, dest, plist)) or any(p.exists() for p in (dest, plist)):
        raise SystemExit("Existing installation or path conflict")
    subprocess.run(["/bin/launchctl", "print", domain], stdout=subprocess.DEVNULL, check=True)
    support.mkdir(mode=0o700, parents=True, exist_ok=True)
    agents.mkdir(mode=0o700, parents=True, exist_ok=True)
    shutil.copyfile(Path(__file__).with_name(dest.name), dest)
    dest.chmod(0o600)
    job = dict(Label=LABEL, ProgramArguments=["/usr/bin/python3", "-I", "-B", str(dest)],
               RunAtLoad=True, StartInterval=1800, StartCalendarInterval={"Hour": 3, "Minute": 35},
               ProcessType="Background", LowPriorityIO=True, Umask=0o077)
    with plist.open("xb") as stream:
        plistlib.dump(job, stream)
    subprocess.run(["/usr/bin/plutil", "-lint", str(plist)], check=True)
    subprocess.run(["/bin/launchctl", "bootstrap", domain, str(plist)], check=True)


if __name__ == "__main__":
    main()
