# Ninebot Blue Pro (`ninebot-blue-pro`)

面向九号（Ninebot / Segway）电动车的 **Web Bluetooth 单任务分级刷写、原厂备份保险箱与综合调试平台**（零构建依赖，支持桌面端与手机大字触控，GitHub Pages 直接可用）。

---

## 一、界面结构（两栏 / 手机端两层）

顶部统一连接认证后，页面精简为**左安全 / 右灯条与高级**双栏布局（手机端自动折叠为上下两层）：

- **左栏（🟢 安全区）**：常驻显示「单独刷左屏 TFT (`0x23`)」，支持本地刷入自定义全彩主题/电压面板（如小八蓝白主题 / EVA02 / `power_panel_v17`）及在线恢复原厂 TFT v341，无死车风险。
- **右栏（💡 灯条控制 & 高级模块）**：默认打开无风险的「把手 RGB 灯条控制」，上方胶囊标签切换 `🟠 右屏 DIS`、`🔴 其它/隔离区`、`🔋 电池 BFG`、`📦 备份/救砖`、`🛠️ 寄存器/日志`。
- **附带开源主题工具 (`theme_kit/`)**：[theme_kit/README.md](theme_kit/README.md)（纯 Python 脚本：`lzo_py.py`、`lzpi_codec.py`、`unpack_theme.py`、`build_hachiware_theme.py`），**不包含任何闭源 `.bin` 固件或版权素材**。

### 功能模块说明

1. **🔋 电池计量 BFG (`0x10`)**
   - 整合原 `Ninebot-BFG` 与 `NinebotDebug-web`：读取当前 Profile、电压、容量、SOC、DIS `0x92 / 0x3D`；
   - 支持 `48V / 60V / 72V` 与 16 档容量写入（含 `N` 开头 SN 安全拦截与 2.4 秒写后回读校验）以及 JSON 配置备份/恢复。
2. **📦 原厂备份保险箱 (`IndexedDB`)**
   - **整车参数快照**：连车后一键提取并持久化保存 BFG (`0x00 / 0x02 / 0x1C`)、DIS (`0x1A / 0x3D / 0x92`) 与 TFT (`0x23:0x1A`)，支持一键恢复 BFG 原厂配置。
   - **原厂固件 `.bin` 保险箱**：由于九号 BLE 协议只支持单向写入固件、不支持从车里读出完整 DIS/TFT Flash，保险箱支持「① 一键联网校验并缓存官方原厂包」与「② 手动上传自备原厂 `.bin` 按车 SN 绑定保存」，刷写异常时即使地库断网也能随时一键调取刷回。
3. **🟢 安全操作区：组合屏左 TFT (`0x23`)** —— **单次确认**
   - **适用范围**：D / D3X 系列组合屏（`AB.07.22.00.0012`：M95C+ MK2 / M+ MK2 / MZ MIX 24 / F2Z / FZ / N3 / C+ / Q 等左侧 2.4 寸半彩小屏）。
   - **安全机制**：仅操作 `TFT (0x23)` 通道，不影响右侧 `DIS (0x01)` 与整车动力自检。支持在线拉取「原厂 TFT v341 恢复包」兜底；导入本地功率/电压面板（如 `power_panel_v17`）时强制校验前 8 字节指纹必须为 `57 92 41 B2 52 9D 00 0D`（1.79MB 级），严防误刷 4MB 全彩大屏或 DIS 固件。
4. **🟠 危险操作区：右 DIS 主仪表 (`0x01`)** —— **带原厂救砖包车型 · 单次确认**
   - **条件筛选**：`DIS (0x01)` 直接参与整车控制器通信与上电自检，刷错会导致无法开机成砖！因此本区**仅收录同时具备原厂恢复/救砖包的 5 款车型**：
     - `MZ MIX 2024 (0WDA)` · `MZ3 30 (4LDA/4LDB)` · `Mmax2 110P (1RDA/1RDF)` · `MZ MIX 25 (2PDE)` · `F2z 110 MAX (0KDK)`
   - 连车后若检测到车辆 SN（例如 `2QDB` M95C+ MK2）不在上述 5 款之列，将自动禁用本区跨车型刷写。
5. **🔴 未知操作区：独立隔离自选刷写** —— **强制两次确认**
   - 专门隔离无预设方案或未知车型的本地自定义 `.bin` 文件；自动解析体积、前 8 字节硬件平台指纹、IAP CRC32 与 SHA-256；必须完成 **第 1 次核对锁定 + 第 2 次最终确认** 两次显式交互后才会执行写入。
6. **🛠️ 灯光 / 寄存器 / 日志**
   - 搬运 `NinebotDebug-web` 的 Handle `142 / 157` 把手 RGB 灯条控制；
   - 提供 `0x01 DIS` / `0x10 BFG` / `0x23 TFT` 寄存器只读调试台、一键批量摸底、手工 `5A A5` 明文发帧与原始 BLE 收发日志导出。

---

## 二、12 大硬件平台前 8 字节指纹参考（本地文件校验内置）

| 前 8 字节指纹 (Hex) | 目标板卡 | 硬件平台归属 |
| :--- | :--- | :--- |
| `57 92 41 B2 52 9D 00 0D` | `0x23` (TFT) | D/D3X 组合屏左侧 2.4 寸半彩小屏 (Z019 / F2Z 1.79MB) |
| `A2 B5 79 C7 F2 3F DB AF` | `0x23` (TFT) | 全彩智驾大屏 TFT (MZ3 / E80MK2 4MB 级，**严禁与组合屏混刷**) |
| `F3 9A 66 C0 80 C7 1D 66` | `0x01` (DIS) | MZ MIX 2024 (WMDLB v601) / F2Z 救砖 DIS |
| `01 19 B5 87 C9 D6 82 6A` | `0x01` (DIS) | MZ MIX 25 / MZMAX 2025 DIS |
| `59 78 39 F9 D2 BC C7 AC` | `0x01` (DIS) | MMAX2 110P / MMAX110 MK2 DIS |
| `36 1B B5 B8 3D D9 0D 06` | `0x01` (DIS) | FZ330 / FZ3 110 DIS |
| `07 1C 5B A1 E8 69 2A E6` | `0x01` (DIS) | MZ3 30 DIS |
| `DD 5D 30 8A 44 50 49 F5` | `0x01` (DIS) | CZ90 DIS |
| `7D A3 02 E4 93 03 66 D9` | `0x01` (DIS) | F2Z v865 DIS |
| `4A 56 A8 D6 98 BE 91 03` | `0x01` (DIS) | F2Z 110 MAX 2401 DIS |
| `E3 60 F5 57 EB DF 9C F2` | `0x01` (DIS) | F90M DIS (~100KB) |
| `91 A9 AA 2F 21 E2 3B B6` | `0x01` (DIS) | NZMIX DIS (~100KB) |

---

## 三、原作者与开源致谢 (MIT License)

| 项目名称 | 原作者 / 仓库 | 引用内容 |
| :--- | :--- | :--- |
| **NinebotDebug** | [EVWD1337/NinebotDebug](https://github.com/EVWD1337/NinebotDebug)（恶世） | 上游 Android BLE 协议、Encryption2 握手、RGB 灯条与 IAP 刷写规范及 MIT 固件镜像 |
| **NinebotDebug-web** | [yangslhappy/NinebotDebug-web](https://github.com/yangslhappy/NinebotDebug-web) | Web Bluetooth TypeScript 协议层、SN 车型识别表与在线校验下载机制 |
| **Ninebot-BFG-Calibration** | [sunce66666666/Ninebot-BFG-Calibration](https://github.com/sunce66666666/Ninebot-BFG-Calibration) | BFG 16 档容量表与 0x10 寄存器标定逻辑 |
| **Ninebot-BFG** | [DongAier/Ninebot-BFG](https://github.com/DongAier/Ninebot-BFG) | 计量模块电压/容量标定与安全校验思路 |
