"""
极简 .env 加载器（零依赖）。

背景：项目此前没有 python-dotenv，导致本地写 backend/.env 不会生效，
只有系统环境变量才被读到，容易误判"配置已填但没起作用"。

行为约定：
- 只在该变量**尚未存在**时写入（setdefault），因此显式 export 的环境变量优先级更高；
- 文件不存在时静默跳过（Render 等平台用平台环境变量，不依赖此文件）；
- 不覆盖已有值，不抛异常，避免影响启动。
"""

import os
from typing import Optional


def load_dotenv(path: Optional[str] = None) -> int:
    """加载 .env 到 os.environ，返回成功注入的条目数。"""
    if path is None:
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
    if not os.path.isfile(path):
        return 0

    count = 0
    try:
        with open(path, "r", encoding="utf-8") as f:
            for raw in f:
                line = raw.strip()
                if not line or line.startswith("#"):
                    continue
                if line.startswith("export "):
                    line = line[7:].strip()
                if "=" not in line:
                    continue
                key, _, value = line.partition("=")
                key = key.strip()
                value = value.strip().strip('"').strip("'")
                if not key:
                    continue
                if key not in os.environ:
                    os.environ[key] = value
                    count += 1
    except Exception as e:  # 配置文件问题不应阻断启动
        print(f"[env] 读取 {path} 失败（已忽略）：{e}")
        return count
    return count
