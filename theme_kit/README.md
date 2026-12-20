# M95C+ MK2 2.4 寸左屏 TFT 开源主题打包工具 (`theme_kit`)

本目录仅包含**纯开源 Python 编解码与补丁脚本**，**不包含任何原厂/第三方 `.bin` 固件或版权图片素材**。

## 脚本说明
- `lzo_py.py`：纯 Python 实现的 `LZO1X` 解压/压缩器（无需安装 `python-lzo`）。
- `lzpi_codec.py`：九号组合屏 `LZPI`（`miniLZO` + `Adler32`、`RGB565` / `ARGB8565` ↔ `PNG`）双向编解码器。
- `unpack_theme.py`：导出明文固件中的全部 `LZPI` 贴图并做往返重压校验。
  ```bash
  python unpack_theme.py <plain_fw.bin> dump/out_dir
  ```
- `build_hachiware_theme.py`：示例主题构建脚本（蓝白配色方案）：
  - 替换 `236×94` 主插画与 `236×47` 速度条（放入 `art/` 目录）；
  - 原地重着色 `LZPI` 贴图、未压缩 `LVGL` 大小数字与小数点位图；
  - 原地修改嵌入式 `PNG` 的 `PLTE` 调色板（0 字节增长）；
  - 可选传入原厂 `stock341.plain.bin` 恢复 `STATUS` / 蓝牙 / `ABS` / `TCS` / `4G` / `GPS` 原厂配色；
  - 在空闲代码洞注入 Thumb-2 补丁，将 `NOS READY 100%` 栏实时绑定至协议虚拟地址 `0x00882201` (`nitrogen_status`)；
  - 输出明文及 `NinebotTEA` 加密包。

## 免责声明
- 仅供个人学习研究与桌面仿真测试。
- 刷写实车时仅限组合屏左屏 **TFT (`0x23`)**，严禁跨车型刷写右屏 **DIS (`0x01`)**，刷前务必使用 `Ninebot Blue Pro` 备份原厂底包。
