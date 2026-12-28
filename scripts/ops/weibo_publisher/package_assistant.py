"""只导出微博助手运行文件。浏览器、个人资料和历史输出不入包。"""
from pathlib import Path
import shutil
import tempfile

ROOT = Path(__file__).resolve().parents[3]
OUTPUT = ROOT / "outputs/weibo-publisher"
DESKTOP = Path("desktop/workbench/weibo_publisher")
BACKEND = Path("backend/app/workbench/weibo_publisher")


def build():
    OUTPUT.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=OUTPUT) as temp:
        folder = Path(temp) / "微博助手"
        files = [BACKEND / name for name in ("browser.py", "capture_snapshot.py", "login_view.py", "merchant_verification.py")]
        files += [DESKTOP / name for name in ("local_assistant.py", "local_inventory.py", "chrome/collectionFilters.js", "chrome/gameScreen.js")]
        files += [p.relative_to(ROOT) for p in (ROOT / DESKTOP).glob("*.js")
                  if p.name not in {"panel.js", "collectionRun.js", "publishSchedule.js", "collectionSchedule.js"}]
        files.append(DESKTOP / "stateAdapter.mjs")
        for path in files:
            (folder / path).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / path, folder / path)
        shutil.copy(Path(__file__).with_name("微博助手.command"), folder)
        locked = (ROOT / "backend/requirements.lock.txt").read_text().splitlines(keepends=True)
        (folder / "requirements.txt").write_text("".join(
            line for line in locked if line.startswith(("playwright==", "websockets==", "greenlet==", "pyee==", "typing-extensions=="))))
        (folder / "使用说明.md").write_text((ROOT / DESKTOP / "README.md").read_text().split("## 本机 Chrome")[0])
        shutil.copytree(folder, OUTPUT / folder.name, dirs_exist_ok=True)
        shutil.make_archive(str(OUTPUT / folder.name), "zip", temp, folder.name)
        shutil.copytree(ROOT / DESKTOP / "chrome", OUTPUT / "只读采集插件", dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns(".*", "__pycache__"))
    print(OUTPUT / "微博助手/微博助手.command")


if __name__ == "__main__":
    build()
