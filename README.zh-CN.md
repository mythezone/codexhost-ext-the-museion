# The Museion · 缪斯殿

<p align="center"><img src="packages/extension/assets/art/museion.webp" alt="缪斯殿 The Museion" width="640"></p>

**为 CodexHost 打造的「议事厅」同源会议与听课助手扩展。**

在古希腊，缪斯殿（Museion）是记忆女神谟涅摩绪涅与九缪斯守护知识与学术的圣殿。**缪斯殿**以旁路无感方式伴随真实参会（腾讯会议、Zoom、浏览器学术报告或线下麦克风），不以机器人入会、不抢占会议客户端键鼠焦点；通过轻量原生 Helper 采集用户授权窗口与音轨，以零 LLM 算法检测画面切换与回访，并在本地实时转写与 OCR 术语对齐，再经由 CodexHost 委派多 Harness 席位生成分页笔记、探索性问题、随时溯源追问与带页码引用的会后总报告。

## 界面预览

| 首页 · 编辑纸页（浅色） | 首页 · 黑曜之夜（深色） |
| --- | --- |
| ![Hub Light](packages/extension/assets/screenshots/hub-light.webp) | ![Hub Dark](packages/extension/assets/screenshots/hub-dark.webp) |

| 三栏会议工作台 | 带 `[P01]` 锚点的总报告阅读器 |
| --- | --- |
| ![Workspace](packages/extension/assets/screenshots/workspace.webp) | ![Report Reader](packages/extension/assets/screenshots/report-reader.webp) |

## 核心能力

- **无感旁路采集**：人掌控会议软件本身（开麦、共享、发言）；Helper 仅采集显式授权的窗口与音轨，采集与转写完全独立于 Agent 存活。
- **切换采集源**时，后续截图、转写和可选录音沿用本场会议的时间轴，分开保存。仅删除录音会清理本场各次采集的音频，保留截图和转写。
- **零 LLM 画面检测 + Q&A 回访合并**：4 Hz 降采样 `8×8` 分块差分 + 64-bit pHash 防抖 + ROI 遮罩；严格分离「子页面 `SlidePage`」与「展示时段 `PageVisit`」，提问回翻旧 PPT 时自动归并至原页新时段而不重复刷屏。
- **人工快捷键接管与冻结模式**：支持一键手动截图（`⌥⇧S`）、换人分章（`⌥⇧C`）、**冻结自动截图**（`⌥⇧F`，专为 Q&A 快速翻页设计）、标星深挖（`⌥⇧Q`）、秒问当前页（`⌥⇧A`）及撤销误抓自动页（`⌥⇧Z`）。
- **双轨音频与可配录音留存**：会议系统音与本机麦克风独立分轨（麦克风默认关闭）；录音留存默认关闭（零原始音频落盘），开启后按 30 秒原子分段保存；macOS 优先使用端侧 Apple `SpeechAnalyzer` 实时转写。
- **四大内置会议预设（支持复制自定义）**：
  - **组会（`lab-meeting`）**：主张、证据、隐含假设、切中要害的质疑、待验证实验；开启轻推提醒。
  - **学术报告（`academic-talk`）**：问题—方法—基线—结果脉络、新术语解释、探索性问题；开启轻推提醒。
  - **听课（`lecture`）**：详细课本式笔记、专有名词与缩写表、定理/引理索引、推导缺口标注；关闭轻推。
  - **培训 / 通知（`training-notice`）**：重点流程、规则变化、时间节点、强制/例外区分与原句溯源待办表；关闭轻推。
- **随时溯源追问与报告阅读器**：SQLite FTS5 毫秒级检索命中页与原话，再由答疑席位生成带 `[P03]` 锚点的回答；会后一键生成可打印 HTML 与 Markdown 纪要。

## 安装方式

### 1. 通过 GitHub 仓库链接一键安装（推荐）

在 **CodexHost Desktop**（「设置 → 插件 → 导入插件」）或 **CodexHost Web**（「插件中心 → 导入插件」）中直接填入本仓库地址：

```text
https://github.com/mythezone/codexhost-ext-the-museion
```

CodexHost 会自动从最新正式 Release 下载 `the-museion.zip` 并校验安装。启用后在聊天框输入 `/museion`（或全角 `／museion`），或从侧栏 / 插件页打开 **缪斯殿（The Museion）**。

### 2. 可选：安装原生 macOS Helper（macOS 26+ 实时采屏与端侧转写）

若仅使用离线导入 PPT/文字记录，无需额外安装原生组件；如需旁路采集腾讯会议/Zoom 画面、系统音与端侧 `SpeechAnalyzer` 实时转写，请在本机执行一次签名安装：

```sh
git clone https://github.com/mythezone/codexhost-ext-the-museion.git
cd codexhost-ext-the-museion/packages/macos-helper
swift test
./scripts/install-helper.sh
```

## 快速开始与开发

### 1. 编译测试并安装 macOS 原生 Helper（macOS 26+）

```sh
cd packages/macos-helper
swift test
./scripts/install-helper.sh
```

### 2. 构建、测试并打包 CodexHost 扩展

```sh
cd packages/extension
npm ci
npm run typecheck
npm run build
npm run pack
npm test
```

在 CodexHost 的「设置 → 插件」（或 Web「插件中心」）导入 `packages/extension/dist` 目录或 `packages/extension/dist-release/the-museion.zip` 并启用，使用 `/museion`（或全角 `／museion`）即可快速进入缪斯殿。
